use crate::{
    AppState, db,
    error::{AppError, Result},
};
use sea_orm::{ConnectionTrait, TransactionTrait};
use serde_json::{Value, json};

const ITEM_SELECT: &str = "SELECT i.id::text AS id,i.variant_number AS \"variantNumber\",i.quantity,i.condition,i.language,i.is_foil AS \"isFoil\",i.notes,i.is_graded AS \"isGraded\",i.grade_company AS \"gradeCompany\",i.grade_score AS \"gradeScore\",to_char(i.acquired_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"acquiredAt\",i.acquired_price_cents AS \"acquiredPriceCents\",to_char(i.added_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"addedAt\",to_char(i.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"updatedAt\",c.name,v.image_url AS \"imageUrl\",s.code AS \"setCode\",v.rarity,c.type,v.variant_label AS \"variantLabel\" FROM collection_items i JOIN variants v ON v.variant_number=i.variant_number JOIN cards c ON c.id=v.card_id JOIN sets s ON s.id=v.set_id";

pub async fn list(state: &AppState, collection_id: &str) -> Result<Value> {
    let mut items = db::rows(
        &state.db,
        &format!("{ITEM_SELECT} WHERE i.collection_id=$1::uuid ORDER BY i.updated_at DESC"),
        vec![collection_id.into()],
    )
    .await?;
    for item in &mut items {
        crate::images::rewrite(state, &mut item["imageUrl"]);
    }
    let quantity: i64 = items
        .iter()
        .filter_map(|item| item["quantity"].as_i64())
        .sum();
    Ok(json!({"meta":{"total":items.len(),"totalQuantity":quantity},"data":items}))
}

pub enum Mutation {
    Set,
    Adjust(i64),
    Delete,
}

pub async fn mutate(
    state: &AppState,
    collection_id: &str,
    user_id: &str,
    variant: &str,
    input: &Value,
    mutation: Mutation,
    action: &str,
) -> Result<Value> {
    let tx = state.db.begin().await?;
    let mut item = mutate_in(
        &tx,
        collection_id,
        user_id,
        variant,
        input,
        mutation,
        action,
    )
    .await?;
    tx.commit().await?;
    if !item.is_null() {
        crate::images::rewrite(state, &mut item["imageUrl"]);
    }
    Ok(json!({"data":item}))
}

pub async fn mutate_in<C: ConnectionTrait>(
    tx: &C,
    collection_id: &str,
    user_id: &str,
    variant: &str,
    input: &Value,
    mutation: Mutation,
    action: &str,
) -> Result<Value> {
    db::rows(
        tx,
        "SELECT id FROM collections WHERE id=$1::uuid FOR UPDATE",
        vec![collection_id.into()],
    )
    .await?;
    let member = db::rows(
        tx,
        "SELECT id FROM collection_members WHERE collection_id=$1::uuid AND user_id=$2",
        vec![collection_id.into(), user_id.into()],
    )
    .await?;
    if member.is_empty() {
        return Err(AppError::unauthorized());
    }
    let catalog = db::rows(tx,"SELECT variant_number,foil_mode,variant_label,variant_type FROM variants WHERE variant_number=$1",vec![variant.into()]).await?;
    let missing = || AppError::not_found(&format!("Variant {variant} not found"));
    let foil = match (
        input.get("isFoil").and_then(Value::as_bool),
        catalog.first(),
    ) {
        (Some(foil), _) => foil,
        (None, Some(card)) => {
            db::string(card, "foil_mode").eq_ignore_ascii_case("foil_only")
                || [
                    variant,
                    db::string(card, "variant_label"),
                    db::string(card, "variant_type"),
                ]
                .iter()
                .any(|text| text.to_lowercase().contains("foil"))
        }
        (None, None) => return Err(missing()),
    };
    // An omitted condition or language covers every stack: clients show one count per printing and finish.
    // Notes, grading and purchase details describe one stack, so they fall back to near mint English.
    let detailed = matches!(mutation, Mutation::Set)
        && METADATA.iter().any(|(field, _)| input.get(field).is_some());
    let named = |field: &str, default: &'static str| {
        input
            .get(field)
            .and_then(Value::as_str)
            .or(detailed.then_some(default))
    };
    let condition = named("condition", "near_mint");
    let language = named("language", "en");
    let stacks = db::rows(tx,"SELECT condition,language,quantity FROM collection_items WHERE collection_id=$1::uuid AND variant_number=$2 AND is_foil=$3 AND ($4::text IS NULL OR condition=$4) AND ($5::text IS NULL OR language=$5) ORDER BY is_graded,(condition='near_mint' AND language='en') DESC,updated_at DESC,id FOR UPDATE",vec![collection_id.into(),variant.into(),foil.into(),condition.map(str::to_owned).into(),language.map(str::to_owned).into()]).await?;
    let held: Vec<Stack> = stacks
        .iter()
        .map(|row| {
            (
                db::string(row, "condition"),
                db::string(row, "language"),
                row["quantity"].as_i64().unwrap_or(0),
            )
        })
        .collect();
    let total: i64 = held.iter().map(|stack| stack.2).sum();
    let target = match mutation {
        Mutation::Set => input["quantity"]
            .as_i64()
            .ok_or_else(AppError::validation)?,
        Mutation::Adjust(delta) => total
            .checked_add(delta)
            .ok_or_else(AppError::validation)?
            .max(0),
        Mutation::Delete => 0,
    };
    if target > 0 && catalog.is_empty() {
        return Err(missing());
    }
    let mut on_conflict = "quantity=EXCLUDED.quantity,updated_at=now()".to_owned();
    if matches!(mutation, Mutation::Set) {
        // Only supplied fields, so changing a quantity keeps notes, grading and purchase details.
        for (field, column) in METADATA {
            if input.get(field).is_some() {
                on_conflict.push_str(&format!(",{column}=EXCLUDED.{column}"));
            }
        }
    }
    let text = |field: &str| input.get(field).and_then(Value::as_str).map(str::to_owned);
    let mut item = Value::Null;
    let default = (condition.unwrap_or("near_mint"), language.unwrap_or("en"));
    for (condition, language, before, after) in stack_changes(&held, default, target) {
        let keys: Vec<sea_orm::Value> = vec![
            collection_id.into(),
            variant.into(),
            condition.into(),
            language.into(),
            foil.into(),
        ];
        if after <= 0 {
            db::execute(tx,"DELETE FROM collection_items WHERE collection_id=$1::uuid AND variant_number=$2 AND condition=$3 AND language=$4 AND is_foil=$5",keys).await?;
        } else {
            let mut values = keys.clone();
            values.extend([
                after.into(),
                text("notes").into(),
                input
                    .get("isGraded")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    .into(),
                text("gradeCompany").into(),
                text("gradeScore").into(),
                text("acquiredAt")
                    .map(|value| crate::instant::milliseconds_only(&value).into_owned())
                    .into(),
                input
                    .get("acquiredPriceCents")
                    .and_then(Value::as_i64)
                    .into(),
            ]);
            db::execute(tx,&format!("INSERT INTO collection_items(collection_id,variant_number,condition,language,is_foil,quantity,notes,is_graded,grade_company,grade_score,acquired_at,acquired_price_cents) VALUES($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,date_trunc('milliseconds',$11::timestamptz),$12) ON CONFLICT(collection_id,variant_number,condition,language,is_foil) DO UPDATE SET {on_conflict}"),values).await?;
            item = db::rows(tx,&format!("{ITEM_SELECT} WHERE i.collection_id=$1::uuid AND i.variant_number=$2 AND i.condition=$3 AND i.language=$4 AND i.is_foil=$5"),keys).await?.into_iter().next().unwrap_or(Value::Null);
        }
        if before != after {
            // now() is when the transaction began, which can be before a change that held the lock first.
            db::execute(tx,"INSERT INTO collection_audit_events(collection_id,actor_user_id,action,variant_number,condition,language,is_foil,quantity_before,quantity_after,quantity_delta,created_at,metadata) VALUES($1::uuid,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp(),jsonb_build_object('totalAfter',(SELECT coalesce(sum(quantity),0) FROM collection_items WHERE collection_id=$1::uuid AND variant_number=$4 AND is_foil=$7)))",vec![collection_id.into(),user_id.into(),(if action=="upsert"&&after==0 {"delete"}else{action}).into(),variant.into(),condition.into(),language.into(),foil.into(),before.into(),after.into(),(after-before).into()]).await?;
        }
    }
    Ok(item)
}

/// Condition, language and copies held.
type Stack<'a> = (&'a str, &'a str, i64);

const METADATA: [(&str, &str); 6] = [
    ("notes", "notes"),
    ("isGraded", "is_graded"),
    ("gradeCompany", "grade_company"),
    ("gradeScore", "grade_score"),
    ("acquiredAt", "acquired_at"),
    ("acquiredPriceCents", "acquired_price_cents"),
];

/// Reach `target` copies in total: extra copies join the default stack, removed ones drain `held` in order.
/// Yields condition, language, copies before and copies after for each stack to write.
fn stack_changes<'a>(
    held: &[Stack<'a>],
    default: (&'a str, &'a str),
    target: i64,
) -> Vec<(&'a str, &'a str, i64, i64)> {
    let total: i64 = held.iter().map(|stack| stack.2).sum();
    let existing = held.iter().find(|stack| (stack.0, stack.1) == default);
    if target > total {
        let before = existing.map_or(0, |stack| stack.2);
        return vec![(default.0, default.1, before, before + target - total)];
    }
    if target == total {
        return existing
            .or(held.first())
            .map(|&(condition, language, copies)| (condition, language, copies, copies))
            .into_iter()
            .collect();
    }
    let mut excess = total - target;
    held.iter()
        .map_while(|&(condition, language, copies)| {
            let taken = excess.min(copies);
            excess -= taken;
            (taken > 0).then_some((condition, language, copies, copies - taken))
        })
        .collect()
}

fn unique_numbers(numbers: Vec<String>) -> Vec<String> {
    let mut seen = std::collections::HashSet::with_capacity(numbers.len());
    numbers
        .into_iter()
        .filter(|number| seen.insert(number.clone()))
        .collect()
}

pub async fn quantities(
    state: &AppState,
    collection_id: &str,
    numbers: Vec<String>,
) -> Result<Value> {
    let unique = unique_numbers(numbers);
    let mut result = Vec::new();
    for chunk in unique.chunks(1000) {
        let rows = db::rows(&state.db,"SELECT variant_number AS \"variantNumber\",is_foil AS \"isFoil\",sum(quantity)::bigint AS quantity FROM collection_items WHERE collection_id=$1::uuid AND variant_number=ANY($2::text[]) GROUP BY variant_number,is_foil",vec![collection_id.into(),chunk.to_vec().into()]).await?;
        let mut grouped = std::collections::HashMap::<String, Vec<Value>>::new();
        for row in rows {
            grouped
                .entry(db::string(&row, "variantNumber").into())
                .or_default()
                .push(row);
        }
        for number in chunk {
            let mut matching = grouped.remove(number).unwrap_or_default();
            matching.sort_by_key(|row| row["isFoil"].as_bool().unwrap_or(false));
            if matching.is_empty() {
                result.push(json!({"variantNumber":number,"isFoil":false,"quantity":0}));
            } else {
                result.extend(matching);
            }
        }
    }
    Ok(json!({"data":result}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_total_is_reached_without_losing_or_inventing_copies() {
        let default = ("near_mint", "en");
        let mint = ("mint", "en", 3);
        let near_mint = ("near_mint", "en", 1);
        assert_eq!(stack_changes(&[], default, 0), []);
        assert_eq!(stack_changes(&[], default, 2), [("near_mint", "en", 0, 2)]);
        assert_eq!(stack_changes(&[mint], default, 2), [("mint", "en", 3, 2)]);
        assert_eq!(
            stack_changes(&[mint], default, 4),
            [("near_mint", "en", 0, 1)]
        );
        assert_eq!(stack_changes(&[mint], default, 3), [("mint", "en", 3, 3)]);
        assert_eq!(
            stack_changes(&[near_mint, mint], default, 2),
            [("near_mint", "en", 1, 0), ("mint", "en", 3, 2)]
        );
        assert_eq!(
            stack_changes(&[near_mint, mint], default, 0),
            [("near_mint", "en", 1, 0), ("mint", "en", 3, 0)]
        );
        assert_eq!(
            stack_changes(&[near_mint, mint], default, 6),
            [("near_mint", "en", 1, 3)]
        );
    }

    #[test]
    fn quantity_deduplication_keeps_first_seen_order_and_exact_variant_names() {
        let input = ["OGN-002", "OGN-001", "ogn-002", "OGN-002", "OGN-001"];
        assert_eq!(
            unique_numbers(input.into_iter().map(str::to_owned).collect()),
            ["OGN-002", "OGN-001", "ogn-002"]
        );
        let expected: Vec<_> = (0..5000).map(|index| format!("variant-{index}")).collect();
        let mut repeated = expected.clone();
        repeated.extend(expected.iter().rev().cloned());
        assert_eq!(unique_numbers(repeated), expected);
    }
}
