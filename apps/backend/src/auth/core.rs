use super::{cookies, email, error, otp, password, pipeline, service};
use crate::{
    AppState, db,
    error::{AppError, Result},
};
use axum::{
    Json,
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
};
use sea_orm::{ConnectionTrait, TransactionTrait};
use serde_json::{Value, json};
use std::sync::Arc;

pub struct Reply {
    pub status: StatusCode,
    pub headers: HeaderMap,
    pub body: Value,
    pub text: Option<String>,
}
impl Reply {
    pub fn json(body: Value) -> Self {
        Self {
            status: StatusCode::OK,
            headers: HeaderMap::new(),
            body,
            text: None,
        }
    }
    pub fn redirect(target: &str) -> Result<Self> {
        let mut reply = Self::json(Value::Null);
        reply.status = StatusCode::FOUND;
        reply.text = Some(String::new());
        reply.headers.insert(
            "location",
            target.parse().map_err(|_| AppError::internal())?,
        );
        Ok(reply)
    }
    pub fn html(text: String) -> Self {
        let mut reply = Self::json(Value::Null);
        reply.text = Some(text);
        reply.headers.insert(
            "content-type",
            axum::http::HeaderValue::from_static("text/html; charset=utf-8"),
        );
        reply
    }
}
impl IntoResponse for Reply {
    fn into_response(self) -> Response {
        if let Some(text) = self.text {
            (self.status, self.headers, text).into_response()
        } else {
            (self.status, self.headers, Json(self.body)).into_response()
        }
    }
}
fn field<'a>(value: &'a Value, name: &str) -> &'a str {
    value[name].as_str().unwrap_or("")
}
// Anonymous resends hide issuance limits because only existing unverified accounts reach them.
fn quiet_limit<T>(result: Result<T>) -> Result<()> {
    match result {
        Err(err) if err.status != StatusCode::TOO_MANY_REQUESTS => Err(err),
        _ => Ok(()),
    }
}
fn success() -> Value {
    json!({"status":true})
}
fn with_query(target: &str, name: &str, value: &str, state: &AppState) -> Result<String> {
    let mut parsed = url::Url::parse(target)
        .or_else(|_| state.config.auth_url.join(target))
        .map_err(|_| error(400, "INVALID_CALLBACK_URL", "Invalid callbackURL"))?;
    parsed.query_pairs_mut().append_pair(name, value);
    Ok(parsed.into())
}
fn cleared(state: &AppState) -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    for kind in ["session_token", "session_data", "dont_remember"] {
        let cookie = cookies::cookie_kind(&state.config, kind, "", Some(0));
        headers.append(
            "set-cookie",
            cookie.parse().map_err(|_| AppError::internal())?,
        );
    }
    Ok(headers)
}
async fn token_reply(
    state: &AppState,
    user: astral_grove_api_types::auth::User,
    headers: &HeaderMap,
    remember: bool,
    signup: bool,
    callback: Option<&str>,
    verified_hash: Option<&str>,
) -> Result<Reply> {
    let token = if let Some(hash) = verified_hash {
        service::password_session(state, &user.id, hash, headers, remember).await?
    } else {
        service::create_session(state, &user.id, headers, remember).await?
    };
    let mut body = json!({"token":token,"user":user});
    if !signup {
        body["redirect"] = json!(callback.is_some());
        if let Some(callback) = callback {
            body["url"] = json!(callback)
        }
    }
    let mut reply = Reply::json(body);
    reply.headers = service::signed_headers(state, &token, remember)?;
    if let Some(callback) = callback.filter(|_| !signup) {
        reply.headers.insert(
            "location",
            callback.parse().map_err(|_| AppError::internal())?,
        );
    }
    Ok(reply)
}
async fn write_password(
    connection: &impl ConnectionTrait,
    user_id: &str,
    hash: &str,
) -> Result<()> {
    let rows = db::rows(
        connection,
        "SELECT id FROM account WHERE user_id=$1 AND provider_id='credential'",
        vec![user_id.into()],
    )
    .await?;
    if rows.is_empty() {
        db::execute(connection,"INSERT INTO account(id,user_id,account_id,provider_id,password) VALUES($1,$2,$2,'credential',$3)",vec![service::id().into(),user_id.into(),hash.into()]).await?;
    } else {
        db::execute(connection,"UPDATE account SET password=$2,updated_at=date_trunc('milliseconds',now()) WHERE user_id=$1 AND provider_id='credential'",vec![user_id.into(),hash.into()]).await?;
    }
    Ok(())
}
async fn change_password(
    state: &AppState,
    user_id: &str,
    plain: &str,
    revoke: bool,
    verified: &str,
    token: &str,
    headers: &HeaderMap,
) -> Result<Option<String>> {
    let hash = password::hash(plain)
        .await
        .map_err(|_| AppError::internal())?;
    let tx = state.db.begin().await?;
    otp::lock(&tx, &format!("credential:{user_id}")).await?;
    // A change verified against an old hash or a revoked session must not override a concurrent reset.
    if db::rows(&tx,"SELECT 1 FROM account a JOIN session s ON s.user_id=a.user_id WHERE a.user_id=$1 AND a.provider_id='credential' AND a.password=$2 AND s.token=$3 AND s.expires_at>now()",vec![user_id.into(),verified.into(),token.into()]).await?.is_empty() {
        return Err(error(400, "INVALID_PASSWORD", "Invalid password"));
    }
    write_password(&tx, user_id, &hash).await?;
    let mut renewed = None;
    if revoke {
        db::execute(
            &tx,
            "DELETE FROM session WHERE user_id=$1",
            vec![user_id.into()],
        )
        .await?;
        renewed = Some(
            service::create_session_on(
                &tx,
                user_id,
                headers,
                !cookies::dont_remember(&state.config, headers),
            )
            .await?,
        );
    }
    tx.commit().await?;
    Ok(renewed)
}
async fn delete_user(state: &AppState, user_id: &str) -> Result<()> {
    let tx = state.db.begin().await?;
    // Same lock as collection share/leave, so membership cannot change mid-delete.
    db::execute(&tx, "SELECT pg_advisory_xact_lock(1280472986)", vec![]).await?;
    let collection = db::rows(
        &tx,
        "SELECT collection_id::text AS id FROM collection_members WHERE user_id=$1",
        vec![user_id.into()],
    )
    .await?
    .first()
    .map(|row| db::string(row, "id").to_owned());
    db::execute(
        &tx,
        "DELETE FROM \"user\" WHERE id=$1",
        vec![user_id.into()],
    )
    .await?;
    db::execute(
        &tx,
        "DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value=$1",
        vec![user_id.into()],
    )
    .await?;
    if let Some(collection) = collection {
        // Items go with the last member; a shared collection stays with the longest-standing member.
        db::execute(&tx,"DELETE FROM collections WHERE id=$1::uuid AND NOT EXISTS(SELECT 1 FROM collection_members WHERE collection_id=$1::uuid)",vec![collection.clone().into()]).await?;
        db::execute(&tx,"UPDATE collection_members SET role='owner' WHERE id=(SELECT id FROM collection_members WHERE collection_id=$1::uuid ORDER BY joined_at,id LIMIT 1) AND NOT EXISTS(SELECT 1 FROM collection_members WHERE collection_id=$1::uuid AND role='owner')",vec![collection.into()]).await?;
    }
    tx.commit().await?;
    Ok(())
}
pub(super) async fn verify_password(
    state: &AppState,
    user_id: &str,
    plain: &str,
    required: bool,
) -> Result<String> {
    let accounts = db::rows(
        &state.db,
        "SELECT password FROM account WHERE user_id=$1 AND provider_id='credential'",
        vec![user_id.into()],
    )
    .await?;
    let hash = accounts.first().and_then(|r| r["password"].as_str());
    if required && hash.is_none() {
        return Err(error(
            400,
            "CREDENTIAL_ACCOUNT_NOT_FOUND",
            "Credential account not found",
        ));
    }
    if !password::verify(hash.unwrap_or(""), plain)
        .await
        .map_err(|_| AppError::internal())?
    {
        return Err(error(400, "INVALID_PASSWORD", "Invalid password"));
    }
    Ok(hash.unwrap_or("").to_owned())
}
pub async fn dispatch(
    name: &str,
    state: &Arc<AppState>,
    headers: &HeaderMap,
    body: Option<&Value>,
    uri: &Uri,
    method: &Method,
) -> Result<Reply> {
    let mut query = crate::http::query(uri.query());
    // Better Auth uses coerce.boolean for these query parameters.
    if name == "getSession" {
        for key in ["disableCookieCache", "disableRefresh"] {
            if let Some(value) = query.get_mut(key) {
                *value = json!(pipeline::truthy(value));
            }
        }
    }
    let optional = ["signOut", "callbackOAuth"].contains(&name);
    let default = json!({});
    let input = body.unwrap_or(&default);
    pipeline::validate(name, if optional { Some(input) } else { body }, &query)?;
    let result = match name {
        "signUpEmail" => {
            pipeline::form_csrf(state, headers)?;
            let (user, created) = service::sign_up(
                state,
                field(input, "name"),
                field(input, "email"),
                field(input, "password"),
                input["image"].as_str(),
            )
            .await?;
            if state.config.email_enabled() {
                if created {
                    otp::send(state, &user.email, "email-verification").await?;
                } else {
                    otp::send_repeated(state, &user.email, field(input, "password")).await?;
                }
                Reply::json(json!({"token":null,"user":user}))
            } else {
                token_reply(
                    state,
                    user,
                    headers,
                    input["rememberMe"] != false,
                    true,
                    None,
                    None,
                )
                .await?
            }
        }
        "signInEmail" => {
            pipeline::form_csrf(state, headers)?;
            let (user, hash) = match service::sign_in(
                state,
                field(input, "email"),
                field(input, "password"),
                &crate::middleware::client_ip(headers),
            )
            .await
            {
                Ok(user) => user,
                Err(err) => {
                    // The app signs in again to notice a used link, which must not void the mailed code.
                    if err.body["code"] == "EMAIL_NOT_VERIFIED"
                        && !otp::outstanding(state, field(input, "email")).await?
                    {
                        quiet_limit(
                            otp::send(state, field(input, "email"), "email-verification").await,
                        )?;
                    }
                    return Err(err);
                }
            };
            token_reply(
                state,
                user,
                headers,
                input["rememberMe"] != false,
                false,
                input["callbackURL"].as_str(),
                Some(&hash),
            )
            .await?
        }
        "getSession" => {
            if method == Method::POST {
                return Err(error(
                    405,
                    "METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED",
                    "POST method requires deferSessionRefresh to be enabled in session config",
                ));
            }
            let session =
                service::session_with_refresh(state, headers, query["disableRefresh"] != true)
                    .await?;
            let mut response_headers = HeaderMap::new();
            response_headers.insert(
                "cache-control",
                axum::http::HeaderValue::from_static("no-store"),
            );
            response_headers.insert("pragma", axum::http::HeaderValue::from_static("no-cache"));
            if let Some(current) = &session {
                // API routes renew silently, so every read re-aligns the stored cookie with the session expiry.
                if !cookies::dont_remember(&state.config, headers)
                    && let Some(age) = service::seconds_left(&current.session.expires_at)
                {
                    response_headers.extend(service::session_cookies(
                        state,
                        &current.session.token,
                        Some(age),
                    )?);
                }
            } else if let Some(token) = cookies::token(&state.config, headers) {
                db::execute(
                    &state.db,
                    "DELETE FROM session WHERE token=$1 AND expires_at<=now()",
                    vec![token.into()],
                )
                .await?;
                for (key, value) in cleared(state)? {
                    if let Some(key) = key {
                        response_headers.append(key, value);
                    }
                }
            }
            let mut reply = Reply::json(serde_json::to_value(session)?);
            reply.headers = response_headers;
            reply
        }
        "signOut" => {
            service::sign_out(state, headers).await?;
            let mut reply = Reply::json(json!({"success":true}));
            reply.headers = cleared(state)?;
            reply
        }
        "sendVerificationOTP" => {
            pipeline::form_csrf(state, headers)?;
            Reply::json(otp::send(state, field(input, "email"), field(input, "type")).await?)
        }
        "checkVerificationOTP" => {
            otp::public_kind(field(input, "type"))?;
            let email = otp::validate_email(field(input, "email"))?;
            otp::check(
                state,
                &format!("{}-otp-{email}", field(input, "type")),
                field(input, "otp"),
                false,
                None,
            )
            .await?;
            if service::find_user(state, &email).await?.is_none() {
                return Err(error(400, "USER_NOT_FOUND", "User not found"));
            }
            Reply::json(json!({"success":true}))
        }
        "verifyEmailOTP" => {
            otp::verify_email(state, field(input, "email"), field(input, "otp"), headers).await?
        }
        "requestEmailChangeEmailOTP" | "changeEmailEmailOTP" => {
            otp::change(state, input, headers, name == "requestEmailChangeEmailOTP").await?
        }
        "verifyPassword" => {
            let session = service::require_session(state, headers).await?;
            verify_password(state, &session.user.id, field(input, "password"), false).await?;
            Reply::json(success())
        }
        "changePassword" => {
            let session = service::require_session(state, headers).await?;
            service::check_password(field(input, "newPassword"))?;
            if field(input, "currentPassword").encode_utf16().count() > 128 {
                return Err(error(400, "PASSWORD_TOO_LONG", "Password too long"));
            }
            let verified = verify_password(
                state,
                &session.user.id,
                field(input, "currentPassword"),
                true,
            )
            .await?;
            let renewed = change_password(
                state,
                &session.user.id,
                field(input, "newPassword"),
                input["revokeOtherSessions"] == true,
                &verified,
                &session.session.token,
                headers,
            )
            .await?;
            let mut reply = Reply::json(json!({"token":null,"user":session.user}));
            if let Some(token) = renewed {
                reply.headers = service::signed_headers(
                    state,
                    &token,
                    !cookies::dont_remember(&state.config, headers),
                )?;
                reply.body["token"] = json!(token)
            }
            reply
        }
        "updateSession" => {
            service::require_session(state, headers).await?;
            return Err(pipeline::message(400, "No fields to update"));
        }
        "updateUser" => {
            let session = service::require_session(state, headers).await?;
            if input.get("email").is_some_and(pipeline::truthy) {
                return Err(error(
                    400,
                    "EMAIL_CAN_NOT_BE_UPDATED",
                    "Email can not be updated",
                ));
            }
            let Some(object) = input.as_object() else {
                return Err(error(
                    400,
                    "BODY_MUST_BE_AN_OBJECT",
                    "Body must be an object",
                ));
            };
            if !object.contains_key("name") && !object.contains_key("image") {
                return Err(pipeline::message(400, "No fields to update"));
            }
            let name = object.get("name").and_then(Value::as_str);
            let image = object.get("image");
            if object.get("name").is_some_and(|v| !v.is_string())
                || image.is_some_and(|v| !v.is_string() && !v.is_null())
            {
                return Err(error(400, "VALIDATION_ERROR", "Invalid user fields"));
            }
            db::execute(&state.db,"UPDATE \"user\" SET name=CASE WHEN $2 THEN $3 ELSE name END,image=CASE WHEN $4 THEN $5 ELSE image END,updated_at=date_trunc('milliseconds',now()) WHERE id=$1",vec![session.user.id.into(),name.is_some().into(),name.map(str::to_owned).into(),image.is_some().into(),image.and_then(Value::as_str).map(str::to_owned).into()]).await?;
            let mut reply = Reply::json(success());
            reply.headers = service::signed_headers(
                state,
                &session.session.token,
                !cookies::dont_remember(&state.config, headers),
            )?;
            reply
        }
        "listSessions" => {
            let session = service::require_fresh(state, headers).await?;
            let rows=db::rows(&state.db,"SELECT id,user_id AS \"userId\",token,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"expiresAt\",to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"createdAt\",to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"updatedAt\",ip_address AS \"ipAddress\",user_agent AS \"userAgent\" FROM session WHERE user_id=$1 AND expires_at>now()",vec![session.user.id.into()]).await?;
            Reply::json(json!(rows))
        }
        "revokeSession" | "revokeSessions" | "revokeOtherSessions" => {
            let session = service::require_session(state, headers).await?;
            if name == "revokeSession" {
                db::execute(
                    &state.db,
                    "DELETE FROM session WHERE user_id=$1 AND token=$2",
                    vec![session.user.id.into(), field(input, "token").into()],
                )
                .await?;
            } else if name == "revokeOtherSessions" {
                db::execute(
                    &state.db,
                    "DELETE FROM session WHERE user_id=$1 AND token<>$2",
                    vec![session.user.id.into(), session.session.token.into()],
                )
                .await?;
            } else {
                db::execute(
                    &state.db,
                    "DELETE FROM session WHERE user_id=$1",
                    vec![session.user.id.into()],
                )
                .await?;
            }
            Reply::json(success())
        }
        "listUserAccounts" => {
            let session = service::require_session(state, headers).await?;
            let accounts=db::rows(&state.db,"SELECT id,account_id AS \"accountId\",provider_id AS \"providerId\",user_id AS \"userId\",to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"createdAt\",to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS \"updatedAt\",scope FROM account WHERE user_id=$1",vec![session.user.id.into()]).await?;
            let accounts = accounts
                .into_iter()
                .map(|mut account| {
                    let scopes = field(&account, "scope")
                        .split(',')
                        .map(str::trim)
                        .filter(|v| !v.is_empty())
                        .map(str::to_owned)
                        .collect::<Vec<_>>();
                    account
                        .as_object_mut()
                        .ok_or_else(AppError::internal)?
                        .remove("scope");
                    account["scopes"] = json!(scopes);
                    Ok(account)
                })
                .collect::<Result<Vec<_>>>()?;
            Reply::json(json!(accounts))
        }
        "unlinkAccount" => {
            let session = service::require_fresh(state, headers).await?;
            let tx = state.db.begin().await?;
            otp::lock(&tx, &format!("credential:{}", session.user.id)).await?;
            let accounts = db::rows(
                &tx,
                "SELECT id FROM account WHERE user_id=$1",
                vec![session.user.id.clone().into()],
            )
            .await?;
            if accounts.len() == 1 {
                return Err(error(
                    400,
                    "FAILED_TO_UNLINK_LAST_ACCOUNT",
                    "You can't unlink your last account",
                ));
            }
            if !accounts.iter().any(|r| r["id"] == input["accountId"]) {
                return Err(error(400, "ACCOUNT_NOT_FOUND", "Account not found"));
            }
            db::execute(
                &tx,
                "DELETE FROM account WHERE user_id=$1 AND id=$2",
                vec![session.user.id.into(), field(input, "accountId").into()],
            )
            .await?;
            tx.commit().await?;
            Reply::json(success())
        }
        "getAccessToken" | "refreshToken" | "accountInfo" => {
            let Some(session) = service::get_session(state, headers).await? else {
                let mut reply = Reply::json(Value::Null);
                reply.status = StatusCode::UNAUTHORIZED;
                reply.text = Some(String::new());
                return Ok(reply);
            };
            let selection = if name == "accountInfo" { &query } else { input };
            let accounts = db::rows(
                &state.db,
                "SELECT provider_id FROM account WHERE user_id=$1 AND id=$2",
                vec![session.user.id.into(), field(selection, "accountId").into()],
            )
            .await?;
            let account = accounts
                .first()
                .ok_or_else(|| error(400, "ACCOUNT_NOT_FOUND", "Account not found"))?;
            if name == "accountInfo" {
                return Err(error(
                    400,
                    "PROVIDER_NOT_CONFIGURED",
                    "Account is not associated with a configured social provider.",
                ));
            }
            return Err(error(
                400,
                "PROVIDER_NOT_SUPPORTED",
                &format!(
                    "Provider {} is not supported.",
                    field(account, "provider_id")
                ),
            ));
        }
        "requestPasswordReset" => {
            let redirect = field(input, "redirectTo");
            if !redirect.is_empty() && !pipeline::trusted_web(state, redirect) {
                return Err(error(
                    403,
                    "INVALID_REDIRECT_URL",
                    "A trusted HTTPS reset URL is required",
                ));
            }
            if !state.config.email_enabled() {
                return Err(error(
                    400,
                    "RESET_PASSWORD_DISABLED",
                    "Reset password isn't enabled",
                ));
            }
            let (worker, address, redirect) = (
                state.clone(),
                field(input, "email").to_owned(),
                redirect.to_owned(),
            );
            email::detach(state, async move {
                let Some(user) = service::find_user(&worker, &address).await? else {
                    return Ok(());
                };
                let token = service::random_token();
                otp::store(&worker, &format!("reset-password:{token}"), &user.id, 3600).await?;
                let callback = format!(
                    "{}/api/auth/reset-password/{token}?callbackURL={}",
                    worker.config.auth_url.as_str().trim_end_matches('/'),
                    cookies::encode(&redirect)
                );
                email::send(
                    &worker,
                    &user.email,
                    email::reset(&worker, &user.email, &token, &callback),
                )
                .await
            })?;
            Reply::json(
                json!({"status":true,"message":"If this email exists in our system, check your email for the reset link"}),
            )
        }
        "resetPassword" => {
            let token = input["token"]
                .as_str()
                .filter(|v| !v.is_empty())
                .or_else(|| query["token"].as_str())
                .filter(|v| !v.is_empty())
                .ok_or_else(|| error(400, "INVALID_TOKEN", "Invalid token"))?;
            service::check_password(field(input, "newPassword"))?;
            let identifier = format!("reset-password:{token}");
            let user = db::rows(
                &state.db,
                "SELECT value FROM verification WHERE identifier=$1 AND expires_at>=now()",
                vec![identifier.clone().into()],
            )
            .await?
            .first()
            .and_then(|row| row["value"].as_str())
            .ok_or_else(|| error(400, "INVALID_TOKEN", "Invalid token"))?
            .to_owned();
            let hash = password::hash(field(input, "newPassword"))
                .await
                .map_err(|_| AppError::internal())?;
            let tx = state.db.begin().await?;
            // Serialize the account before touching any of its reset rows, including sibling links.
            otp::lock(&tx, &format!("credential:{user}")).await?;
            otp::lock(&tx, &identifier).await?;
            if db::rows(&tx,"DELETE FROM verification WHERE identifier=$1 AND value=$2 AND expires_at>=now() RETURNING value",vec![identifier.into(),user.clone().into()]).await?.is_empty() {
                return Err(error(400, "INVALID_TOKEN", "Invalid token"));
            }
            write_password(&tx, &user, &hash).await?;
            // Other reset links already mailed must not reset the new password again.
            db::execute(
                &tx,
                "DELETE FROM verification WHERE identifier LIKE 'reset-password:%' AND value=$1",
                vec![user.clone().into()],
            )
            .await?;
            db::execute(
                &tx,
                "DELETE FROM session WHERE user_id=$1",
                vec![user.into()],
            )
            .await?;
            tx.commit().await?;
            Reply::json(success())
        }
        "requestPasswordResetCallback" => {
            let token = uri.path().rsplit('/').next().unwrap_or("");
            let valid = !db::rows(
                &state.db,
                "SELECT id FROM verification WHERE identifier=$1 AND expires_at>=now()",
                vec![format!("reset-password:{token}").into()],
            )
            .await?
            .is_empty();
            let callback = field(&query, "callbackURL");
            if !pipeline::trusted_web(state, callback) {
                return Err(error(403, "INVALID_CALLBACK_URL", "Invalid callbackURL"));
            }
            Reply::redirect(&with_query(
                callback,
                if valid { "token" } else { "error" },
                if valid { token } else { "INVALID_TOKEN" },
                state,
            )?)?
        }
        "sendVerificationEmail" => {
            if !state.config.email_enabled() {
                return Err(error(
                    400,
                    "VERIFICATION_EMAIL_NOT_ENABLED",
                    "Verification email isn't enabled",
                ));
            }
            let address = field(input, "email").to_lowercase();
            let start = std::time::Instant::now();
            if let Some(session) = service::get_session(state, headers).await? {
                if session.user.email != address {
                    return Err(error(400, "EMAIL_MISMATCH", "Email mismatch"));
                }
                if session.user.email_verified {
                    return Err(error(
                        400,
                        "EMAIL_ALREADY_VERIFIED",
                        "Email already verified",
                    ));
                }
                otp::send(state, &address, "email-verification").await?;
            } else if let Some(user) = service::find_user(state, &address).await?
                && !user.email_verified
            {
                quiet_limit(otp::send(state, &address, "email-verification").await)?;
            }
            if let Some(remaining) =
                std::time::Duration::from_millis(500).checked_sub(start.elapsed())
            {
                tokio::time::sleep(remaining).await;
            }
            Reply::json(success())
        }
        "changeEmail" => {
            service::require_session(state, headers).await?;
            return Err(error(
                400,
                "CHANGE_EMAIL_DISABLED",
                "Change email is disabled",
            ));
        }
        "deleteUser" => {
            let session = service::require_session(state, headers).await?;
            if field(input, "password").encode_utf16().count() > 128 {
                return Err(error(400, "PASSWORD_TOO_LONG", "Password too long"));
            }
            // Every account has a credential, so deletion always re-checks the password.
            verify_password(state, &session.user.id, field(input, "password"), true).await?;
            delete_user(state, &session.user.id).await?;
            let mut reply = Reply::json(json!({"success":true,"message":"User deleted"}));
            reply.headers = cleared(state)?;
            reply
        }
        "deleteUserCallback" => {
            return Err(error(
                404,
                "DELETE_USER_DISABLED",
                "Delete user is disabled",
            ));
        }
        "signInSocial" => return Err(error(404, "PROVIDER_NOT_FOUND", "Provider not found")),
        "linkSocialAccount" => {
            service::require_session(state, headers).await?;
            return Err(error(404, "PROVIDER_NOT_FOUND", "Provider not found"));
        }
        "callbackOAuth" => {
            let base = format!(
                "{}/api/auth",
                state.config.auth_url.as_str().trim_end_matches('/')
            );
            if method == Method::POST {
                let mut pairs = url::form_urlencoded::Serializer::new(String::new());
                if let Some(map) = body.and_then(Value::as_object) {
                    for (key, value) in map {
                        if let Some(value) = value.as_str() {
                            pairs.append_pair(key, value);
                        }
                    }
                }
                Reply::redirect(&format!(
                    "{base}{}?{}",
                    uri.path().trim_start_matches("/api/auth"),
                    pairs.finish()
                ))?
            } else {
                Reply::redirect(&format!("{base}/error?error=state_not_found"))?
            }
        }
        // No social provider is configured, so the Expo proxy has no legitimate target to redirect to.
        "expoAuthorizationProxy" => {
            return Err(error(404, "PROVIDER_NOT_FOUND", "Provider not found"));
        }
        "ok" => Reply::json(json!({"ok":true})),
        "error" => Reply::html(include_str!("error_page.html").into()),
        _ => return Err(AppError::not_found("Not found")),
    };
    Ok(result)
}
