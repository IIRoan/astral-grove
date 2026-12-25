use super::hash;
use crate::{
    AppState, db,
    error::{AppError, Result},
    http, upstream,
};
use axum::{Json, extract::State};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use tracing::Instrument;
use utoipa_axum::{router::OpenApiRouter, routes};
pub fn total(snapshot: &Value, synced: i64) -> i64 {
    let sets = db::array(snapshot, "sets");
    let from_sets: i64 = sets
        .iter()
        .map(|set| {
            set["printCount"]
                .as_i64()
                .or_else(|| set["count"].as_i64())
                .unwrap_or(0)
        })
        .sum();
    if from_sets > 0 && sets.iter().any(|set| set.get("printCount").is_some()) {
        return from_sets.max(synced);
    }
    let variants: i64 = db::array(snapshot, "variants")
        .iter()
        .filter_map(|value| value["count"].as_i64())
        .sum();
    if variants > 0 {
        variants.max(synced)
    } else {
        from_sets.max(synced)
    }
}
pub async fn latest(state: &AppState) -> Result<Option<Value>> {
    Ok(db::rows(&state.db,"SELECT snapshot,to_char(captured_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at FROM filter_snapshots ORDER BY captured_at DESC LIMIT 1",vec![]).await?.into_iter().next())
}
async fn probed(state: &AppState) -> Result<Option<String>> {
    Ok(db::rows(
        &state.db,
        "SELECT content_hash AS hash FROM sync_state WHERE key='catalog_probe'",
        vec![],
    )
    .await?
    .first()
    .map(|row| db::string(row, "hash").to_owned()))
}
fn complete(row: &Value) -> bool {
    db::array(&row["snapshot"], "sets")
        .iter()
        .any(|set| set["printCount"].as_i64().unwrap_or(0) > 0)
}
fn base(probe: &Value) -> Result<Value> {
    http::schemas::schema("FilterSnapshot").parse(Some(probe.get("meta").and_then(|meta|meta.get("filters")).unwrap_or(&json!({"colors":[],"sets":[],"types":[],"supertypes":[],"rarities":[],"variants":[]})))).map_err(|_|AppError::internal())?.ok_or_else(AppError::internal)
}
fn probe_disabled(state: &AppState) -> bool {
    state
        .config
        .values
        .get("CATALOG_PROBE_DISABLED")
        .is_some_and(|value| value == "true")
}
/// What a catalog sync should find; `probe` is the upstream list response it already fetched.
pub async fn expected(state: &Arc<AppState>, probe: &Value, force: bool) -> Result<Value> {
    if probe_disabled(state) {
        // This is only a sanity check, so unreadable upstream filters must not stop the sync.
        return Ok(base(probe).unwrap_or_default());
    }
    expanded(state, force, true).await
}
pub async fn expanded(state: &Arc<AppState>, force: bool, blocking: bool) -> Result<Value> {
    let previous = latest(state).await?;
    let probe = upstream::list_cards(state, &json!({"limit":1,"page":1})).await?;
    let fingerprint = hash(
        &json!({"total":probe["pagination"]["total"],"filters":probe["meta"].get("filters").cloned().unwrap_or(json!({}))}),
    );
    let base = base(&probe)?;
    let needs = force
        || !previous.as_ref().is_some_and(complete)
        || probed(state).await?.is_none_or(|hash| hash != fingerprint);
    if !needs {
        return Ok(previous.map(|row| row["snapshot"].clone()).unwrap_or(base));
    }
    if blocking {
        let _lock = match state.probe.try_lock() {
            Ok(lock) => lock,
            // A probe that was already running is fresh enough, but only if it stored a new snapshot rather than failing.
            Err(_) => {
                let lock = state.probe.lock().await;
                if probed(state).await?.as_deref() == Some(fingerprint.as_str())
                    && let Some(row) = latest(state).await?.filter(|row| {
                        previous
                            .as_ref()
                            .is_none_or(|previous| previous["at"] != row["at"])
                    })
                {
                    return Ok(row["snapshot"].clone());
                }
                lock
            }
        };
        return run_probe(state, &base, &fingerprint).await;
    }
    if let Ok(guard) = state.probe.clone().try_lock_owned() {
        let state = state.clone();
        let base = base.clone();
        tokio::spawn(
            async move {
                let _guard = guard;
                if run_probe(&state, &base, &fingerprint).await.is_err() {
                    tracing::warn!(category = "catalog-probe", "Catalog metadata probe failed");
                }
            }
            .instrument(tracing::info_span!("catalog.probe")),
        );
    }
    Ok(previous.map(|row| row["snapshot"].clone()).unwrap_or(base))
}
async fn run_probe(state: &Arc<AppState>, base: &Value, fingerprint: &str) -> Result<Value> {
    let mut seen = HashSet::new();
    let mut seen_variants = HashSet::new();
    let mut totals = HashMap::<String, i64>::new();
    let mut foils = HashMap::<String, i64>::new();
    let mut page = 1;
    loop {
        let response = upstream::list_cards(state, &json!({"limit":100,"page":page})).await?;
        for variant in db::array(&response, "data") {
            let number = db::string(variant, "variantNumber");
            if seen_variants.contains(number) {
                continue;
            }
            let card = upstream::card(state, number).await?;
            if !seen.insert(db::string(&card, "id").to_owned()) {
                continue;
            }
            for variant in db::array(&card, "variants") {
                seen_variants.insert(db::string(variant, "variantNumber").to_owned());
                if variant["isCollectible"] != true {
                    continue;
                }
                let code = db::string(&variant["set"], "prefix").to_owned();
                *totals.entry(code.clone()).or_default() += 1;
                if super::mapper::foil(variant) {
                    *foils.entry(code).or_default() += 1;
                }
            }
        }
        if response["pagination"]["hasNext"] != true {
            break;
        }
        page += 1;
    }
    let mut enriched = base.clone();
    if let Some(sets) = enriched["sets"].as_array_mut() {
        for set in sets {
            let code = set["code"]
                .as_str()
                .or_else(|| set["id"].as_str())
                .unwrap_or("");
            let count = totals
                .get(code)
                .copied()
                .unwrap_or_else(|| set["count"].as_i64().unwrap_or(0));
            let foil = foils
                .get(code)
                .copied()
                .unwrap_or_else(|| set["foilPrintCount"].as_i64().unwrap_or(0));
            set["printCount"] = json!(count);
            set["foilPrintCount"] = json!(foil);
        }
    }
    db::execute(
        &state.db,
        "INSERT INTO filter_snapshots(snapshot,content_hash) VALUES($1,$2)",
        vec![enriched.clone().into(), hash(&enriched).into()],
    )
    .await?;
    db::execute(&state.db,"INSERT INTO sync_state(key,status,content_hash,row_count,last_attempt_at,last_success_at) VALUES('catalog_probe','idle',$1,$2,now(),now()) ON CONFLICT(key) DO UPDATE SET status='idle',content_hash=EXCLUDED.content_hash,row_count=EXCLUDED.row_count,last_attempt_at=now(),last_success_at=now(),last_error=NULL",vec![fingerprint.into(),totals.values().sum::<i64>().into()]).await?;
    Ok(enriched)
}
/// Sets, options and the number of variants in our own tables.
async fn local(state: &AppState, catalog_hash: &str) -> Result<Value> {
    let key = format!("filters:{catalog_hash}");
    if let Some(value) = state.catalog.results.lock().await.get(&key) {
        return Ok(value.clone());
    }
    let sets=db::rows(&state.db,"SELECT lower(s.code) AS id,s.code,s.name,count(*) FILTER(WHERE v.show_in_library) AS count,count(*) FILTER(WHERE v.is_collectible) AS \"printCount\",count(*) FILTER(WHERE v.is_collectible AND (v.foil_mode ILIKE 'foil_only' OR v.variant_number ILIKE '%foil%' OR v.variant_label ILIKE '%foil%' OR v.variant_type ILIKE '%foil%')) AS \"foilPrintCount\",count(*) AS variants FROM variants v JOIN sets s ON s.id=v.set_id GROUP BY s.id ORDER BY s.release_date,s.code",vec![]).await?;
    // Types and variant types are split the same way the search filters match them.
    let options=db::rows(&state.db,"SELECT o.kind,o.name,replace(lower(o.name),' ','-') AS id,count(*) AS count,max(o.image) AS \"imageUrl\" FROM variants v JOIN cards c ON c.id=v.card_id CROSS JOIN LATERAL(SELECT 'types' AS kind,regexp_split_to_table(trim(c.type),' +') AS name,NULL AS image UNION ALL SELECT 'supertypes',c.super,NULL UNION ALL SELECT 'rarities',v.rarity,NULL UNION ALL SELECT 'variants',jsonb_array_elements_text(v.variant_types),NULL UNION ALL SELECT 'colors',co.name,co.image_url FROM card_colors cc JOIN colors co ON co.id=cc.color_id WHERE cc.card_id=c.id) o WHERE v.show_in_library AND o.name<>'' GROUP BY o.kind,o.name ORDER BY count DESC,o.name",vec![]).await?;
    let total: i64 = sets.iter().filter_map(|set| set["variants"].as_i64()).sum();
    let value = json!({"sets":sets,"options":options,"total":total});
    state
        .catalog
        .results
        .lock()
        .await
        .insert(key, value.clone(), 0);
    Ok(value)
}
/// Local counts decide what is listed; the snapshot only supplies upstream ids, icons and order.
fn counted(snapshot: &Value, local: &Value) -> Value {
    let mut result = json!({});
    for kind in [
        "colors",
        "sets",
        "types",
        "supertypes",
        "rarities",
        "variants",
    ] {
        let known = db::array(snapshot, kind);
        let find = |row: &Value| {
            known.iter().position(|old| {
                let (old, new) = if kind == "sets" {
                    (old["code"].as_str().or(old["id"].as_str()), &row["code"])
                } else {
                    (old["name"].as_str(), &row["name"])
                };
                old.zip(new.as_str())
                    .is_some_and(|(old, new)| old.eq_ignore_ascii_case(new))
            })
        };
        let mut rows: Vec<Value> = if kind == "sets" {
            db::array(local, "sets")
                .iter()
                .filter(|set| set["count"] != 0 || set["printCount"] != 0)
                .cloned()
                .collect()
        } else {
            db::array(local, "options")
                .iter()
                .filter(|option| option["kind"] == kind)
                .cloned()
                .collect()
        };
        rows.sort_by_key(|row| find(row).unwrap_or(usize::MAX));
        for row in &mut rows {
            if let Some(old) = find(row).map(|index| &known[index]) {
                for key in ["id", "imageUrl"] {
                    if old[key].is_string() {
                        row[key] = old[key].clone();
                    }
                }
            }
            if row["imageUrl"].is_null()
                && let Some(row) = row.as_object_mut()
            {
                row.remove("imageUrl");
            }
        }
        result[kind] = json!(rows);
    }
    result
}
#[utoipa::path(get,path="/api/v1/filters",operation_id="catalogFilters",responses((status=200,body=astral_grove_api_types::FiltersResponse)))]
async fn filters(
    State(state): State<Arc<AppState>>,
) -> Result<Json<astral_grove_api_types::FiltersResponse>> {
    let snapshot = if probe_disabled(&state) {
        latest(&state)
            .await?
            .map(|row| row["snapshot"].clone())
            .unwrap_or_default()
    } else {
        expanded(&state, false, false).await?
    };
    let (hash, prices) = super::store::hashes(&state).await?;
    let local = local(&state, &hash).await?;
    let synced=db::rows(&state.db,"SELECT to_char(last_success_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS at FROM sync_state WHERE key='catalog' AND last_success_at IS NOT NULL",vec![]).await?;
    let at = synced
        .first()
        .map(|row| row["at"].clone())
        .unwrap_or_else(|| json!(db::iso(time::OffsetDateTime::now_utc())));
    let mut data = counted(&snapshot, &local);
    crate::images::rewrite_all(&state, &mut data);
    http::respond(
        "FiltersResponse",
        json!({"data":data,"meta":{"cachedAt":at,"catalogHash":hash,"pricesCatalogHash":prices,"variantCount":local["total"]}}),
    )
}
pub fn router() -> OpenApiRouter<Arc<AppState>> {
    OpenApiRouter::new().routes(routes!(filters))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_counts_replace_the_snapshot_but_keep_its_order_and_ids() {
        let local = json!({
            "sets":[
                {"id":"old","code":"OLD","name":"Old","count":0,"printCount":0,"foilPrintCount":0},
                {"id":"new","code":"NEW","name":"New","count":2,"printCount":3,"foilPrintCount":1},
                {"id":"wrld25","code":"WRLD25","name":"Worlds","count":0,"printCount":4,"foilPrintCount":4}
            ],
            "options":[
                {"kind":"rarities","id":"epic","name":"Epic","count":9,"imageUrl":null},
                {"kind":"rarities","id":"common","name":"Common","count":5,"imageUrl":null},
                {"kind":"colors","id":"fury","name":"Fury","count":4,"imageUrl":"fury.webp"}
            ]
        });
        let snapshot = json!({
            "sets":[{"id":"wrld","code":"WRLD25","name":"Worlds","count":99,"printCount":99}],
            "rarities":[{"id":"rare","name":"Rare","count":7},{"id":"common","name":"Common","count":1}]
        });
        let ids = |value: &Value, kind: &str| -> Vec<String> {
            db::array(value, kind)
                .iter()
                .map(|row| db::string(row, "id").to_owned())
                .collect()
        };
        let result = counted(&snapshot, &local);
        assert_eq!(ids(&result, "sets"), ["wrld", "new"]);
        assert_eq!(result["sets"][0]["printCount"], 4);
        assert_eq!(ids(&result, "rarities"), ["common", "epic"]);
        assert_eq!(result["rarities"][0]["count"], 5);
        // Without a stored snapshot the tables are enough.
        let fresh = counted(&Value::Null, &local);
        assert_eq!(ids(&fresh, "sets"), ["new", "wrld25"]);
        assert_eq!(ids(&fresh, "rarities"), ["epic", "common"]);
        assert_eq!(fresh["colors"][0]["imageUrl"], "fury.webp");
        assert_eq!(fresh["types"], json!([]));
    }
}
