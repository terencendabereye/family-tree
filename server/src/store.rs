//! Accounts, sessions, families (trees), members and invites, in `<data>/server.db`.
//! Each family's own data is a normal tree folder `<data>/trees/<id>/` — the same format as the
//! desktop app, so a backup zip opens there unchanged.

use argon2::password_hash::phc::PasswordHash;
use argon2::password_hash::{PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use ft_core::error::{fail, AppError, R};
use rand::RngCore;
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;

pub const SESSION_DAYS: i64 = 30;
pub const INVITE_DAYS: i64 = 14;

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS trees(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id),
  created INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE IF NOT EXISTS members(
  tree_id INTEGER NOT NULL REFERENCES trees(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  PRIMARY KEY (tree_id, user_id)
);
CREATE TABLE IF NOT EXISTS invites(
  token_hash TEXT PRIMARY KEY,
  tree_id INTEGER REFERENCES trees(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  note TEXT,
  created_by INTEGER REFERENCES users(id),
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  expires INTEGER NOT NULL,
  used_by INTEGER REFERENCES users(id)
);
"#;

pub fn now() -> i64 {
    ft_core::family::now()
}

pub fn open(path: &Path) -> R<Connection> {
    let c = Connection::open(path)?;
    c.pragma_update(None, "journal_mode", "WAL")?;
    c.pragma_update(None, "foreign_keys", "ON")?;
    c.execute_batch(SCHEMA)?;
    Ok(c)
}

pub fn random_token() -> String {
    let mut b = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut b);
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn token_hash(token: &str) -> String {
    Sha256::digest(token.as_bytes()).iter().map(|x| format!("{x:02x}")).collect()
}

pub fn hash_password(pw: &str) -> R<String> {
    let mut salt = [0u8; 16];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    let h = Argon2::default().hash_password_with_salt(pw.as_bytes(), &salt).map_err(|e| AppError(e.to_string()))?;
    Ok(h.to_string())
}

pub fn verify_password(pw: &str, hash: &str) -> bool {
    PasswordHash::new(hash).map(|h| Argon2::default().verify_password(pw.as_bytes(), &h).is_ok()).unwrap_or(false)
}

pub fn check_password_rules(pw: &str) -> R<()> {
    if pw.chars().count() < 8 {
        return fail("Passwords need at least 8 characters.");
    }
    Ok(())
}

fn check_username(u: &str) -> R<String> {
    let u = u.trim();
    if u.len() < 2 || u.len() > 40 || !u.chars().all(|c| c.is_alphanumeric() || "._-@".contains(c)) {
        return fail("Usernames are 2 to 40 letters, digits or . _ - @");
    }
    Ok(u.to_string())
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct User {
    pub id: i64,
    pub username: String,
    pub display_name: String,
    pub is_admin: bool,
    pub disabled: bool,
}

fn user_row(r: &rusqlite::Row) -> rusqlite::Result<User> {
    Ok(User { id: r.get(0)?, username: r.get(1)?, display_name: r.get(2)?, is_admin: r.get(3)?, disabled: r.get(4)? })
}

const USER_COLS: &str = "id, username, display_name, is_admin, disabled";

pub fn user_count(c: &Connection) -> R<i64> {
    Ok(c.query_row("SELECT count(*) FROM users", [], |r| r.get(0))?)
}

pub fn create_user(c: &Connection, username: &str, display: &str, pw: &str, admin: bool) -> R<User> {
    let username = check_username(username)?;
    check_password_rules(pw)?;
    let display = if display.trim().is_empty() { username.clone() } else { display.trim().to_string() };
    let taken: i64 = c.query_row("SELECT count(*) FROM users WHERE username = ?", [&username], |r| r.get(0))?;
    if taken > 0 {
        return fail("That username is taken.");
    }
    c.execute(
        "INSERT INTO users(username, display_name, password_hash, is_admin) VALUES (?1, ?2, ?3, ?4)",
        (&username, &display, hash_password(pw)?, admin),
    )?;
    get_user(c, c.last_insert_rowid())
}

pub fn get_user(c: &Connection, id: i64) -> R<User> {
    Ok(c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE id = ?"), [id], user_row)?)
}

pub fn list_users(c: &Connection) -> R<Vec<User>> {
    let mut st = c.prepare(&format!("SELECT {USER_COLS} FROM users ORDER BY username COLLATE NOCASE"))?;
    let v = st.query_map([], user_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(v)
}

pub fn find_by_username(c: &Connection, username: &str) -> R<Option<User>> {
    Ok(c.query_row(&format!("SELECT {USER_COLS} FROM users WHERE username = ?"), [username.trim()], user_row).optional()?)
}

/// Check a username/password; returns the user if correct and not disabled.
pub fn login(c: &Connection, username: &str, pw: &str) -> R<Option<User>> {
    let row: Option<(i64, String)> = c
        .query_row("SELECT id, password_hash FROM users WHERE username = ? AND disabled = 0", [username.trim()], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    match row {
        Some((id, hash)) if verify_password(pw, &hash) => Ok(Some(get_user(c, id)?)),
        Some(_) => Ok(None),
        None => {
            // spend about the same time as a real check, so usernames can't be found by timing
            static DUMMY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
            let _ = verify_password(pw, DUMMY.get_or_init(|| hash_password("dummy password").unwrap_or_default()));
            Ok(None)
        }
    }
}

pub fn set_password(c: &Connection, user: i64, pw: &str) -> R<()> {
    check_password_rules(pw)?;
    c.execute("UPDATE users SET password_hash = ?2 WHERE id = ?1", (user, hash_password(pw)?))?;
    // signing in again is needed everywhere else
    c.execute("DELETE FROM sessions WHERE user_id = ?", [user])?;
    Ok(())
}

pub fn update_user(c: &Connection, user: i64, display: Option<String>, admin: Option<bool>, disabled: Option<bool>) -> R<User> {
    if let Some(d) = display.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()) {
        c.execute("UPDATE users SET display_name = ?2 WHERE id = ?1", (user, d))?;
    }
    if let Some(a) = admin {
        if !a {
            let admins: i64 = c.query_row("SELECT count(*) FROM users WHERE is_admin = 1 AND disabled = 0 AND id <> ?", [user], |r| r.get(0))?;
            if admins == 0 {
                return fail("There must be at least one administrator.");
            }
        }
        c.execute("UPDATE users SET is_admin = ?2 WHERE id = ?1", (user, a))?;
    }
    if let Some(d) = disabled {
        if d {
            let admins: i64 = c.query_row("SELECT count(*) FROM users WHERE is_admin = 1 AND disabled = 0 AND id <> ?", [user], |r| r.get(0))?;
            let is_admin: bool = c.query_row("SELECT is_admin FROM users WHERE id = ?", [user], |r| r.get(0))?;
            if is_admin && admins == 0 {
                return fail("There must be at least one active administrator.");
            }
            c.execute("DELETE FROM sessions WHERE user_id = ?", [user])?;
        }
        c.execute("UPDATE users SET disabled = ?2 WHERE id = ?1", (user, d))?;
    }
    get_user(c, user)
}

// ---------- sessions ----------

pub fn new_session(c: &Connection, user: i64) -> R<String> {
    let token = random_token();
    c.execute("DELETE FROM sessions WHERE expires < ?", [now()])?;
    c.execute("INSERT INTO sessions(token_hash, user_id, expires) VALUES (?1, ?2, ?3)", (token_hash(&token), user, now() + SESSION_DAYS * 86_400))?;
    Ok(token)
}

pub fn session_user(c: &Connection, token: &str) -> R<Option<User>> {
    let h = token_hash(token);
    let uid: Option<i64> = c
        .query_row("SELECT s.user_id FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1 AND s.expires > ?2 AND u.disabled = 0", (&h, now()), |r| r.get(0))
        .optional()?;
    match uid {
        Some(id) => {
            // sliding expiry
            c.execute("UPDATE sessions SET expires = ?2 WHERE token_hash = ?1", (&h, now() + SESSION_DAYS * 86_400))?;
            Ok(Some(get_user(c, id)?))
        }
        None => Ok(None),
    }
}

pub fn end_session(c: &Connection, token: &str) -> R<()> {
    c.execute("DELETE FROM sessions WHERE token_hash = ?", [token_hash(token)])?;
    Ok(())
}

// ---------- families ----------

#[derive(Serialize, Debug, Clone, Copy, PartialEq, PartialOrd)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Viewer,
    Editor,
    Owner,
}

impl Role {
    pub fn parse(s: &str) -> R<Role> {
        match s {
            "viewer" => Ok(Role::Viewer),
            "editor" => Ok(Role::Editor),
            "owner" => Ok(Role::Owner),
            _ => fail("Role must be viewer, editor or owner."),
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Role::Viewer => "viewer",
            Role::Editor => "editor",
            Role::Owner => "owner",
        }
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TreeEntry {
    pub id: i64,
    pub name: String,
    pub role: Role,
    pub members: i64,
}

pub fn create_tree(c: &Connection, name: &str, owner: i64) -> R<i64> {
    let name = name.trim();
    if name.is_empty() {
        return fail("Please give the family a name.");
    }
    c.execute("INSERT INTO trees(name, created_by) VALUES (?1, ?2)", (name, owner))?;
    let id = c.last_insert_rowid();
    c.execute("INSERT INTO members(tree_id, user_id, role) VALUES (?1, ?2, 'owner')", (id, owner))?;
    Ok(id)
}

pub fn role_of(c: &Connection, tree: i64, user: i64) -> R<Option<Role>> {
    let r: Option<String> = c.query_row("SELECT role FROM members WHERE tree_id = ?1 AND user_id = ?2", (tree, user), |r| r.get(0)).optional()?;
    r.map(|s| Role::parse(&s)).transpose()
}

pub fn trees_of(c: &Connection, user: i64) -> R<Vec<TreeEntry>> {
    let mut st = c.prepare(
        "SELECT t.id, t.name, m.role, (SELECT count(*) FROM members x WHERE x.tree_id = t.id)
         FROM trees t JOIN members m ON m.tree_id = t.id WHERE m.user_id = ? ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = st
        .query_map([user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter().map(|(id, name, role, members)| Ok(TreeEntry { id, name, role: Role::parse(&role)?, members })).collect()
}

pub fn rename_tree(c: &Connection, tree: i64, name: &str) -> R<()> {
    if name.trim().is_empty() {
        return fail("Please give the family a name.");
    }
    c.execute("UPDATE trees SET name = ?2 WHERE id = ?1", (tree, name.trim()))?;
    Ok(())
}

pub fn delete_tree(c: &Connection, tree: i64) -> R<()> {
    c.execute("DELETE FROM trees WHERE id = ?", [tree])?;
    Ok(())
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub user_id: i64,
    pub username: String,
    pub display_name: String,
    pub role: Role,
}

pub fn members(c: &Connection, tree: i64) -> R<Vec<Member>> {
    let mut st = c.prepare(
        "SELECT u.id, u.username, u.display_name, m.role FROM members m JOIN users u ON u.id = m.user_id
         WHERE m.tree_id = ? ORDER BY u.display_name COLLATE NOCASE",
    )?;
    let rows = st
        .query_map([tree], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter().map(|(user_id, username, display_name, role)| Ok(Member { user_id, username, display_name, role: Role::parse(&role)? })).collect()
}

/// Add or change a member (role None removes them). The last owner can't be removed or demoted.
pub fn set_member(c: &Connection, tree: i64, user: i64, role: Option<Role>) -> R<()> {
    let current = role_of(c, tree, user)?;
    if current == Some(Role::Owner) && role != Some(Role::Owner) {
        let owners: i64 = c.query_row("SELECT count(*) FROM members WHERE tree_id = ? AND role = 'owner'", [tree], |r| r.get(0))?;
        if owners <= 1 {
            return fail("A family needs at least one owner. Make someone else an owner first.");
        }
    }
    match role {
        Some(r) => {
            c.execute(
                "INSERT INTO members(tree_id, user_id, role) VALUES (?1, ?2, ?3) ON CONFLICT(tree_id, user_id) DO UPDATE SET role = excluded.role",
                (tree, user, r.as_str()),
            )?;
        }
        None => {
            c.execute("DELETE FROM members WHERE tree_id = ?1 AND user_id = ?2", (tree, user))?;
        }
    }
    Ok(())
}

// ---------- invites ----------

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InviteInfo {
    pub tree_id: Option<i64>,
    pub tree_name: Option<String>,
    pub role: Role,
}

/// A one-time link that lets someone create an account (and join `tree` with `role`).
pub fn create_invite(c: &Connection, tree: Option<i64>, role: Role, by: i64, note: Option<String>) -> R<String> {
    let token = random_token();
    c.execute(
        "INSERT INTO invites(token_hash, tree_id, role, note, created_by, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        (token_hash(&token), tree, role.as_str(), note, by, now() + INVITE_DAYS * 86_400),
    )?;
    Ok(token)
}

pub fn invite_info(c: &Connection, token: &str) -> R<Option<InviteInfo>> {
    let row: Option<(Option<i64>, String)> = c
        .query_row(
            "SELECT tree_id, role FROM invites WHERE token_hash = ?1 AND used_by IS NULL AND expires > ?2",
            (token_hash(token), now()),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((tree_id, role)) = row else { return Ok(None) };
    let tree_name = match tree_id {
        Some(t) => c.query_row("SELECT name FROM trees WHERE id = ?", [t], |r| r.get(0)).optional()?,
        None => None,
    };
    Ok(Some(InviteInfo { tree_id, tree_name, role: Role::parse(&role)? }))
}

/// Use an invite: for a new account (registration) or an existing signed-in user joining a family.
pub fn accept_invite(c: &Connection, token: &str, user: i64) -> R<Option<i64>> {
    let Some(info) = invite_info(c, token)? else {
        return fail("This invitation link has expired or was already used.");
    };
    c.execute("UPDATE invites SET used_by = ?2 WHERE token_hash = ?1", (token_hash(token), user))?;
    if let Some(t) = info.tree_id {
        let current = role_of(c, t, user)?;
        if current.map(|r| r < info.role).unwrap_or(true) {
            set_member(c, t, user, Some(info.role))?;
        }
    }
    Ok(info.tree_id)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PendingInvite {
    pub id: String,
    pub role: Role,
    pub note: Option<String>,
    pub expires: i64,
}

pub fn pending_invites(c: &Connection, tree: i64) -> R<Vec<PendingInvite>> {
    let mut st = c.prepare("SELECT token_hash, role, note, expires FROM invites WHERE tree_id = ?1 AND used_by IS NULL AND expires > ?2 ORDER BY created DESC")?;
    let rows = st
        .query_map((tree, now()), |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, i64>(3)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter().map(|(h, role, note, expires)| Ok(PendingInvite { id: h[..16].to_string(), role: Role::parse(&role)?, note, expires })).collect()
}

pub fn revoke_invite(c: &Connection, tree: i64, id_prefix: &str) -> R<()> {
    if id_prefix.len() < 16 || !id_prefix.chars().all(|c| c.is_ascii_hexdigit()) {
        return fail("Unknown invitation.");
    }
    c.execute("DELETE FROM invites WHERE tree_id = ?1 AND substr(token_hash, 1, 16) = ?2 AND used_by IS NULL", (tree, id_prefix))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn users_sessions_families_invites() {
        let d = tempfile::tempdir().unwrap();
        let c = open(&d.path().join("s.db")).unwrap();
        let admin = create_user(&c, "ann", "Ann", "correct horse", true).unwrap();
        assert!(create_user(&c, "ANN", "x", "correct horse", false).is_err(), "usernames are case-insensitive");
        assert!(create_user(&c, "bob", "", "short", false).is_err());
        assert!(login(&c, "ann", "wrong password").unwrap().is_none());
        assert_eq!(login(&c, "Ann", "correct horse").unwrap().unwrap().id, admin.id);
        let tok = new_session(&c, admin.id).unwrap();
        assert_eq!(session_user(&c, &tok).unwrap().unwrap().username, "ann");
        let t = create_tree(&c, "Mukasa family", admin.id).unwrap();
        assert_eq!(role_of(&c, t, admin.id).unwrap(), Some(Role::Owner));
        let inv = create_invite(&c, Some(t), Role::Editor, admin.id, None).unwrap();
        assert_eq!(invite_info(&c, &inv).unwrap().unwrap().tree_name.as_deref(), Some("Mukasa family"));
        let bob = create_user(&c, "bob", "Bob", "another password", false).unwrap();
        accept_invite(&c, &inv, bob.id).unwrap();
        assert_eq!(role_of(&c, t, bob.id).unwrap(), Some(Role::Editor));
        assert!(accept_invite(&c, &inv, bob.id).is_err(), "single use");
        assert!(set_member(&c, t, admin.id, Some(Role::Viewer)).is_err(), "last owner stays");
        set_member(&c, t, bob.id, Some(Role::Owner)).unwrap();
        set_member(&c, t, admin.id, None).unwrap();
        assert_eq!(trees_of(&c, admin.id).unwrap().len(), 0);
        // password change signs out everywhere
        set_password(&c, admin.id, "a new password").unwrap();
        assert!(session_user(&c, &tok).unwrap().is_none());
        assert!(update_user(&c, admin.id, None, Some(false), None).is_err(), "last admin");
        update_user(&c, bob.id, None, None, Some(true)).unwrap();
        assert!(login(&c, "bob", "another password").unwrap().is_none(), "disabled");
    }
}
