//! HTTP API and static web app.
//!
//! Auth: a random session token in an HttpOnly cookie (only its SHA-256 is stored). Every
//! state-changing request must carry the header `X-FT: 1`, which a page on another site can't
//! send without a CORS preflight this server never allows — that is the CSRF protection.

use crate::store::{self, Role, User};
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, FromRequestParts, Multipart, Path as P, Request, State};
use axum::http::{header, request::Parts, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use ft_core::error::{fail, AppError, R};
use ft_core::journal::Author;
use ft_core::{backup, commands, db, gedcom, media, poster, sample, DB_FILE};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value as J};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub struct TreeHandle {
    pub conn: Mutex<Connection>,
    pub dir: PathBuf,
}

pub struct App {
    pub data: PathBuf,
    pub db: Mutex<Connection>,
    pub trees: Mutex<HashMap<i64, Arc<TreeHandle>>>,
    pub secure_cookies: bool,
    throttle: Mutex<HashMap<String, (u32, i64)>>,
}

pub type Shared = Arc<App>;

impl App {
    pub fn new(data: PathBuf, secure_cookies: bool) -> R<Shared> {
        std::fs::create_dir_all(data.join("trees"))?;
        let _ = std::fs::remove_dir_all(data.join("tmp"));
        std::fs::create_dir_all(data.join("tmp"))?;
        let db = store::open(&data.join("server.db"))?;
        Ok(Arc::new(App { data, db: Mutex::new(db), trees: Mutex::new(HashMap::new()), secure_cookies, throttle: Mutex::new(HashMap::new()) }))
    }

    fn tree_dir(&self, id: i64) -> PathBuf {
        self.data.join("trees").join(id.to_string())
    }

    pub fn tree(&self, id: i64) -> R<Arc<TreeHandle>> {
        let mut g = self.trees.lock().unwrap();
        if let Some(t) = g.get(&id) {
            return Ok(t.clone());
        }
        let dir = self.tree_dir(id);
        if !dir.join(DB_FILE).exists() {
            return fail("That family's data is missing.");
        }
        for sub in ["media", "thumbs", "backups"] {
            std::fs::create_dir_all(dir.join(sub))?;
        }
        let conn = db::open(&dir.join(DB_FILE))?;
        let _ = backup::auto_backup(&conn, &dir);
        let h = Arc::new(TreeHandle { conn: Mutex::new(conn), dir });
        g.insert(id, h.clone());
        Ok(h)
    }

    fn tmp(&self) -> R<PathBuf> {
        let d = self.data.join("tmp").join(store::random_token());
        std::fs::create_dir_all(&d)?;
        Ok(d)
    }
}

// ---------------------------------------------------------------- errors

pub struct ApiError(StatusCode, String);

impl From<AppError> for ApiError {
    fn from(e: AppError) -> Self {
        ApiError(StatusCode::BAD_REQUEST, e.0)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

type ApiR<T> = Result<T, ApiError>;

fn forbidden(msg: &str) -> ApiError {
    ApiError(StatusCode::FORBIDDEN, msg.into())
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> R<T> + Send + 'static) -> ApiR<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| ApiError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?.map_err(Into::into)
}

// ---------------------------------------------------------------- auth

const COOKIE: &str = "ft_session";

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, _)| *k == COOKIE)
        .map(|(_, v)| v.to_string())
}

fn session_cookie(app: &App, token: &str, max_age: i64) -> HeaderValue {
    let secure = if app.secure_cookies { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}{secure}")).unwrap()
}

/// The signed-in user (401 otherwise).
pub struct Authed(pub User);

impl FromRequestParts<Shared> for Authed {
    type Rejection = ApiError;
    async fn from_request_parts(parts: &mut Parts, app: &Shared) -> Result<Self, Self::Rejection> {
        let unauth = || ApiError(StatusCode::UNAUTHORIZED, "Please sign in.".into());
        let token = cookie_token(&parts.headers).ok_or_else(unauth)?;
        let user = store::session_user(&app.db.lock().unwrap(), &token)?.ok_or_else(unauth)?;
        Ok(Authed(user))
    }
}

impl Authed {
    fn author(&self) -> Author {
        Author { id: self.0.id, name: self.0.display_name.clone() }
    }
}

fn require(app: &App, tree: i64, user: &User, min: Role) -> ApiR<Role> {
    match store::role_of(&app.db.lock().unwrap(), tree, user.id)? {
        Some(r) if r >= min => Ok(r),
        Some(_) => Err(forbidden(match min {
            Role::Owner => "Only an owner of this family can do that.",
            _ => "You can look at this family but not change it.",
        })),
        None => Err(ApiError(StatusCode::NOT_FOUND, "No such family.".into())),
    }
}

async fn csrf(req: Request, next: Next) -> Response {
    let changes = !matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if changes && req.uri().path().starts_with("/api/") && req.headers().get("x-ft").map(|v| v != "1").unwrap_or(true) {
        return ApiError(StatusCode::FORBIDDEN, "Missing request header.".into()).into_response();
    }
    let mut res = next.run(req).await;
    let h = res.headers_mut();
    h.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    h.insert("referrer-policy", HeaderValue::from_static("same-origin"));
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    res
}

// ---------------------------------------------------------------- session routes

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Creds {
    username: String,
    password: String,
    #[serde(default)]
    display_name: String,
    #[serde(default)]
    token: String,
}

async fn session(State(app): State<Shared>, headers: HeaderMap) -> ApiR<Json<J>> {
    let c = app.db.lock().unwrap();
    let user = match cookie_token(&headers) {
        Some(t) => store::session_user(&c, &t)?,
        None => None,
    };
    Ok(Json(json!({ "user": user, "setupNeeded": store::user_count(&c)? == 0 })))
}

fn signed_in(app: &App, user: &User) -> ApiR<Response> {
    let token = store::new_session(&app.db.lock().unwrap(), user.id)?;
    let mut res = Json(json!({ "user": user })).into_response();
    res.headers_mut().insert(header::SET_COOKIE, session_cookie(app, &token, store::SESSION_DAYS * 86_400));
    Ok(res)
}

/// First run: the first account becomes the administrator.
async fn setup(State(app): State<Shared>, Json(c): Json<Creds>) -> ApiR<Response> {
    let user = {
        let db = app.db.lock().unwrap();
        if store::user_count(&db)? > 0 {
            return Err(forbidden("This server is already set up."));
        }
        store::create_user(&db, &c.username, &c.display_name, &c.password, true)?
    };
    signed_in(&app, &user)
}

async fn login(State(app): State<Shared>, Json(c): Json<Creds>) -> ApiR<Response> {
    let key = c.username.trim().to_lowercase();
    {
        let t = app.throttle.lock().unwrap();
        if let Some((_, until)) = t.get(&key) {
            if *until > store::now() {
                return Err(ApiError(StatusCode::TOO_MANY_REQUESTS, format!("Too many attempts. Try again in {} seconds.", until - store::now())));
            }
        }
    }
    let (username, password) = (c.username.clone(), c.password.clone());
    let app2 = app.clone();
    let user = blocking(move || store::login(&app2.db.lock().unwrap(), &username, &password)).await?;
    let mut t = app.throttle.lock().unwrap();
    match user {
        Some(u) => {
            t.remove(&key);
            drop(t);
            signed_in(&app, &u)
        }
        None => {
            let e = t.entry(key).or_insert((0, 0));
            e.0 += 1;
            if e.0 >= 5 {
                e.1 = store::now() + (30i64 << (e.0 - 5).min(5));
            }
            Err(ApiError(StatusCode::UNAUTHORIZED, "Wrong username or password.".into()))
        }
    }
}

async fn logout(State(app): State<Shared>, headers: HeaderMap) -> ApiR<Response> {
    if let Some(t) = cookie_token(&headers) {
        store::end_session(&app.db.lock().unwrap(), &t)?;
    }
    let mut res = Json(json!({})).into_response();
    res.headers_mut().insert(header::SET_COOKIE, session_cookie(&app, "", 0));
    Ok(res)
}

async fn invite_info(State(app): State<Shared>, P(token): P<String>) -> ApiR<Json<J>> {
    let info = store::invite_info(&app.db.lock().unwrap(), &token)?;
    Ok(Json(json!({ "invite": info })))
}

/// Create an account with an invitation link.
async fn register(State(app): State<Shared>, Json(c): Json<Creds>) -> ApiR<Response> {
    let user = {
        let db = app.db.lock().unwrap();
        if store::invite_info(&db, &c.token)?.is_none() {
            return Err(forbidden("This invitation link has expired or was already used."));
        }
        let u = store::create_user(&db, &c.username, &c.display_name, &c.password, false)?;
        store::accept_invite(&db, &c.token, u.id)?;
        u
    };
    signed_in(&app, &user)
}

/// A signed-in user opens an invitation to another family.
async fn accept(State(app): State<Shared>, me: Authed, P(token): P<String>) -> ApiR<Json<J>> {
    let tree = store::accept_invite(&app.db.lock().unwrap(), &token, me.0.id)?;
    Ok(Json(json!({ "tree": tree })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountChange {
    display_name: Option<String>,
    new_password: Option<String>,
    current_password: String,
}

async fn account(State(app): State<Shared>, me: Authed, Json(a): Json<AccountChange>) -> ApiR<Response> {
    let user = {
        let db = app.db.lock().unwrap();
        if store::login(&db, &me.0.username, &a.current_password)?.is_none() {
            return Err(forbidden("Your current password is not right."));
        }
        let u = store::update_user(&db, me.0.id, a.display_name, None, None)?;
        if let Some(pw) = a.new_password.filter(|p| !p.is_empty()) {
            store::set_password(&db, me.0.id, &pw)?;
        }
        u
    };
    signed_in(&app, &user) // a new session: changing the password ended the old ones
}

// ---------------------------------------------------------------- admin

fn admin_only(me: &Authed) -> ApiR<()> {
    if me.0.is_admin {
        Ok(())
    } else {
        Err(forbidden("Only an administrator can do that."))
    }
}

async fn admin_users(State(app): State<Shared>, me: Authed) -> ApiR<Json<J>> {
    admin_only(&me)?;
    Ok(Json(json!({ "users": store::list_users(&app.db.lock().unwrap())? })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewUser {
    username: String,
    display_name: String,
    password: String,
    #[serde(default)]
    is_admin: bool,
}

async fn admin_create_user(State(app): State<Shared>, me: Authed, Json(u): Json<NewUser>) -> ApiR<Json<J>> {
    admin_only(&me)?;
    let user = store::create_user(&app.db.lock().unwrap(), &u.username, &u.display_name, &u.password, u.is_admin)?;
    Ok(Json(json!({ "user": user })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UserChange {
    display_name: Option<String>,
    is_admin: Option<bool>,
    disabled: Option<bool>,
    password: Option<String>,
}

async fn admin_update_user(State(app): State<Shared>, me: Authed, P(id): P<i64>, Json(u): Json<UserChange>) -> ApiR<Json<J>> {
    admin_only(&me)?;
    let db = app.db.lock().unwrap();
    if id == me.0.id && u.disabled == Some(true) {
        return Err(forbidden("You can't disable your own account."));
    }
    let user = store::update_user(&db, id, u.display_name, u.is_admin, u.disabled)?;
    if let Some(pw) = u.password.filter(|p| !p.is_empty()) {
        store::set_password(&db, id, &pw)?;
    }
    Ok(Json(json!({ "user": user })))
}

#[derive(Deserialize)]
struct InviteReq {
    role: Option<String>,
    note: Option<String>,
}

/// An invitation to create an account without joining a family.
async fn admin_invite(State(app): State<Shared>, me: Authed, Json(r): Json<InviteReq>) -> ApiR<Json<J>> {
    admin_only(&me)?;
    let token = store::create_invite(&app.db.lock().unwrap(), None, Role::Viewer, me.0.id, r.note)?;
    Ok(Json(json!({ "token": token })))
}

// ---------------------------------------------------------------- families

async fn list_trees(State(app): State<Shared>, me: Authed) -> ApiR<Json<J>> {
    Ok(Json(json!({ "trees": store::trees_of(&app.db.lock().unwrap(), me.0.id)? })))
}

#[derive(Deserialize)]
struct NameReq {
    name: String,
}

fn new_tree_dir(app: &App, name: &str, owner: i64) -> R<(i64, PathBuf)> {
    let id = store::create_tree(&app.db.lock().unwrap(), name, owner)?;
    let dir = app.tree_dir(id);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir)?;
    Ok((id, dir))
}

fn drop_tree(app: &App, id: i64) {
    app.trees.lock().unwrap().remove(&id);
    let _ = store::delete_tree(&app.db.lock().unwrap(), id);
    let _ = std::fs::remove_dir_all(app.tree_dir(id));
}

async fn create_tree(State(app): State<Shared>, me: Authed, Json(r): Json<NameReq>) -> ApiR<Json<J>> {
    let a = app.clone();
    let id = blocking(move || {
        let (id, dir) = new_tree_dir(&a, &r.name, me.0.id)?;
        let c = db::open(&dir.join(DB_FILE))?;
        db::meta_set(&c, "name", r.name.trim())?;
        Ok(id)
    })
    .await?;
    Ok(Json(json!({ "id": id })))
}

async fn create_sample(State(app): State<Shared>, me: Authed) -> ApiR<Json<J>> {
    let a = app.clone();
    let id = blocking(move || {
        let (id, dir) = new_tree_dir(&a, "Sample family", me.0.id)?;
        let mut c = db::open(&dir.join(DB_FILE))?;
        sample::build(&mut c)?;
        Ok(id)
    })
    .await?;
    Ok(Json(json!({ "id": id })))
}

struct Upload {
    files: Vec<(PathBuf, String)>,
    fields: HashMap<String, String>,
    dir: PathBuf,
}

impl Drop for Upload {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn clean_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("file");
    let s: String = base.chars().map(|c| if r#"<>:"|?*"#.contains(c) || c.is_control() { '_' } else { c }).collect();
    let s = s.trim_matches(['.', ' ']).to_string();
    if s.is_empty() {
        "file".into()
    } else {
        s.chars().take(150).collect()
    }
}

/// Save a multipart upload into a temporary folder (removed when the `Upload` is dropped).
async fn receive(app: &App, mut mp: Multipart) -> ApiR<Upload> {
    let mut up = Upload { files: vec![], fields: HashMap::new(), dir: app.tmp()? };
    let mut n = 0;
    while let Some(mut field) = mp.next_field().await.map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))? {
        let name = field.name().unwrap_or("").to_string();
        match field.file_name().map(clean_file_name) {
            Some(file) => {
                n += 1;
                let path = up.dir.join(format!("{n}")).join(&file);
                std::fs::create_dir_all(path.parent().unwrap()).map_err(AppError::from)?;
                let mut out = tokio::fs::File::create(&path).await.map_err(AppError::from)?;
                while let Some(chunk) = field.chunk().await.map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))? {
                    tokio::io::AsyncWriteExt::write_all(&mut out, &chunk).await.map_err(AppError::from)?;
                }
                up.files.push((path, file));
            }
            None => {
                let text = field.text().await.map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
                up.fields.insert(name, text);
            }
        }
    }
    Ok(up)
}

async fn import_gedcom(State(app): State<Shared>, me: Authed, mp: Multipart) -> ApiR<Json<J>> {
    let up = receive(&app, mp).await?;
    let a = app.clone();
    let res = blocking(move || {
        let Some((path, name)) = up.files.first().cloned() else { return fail("Choose a GEDCOM file.") };
        let stem = Path::new(&name).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Imported family".into());
        let (id, dir) = new_tree_dir(&a, &stem, me.0.id)?;
        let result = (|| {
            let mut c = db::open(&dir.join(DB_FILE))?;
            let report = gedcom::import_file(&mut c, &dir, &path)?;
            db::meta_set(&c, "name", &stem)?;
            Ok(report)
        })();
        drop(up);
        match result {
            Ok(report) => Ok(json!({ "id": id, "report": report })),
            Err(e) => {
                drop_tree(&a, id);
                Err(e)
            }
        }
    })
    .await?;
    Ok(Json(res))
}

/// A backup zip (from here or from the desktop app) becomes a new family.
async fn restore(State(app): State<Shared>, me: Authed, mp: Multipart) -> ApiR<Json<J>> {
    let up = receive(&app, mp).await?;
    let a = app.clone();
    let id = blocking(move || {
        let Some((path, name)) = up.files.first().cloned() else { return fail("Choose a backup file.") };
        let stem = Path::new(&name).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Restored family".into());
        let (id, dir) = new_tree_dir(&a, &stem, me.0.id)?;
        let result = backup::restore(&path, &dir).and_then(|_| {
            let c = db::open(&dir.join(DB_FILE))?;
            let name = db::meta_get(&c, "name")?.unwrap_or(stem);
            store::rename_tree(&a.db.lock().unwrap(), id, &name)?;
            // undo history belongs to the place it was made
            c.execute("DELETE FROM change", [])?;
            Ok(())
        });
        match result {
            Ok(()) => Ok(id),
            Err(e) => {
                drop_tree(&a, id);
                Err(e)
            }
        }
    })
    .await?;
    Ok(Json(json!({ "id": id })))
}

// ---------------------------------------------------------------- one family

async fn members(State(app): State<Shared>, me: Authed, P(tree): P<i64>) -> ApiR<Json<J>> {
    let role = require(&app, tree, &me.0, Role::Viewer)?;
    let db = app.db.lock().unwrap();
    let invites = if role == Role::Owner { json!(store::pending_invites(&db, tree)?) } else { json!([]) };
    Ok(Json(json!({ "members": store::members(&db, tree)?, "invites": invites, "role": role })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MemberReq {
    username: Option<String>,
    user_id: Option<i64>,
    role: Option<String>,
}

/// Add an existing user by username, change a member's role, or remove them (role null).
async fn set_member(State(app): State<Shared>, me: Authed, P(tree): P<i64>, Json(m): Json<MemberReq>) -> ApiR<Json<J>> {
    let leaving = m.user_id == Some(me.0.id) && m.role.is_none();
    if !leaving {
        require(&app, tree, &me.0, Role::Owner)?;
    }
    let db = app.db.lock().unwrap();
    let uid = match (m.user_id, &m.username) {
        (Some(id), _) => id,
        (None, Some(u)) => store::find_by_username(&db, u)?.ok_or_else(|| AppError(format!("There is no account called {u}. Send them an invitation link instead.")))?.id,
        _ => return Err(AppError("Who?".into()).into()),
    };
    let role = m.role.as_deref().map(Role::parse).transpose()?;
    store::set_member(&db, tree, uid, role)?;
    Ok(Json(json!({ "members": store::members(&db, tree)? })))
}

async fn create_invite(State(app): State<Shared>, me: Authed, P(tree): P<i64>, Json(r): Json<InviteReq>) -> ApiR<Json<J>> {
    require(&app, tree, &me.0, Role::Owner)?;
    let role = Role::parse(r.role.as_deref().unwrap_or("editor"))?;
    let token = store::create_invite(&app.db.lock().unwrap(), Some(tree), role, me.0.id, r.note)?;
    Ok(Json(json!({ "token": token })))
}

async fn revoke_invite(State(app): State<Shared>, me: Authed, P((tree, id)): P<(i64, String)>) -> ApiR<Json<J>> {
    require(&app, tree, &me.0, Role::Owner)?;
    store::revoke_invite(&app.db.lock().unwrap(), tree, &id)?;
    Ok(Json(json!({})))
}

async fn rename(State(app): State<Shared>, me: Authed, P(tree): P<i64>, Json(r): Json<NameReq>) -> ApiR<Json<J>> {
    require(&app, tree, &me.0, Role::Owner)?;
    store::rename_tree(&app.db.lock().unwrap(), tree, &r.name)?;
    let t = app.tree(tree)?;
    db::meta_set(&t.conn.lock().unwrap(), "name", r.name.trim())?;
    Ok(Json(json!({})))
}

async fn delete_tree(State(app): State<Shared>, me: Authed, P(tree): P<i64>) -> ApiR<Json<J>> {
    require(&app, tree, &me.0, Role::Owner)?;
    let a = app.clone();
    blocking(move || {
        drop_tree(&a, tree);
        Ok(())
    })
    .await?;
    Ok(Json(json!({})))
}

/// The tree commands: the same names and arguments as the desktop app's.
async fn call(State(app): State<Shared>, me: Authed, P((tree, cmd)): P<(i64, String)>, body: Option<Json<J>>) -> ApiR<Json<J>> {
    let min = if commands::is_read(&cmd) { Role::Viewer } else { Role::Editor };
    require(&app, tree, &me.0, min)?;
    let args = body.map(|b| b.0).unwrap_or(J::Null);
    let t = app.tree(tree)?;
    let author = me.author();
    let out = blocking(move || {
        let mut c = t.conn.lock().unwrap();
        let mut out = commands::call(&mut c, &cmd, &args, Some(author))?;
        if cmd == "tree_data" {
            // the family's name is kept by the server
            let _ = &mut out;
        }
        Ok(out)
    })
    .await?;
    Ok(Json(out))
}

async fn upload_media(State(app): State<Shared>, me: Authed, P(tree): P<i64>, mp: Multipart) -> ApiR<Json<J>> {
    require(&app, tree, &me.0, Role::Editor)?;
    let up = receive(&app, mp).await?;
    let t = app.tree(tree)?;
    let author = me.author();
    let res = blocking(move || {
        let person = up.fields.get("person").and_then(|p| p.parse::<i64>().ok());
        // keep the original names: media rows record them
        let paths: Vec<String> = up.files.iter().map(|(p, _)| p.to_string_lossy().to_string()).collect();
        let mut c = t.conn.lock().unwrap();
        let n = paths.len();
        let mut tx = ft_core::journal::Tx::begin_as(&mut c, "Add photos", Some(author))?;
        tx.set_label(&if n == 1 { "Add a photo or document".to_string() } else { format!("Add {n} photos or documents") });
        let r = media::import(&mut tx, &t.dir, &paths, person)?;
        tx.commit()?;
        drop(up);
        Ok(r)
    })
    .await?;
    Ok(Json(serde_json::to_value(res).map_err(AppError::from)?))
}

async fn get_media(State(app): State<Shared>, me: Authed, P((tree, path)): P<(i64, String)>) -> ApiR<Response> {
    require(&app, tree, &me.0, Role::Viewer)?;
    let t = app.tree(tree)?;
    let (bytes, mime) = blocking(move || {
        let Some((file, mime)) = media::resolve(&t.dir, &path) else { return fail("Not found") };
        if !file.exists() && path.starts_with("thumb/") {
            let hash = path.split('/').nth(1).unwrap_or_default().to_string();
            if let Ok(rd) = std::fs::read_dir(t.dir.join("media")) {
                if let Some(orig) = rd.flatten().map(|e| e.path()).find(|p| p.file_stem().map(|s| s.to_string_lossy() == hash).unwrap_or(false)) {
                    if let Ok(img) = media::load_image(&orig) {
                        let _ = media::make_thumbs(&t.dir, &hash, &img);
                    }
                }
            }
        }
        Ok((std::fs::read(&file).map_err(|_| AppError("Not found".into()))?, mime))
    })
    .await
    .map_err(|e| ApiError(StatusCode::NOT_FOUND, e.1))?;
    Ok(([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=31536000, immutable")], bytes).into_response())
}

fn download(bytes: Vec<u8>, name: &str, mime: &str) -> Response {
    let ascii: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || " .-_()".contains(c) { c } else { '_' }).collect();
    let utf8: String = name.bytes().map(|b| if b.is_ascii_alphanumeric() || b".-_".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect();
    Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_DISPOSITION, format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{utf8}"))
        .body(Body::from(bytes))
        .unwrap()
}

fn tree_name(app: &App, tree: i64) -> String {
    app.db.lock().unwrap().query_row("SELECT name FROM trees WHERE id = ?", [tree], |r| r.get::<_, String>(0)).unwrap_or_else(|_| "Family".into())
}

#[derive(Deserialize)]
struct GedcomReq {
    version: gedcom::Version,
    privacy: gedcom::Privacy,
}

async fn export_gedcom(State(app): State<Shared>, me: Authed, P(tree): P<i64>, Json(r): Json<GedcomReq>) -> ApiR<Response> {
    require(&app, tree, &me.0, Role::Viewer)?;
    let t = app.tree(tree)?;
    let name = tree_name(&app, tree);
    let tmp = app.tmp()?;
    let v7 = r.version == gedcom::Version::V7;
    let bytes = blocking(move || {
        // 5.5.1: a zip of the .ged and its media folder, so it is one download
        let out = tmp.join(if v7 { "family.gdz" } else { "family.ged" });
        let res = (|| {
            let c = t.conn.lock().unwrap();
            gedcom::export(&c, &t.dir, &out, r.version, r.privacy)?;
            drop(c);
            if v7 {
                return Ok(std::fs::read(&out)?);
            }
            let media_dir = tmp.join("family media");
            if !media_dir.exists() {
                return Ok(std::fs::read(&out)?);
            }
            let zip_path = tmp.join("family.zip");
            let mut zip = zip::ZipWriter::new(std::fs::File::create(&zip_path)?);
            let o = zip::write::SimpleFileOptions::default();
            zip.start_file("family.ged", o)?;
            std::io::copy(&mut std::fs::File::open(&out)?, &mut zip)?;
            for e in std::fs::read_dir(&media_dir)?.flatten() {
                zip.start_file(format!("family media/{}", e.file_name().to_string_lossy()), o)?;
                std::io::copy(&mut std::fs::File::open(e.path())?, &mut zip)?;
            }
            zip.finish()?;
            Ok(std::fs::read(&zip_path)?)
        })();
        let _ = std::fs::remove_dir_all(&tmp);
        res
    })
    .await?;
    let is_zip = bytes.starts_with(b"PK");
    let ext = if v7 { "gdz" } else if is_zip { "zip" } else { "ged" };
    Ok(download(bytes, &format!("{name}.{ext}"), if is_zip { "application/zip" } else { "text/plain; charset=utf-8" }))
}

#[derive(Deserialize)]
struct PosterReq {
    svg: String,
    options: poster::PosterOptions,
}

async fn export_poster(State(app): State<Shared>, me: Authed, P(tree): P<i64>, Json(r): Json<PosterReq>) -> ApiR<Response> {
    require(&app, tree, &me.0, Role::Viewer)?;
    let name = tree_name(&app, tree);
    let tmp = app.tmp()?;
    let ext = match r.options.format {
        poster::Format::Pdf => "pdf",
        poster::Format::Png => "png",
        poster::Format::Svg => "svg",
    };
    let (bytes, rep) = blocking(move || {
        let out = tmp.join(format!("poster.{ext}"));
        let res = poster::export(&r.svg, &out, &r.options).and_then(|rep| Ok((std::fs::read(&out)?, rep)));
        let _ = std::fs::remove_dir_all(&tmp);
        res
    })
    .await?;
    let mime = match ext {
        "pdf" => "application/pdf",
        "png" => "image/png",
        _ => "image/svg+xml",
    };
    let mut res = download(bytes, &format!("{name}.{ext}"), mime);
    res.headers_mut().insert("x-pages", HeaderValue::from(rep.pages));
    res.headers_mut().insert("x-size", HeaderValue::from_str(&format!("{}x{}", rep.width, rep.height)).unwrap());
    Ok(res)
}

/// The whole family as a backup zip — opens in the desktop app (Restore a backup).
async fn export_backup(State(app): State<Shared>, me: Authed, P(tree): P<i64>) -> ApiR<Response> {
    require(&app, tree, &me.0, Role::Viewer)?;
    let t = app.tree(tree)?;
    let name = tree_name(&app, tree);
    let tmp = app.tmp()?;
    let bytes = blocking(move || {
        let out = tmp.join("backup.zip");
        let res = (|| {
            let c = t.conn.lock().unwrap();
            db::meta_set(&c, "name", &name)?;
            backup::backup(&c, &t.dir, &out)?;
            Ok(std::fs::read(&out)?)
        })();
        let _ = std::fs::remove_dir_all(&tmp);
        res
    })
    .await?;
    let day = ft_core::backup::stamp(store::now()).0;
    Ok(download(bytes, &format!("{} {day}.zip", tree_name(&app, tree)), "application/zip"))
}

// ---------------------------------------------------------------- static web app

#[derive(rust_embed::Embed)]
#[folder = "../dist-web"]
struct Web;

async fn static_files(req: Request) -> Response {
    let path = req.uri().path().trim_start_matches('/');
    let (file, path) = match Web::get(path) {
        Some(f) if !path.is_empty() => (f, path.to_string()),
        _ => match Web::get("index.html") {
            Some(f) => (f, "index.html".to_string()),
            None => return (StatusCode::NOT_FOUND, "The web app was not built (npm run build:web).").into_response(),
        },
    };
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    let cache = if path.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    ([(header::CONTENT_TYPE, mime.as_ref().to_string()), (header::CACHE_CONTROL, cache.to_string())], file.data.into_owned()).into_response()
}

pub fn router(app: Shared) -> Router {
    Router::new()
        .route("/api/session", get(session))
        .route("/api/setup", post(setup))
        .route("/api/login", post(login))
        .route("/api/logout", post(logout))
        .route("/api/invite/{token}", get(invite_info))
        .route("/api/invite/{token}/accept", post(accept))
        .route("/api/register", post(register))
        .route("/api/account", post(account))
        .route("/api/admin/users", get(admin_users).post(admin_create_user))
        .route("/api/admin/users/{id}", post(admin_update_user))
        .route("/api/admin/invites", post(admin_invite))
        .route("/api/trees", get(list_trees).post(create_tree))
        .route("/api/trees/sample", post(create_sample))
        .route("/api/trees/import", post(import_gedcom))
        .route("/api/trees/restore", post(restore))
        .route("/api/t/{tree}/members", get(members).post(set_member))
        .route("/api/t/{tree}/invites", post(create_invite))
        .route("/api/t/{tree}/invites/{id}", axum::routing::delete(revoke_invite))
        .route("/api/t/{tree}/rename", post(rename))
        .route("/api/t/{tree}", axum::routing::delete(delete_tree))
        .route("/api/t/{tree}/call/{cmd}", post(call))
        .route("/api/t/{tree}/media", post(upload_media))
        .route("/api/t/{tree}/media/{*path}", get(get_media))
        .route("/api/t/{tree}/export/gedcom", post(export_gedcom))
        .route("/api/t/{tree}/export/poster", post(export_poster))
        .route("/api/t/{tree}/export/backup", get(export_backup))
        .fallback(static_files)
        .layer(middleware::from_fn(csrf))
        .layer(DefaultBodyLimit::max(512 * 1024 * 1024))
        .with_state(app)
}
