//! Every change to the tree goes through `Tx`, which records each row it inserts, updates or
//! deletes. One `Tx` becomes one entry in the `change` table, so undo reverses exactly what the
//! action did (whatever the action was) and redo replays it. The journal lives in the database,
//! so undo survives a restart.

use crate::error::{fail, R};
use rusqlite::{types::Value, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as J};

pub type Row = Map<String, J>;

/// Tables that the journal (and the UI's generic edits) may touch.
pub const TABLES: &[&str] = &[
    "person", "person_name", "event", "contact", "custom_field", "custom_value", "partnership",
    "parent_child", "media", "media_link", "source", "citation", "gedcom_extra",
];

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(tag = "op", rename_all = "lowercase")]
pub enum RowOp {
    Insert { t: String, id: i64, row: Row },
    Update { t: String, id: i64, before: Row, after: Row },
    Delete { t: String, id: i64, row: Row },
}

fn check_table(t: &str) -> R<()> {
    if TABLES.contains(&t) {
        Ok(())
    } else {
        fail(format!("unknown table {t}"))
    }
}

pub fn columns(c: &Connection, t: &str) -> R<Vec<String>> {
    check_table(t)?;
    let mut st = c.prepare_cached(&format!("SELECT name FROM pragma_table_info('{t}')"))?;
    let cols = st.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(cols)
}

pub fn to_sql(j: &J) -> Value {
    match j {
        J::Null => Value::Null,
        J::Bool(b) => Value::Integer(*b as i64),
        J::Number(n) => n.as_i64().map(Value::Integer).unwrap_or_else(|| Value::Real(n.as_f64().unwrap_or(0.0))),
        J::String(s) => Value::Text(s.clone()),
        other => Value::Text(other.to_string()),
    }
}

pub fn from_sql(v: Value) -> J {
    match v {
        Value::Null | Value::Blob(_) => J::Null,
        Value::Integer(i) => J::from(i),
        Value::Real(f) => J::from(f),
        Value::Text(s) => J::String(s),
    }
}

/// Run a query and return every row as a JSON object keyed by column name.
pub fn query_rows<P: rusqlite::Params>(c: &Connection, sql: &str, params: P) -> R<Vec<Row>> {
    let mut st = c.prepare_cached(sql)?;
    let names: Vec<String> = st.column_names().map(|s| s.to_string()).collect();
    let rows = st
        .query_map(params, |r| {
            let mut m = Map::new();
            for (i, n) in names.iter().enumerate() {
                m.insert(n.clone(), from_sql(r.get::<_, Value>(i)?));
            }
            Ok(m)
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn read_row(c: &Connection, t: &str, id: i64) -> R<Option<Row>> {
    check_table(t)?;
    Ok(query_rows(c, &format!("SELECT * FROM {t} WHERE id = ?"), [id])?.into_iter().next())
}

fn check_columns(c: &Connection, t: &str, row: &Row) -> R<()> {
    let cols = columns(c, t)?;
    for k in row.keys() {
        if !cols.iter().any(|c| c == k) {
            return fail(format!("{t} has no field {k}"));
        }
    }
    Ok(())
}

fn raw_insert(c: &Connection, t: &str, row: &Row) -> R<i64> {
    check_columns(c, t, row)?;
    if row.is_empty() {
        c.execute(&format!("INSERT INTO {t} DEFAULT VALUES"), [])?;
    } else {
        let keys: Vec<&str> = row.keys().map(|k| k.as_str()).collect();
        let marks = vec!["?"; keys.len()].join(",");
        let vals: Vec<Value> = row.values().map(to_sql).collect();
        c.execute(&format!("INSERT INTO {t} ({}) VALUES ({marks})", keys.join(",")), rusqlite::params_from_iter(vals))?;
    }
    Ok(c.last_insert_rowid())
}

fn raw_update(c: &Connection, t: &str, id: i64, row: &Row) -> R<()> {
    check_columns(c, t, row)?;
    if row.is_empty() {
        return Ok(());
    }
    let sets: Vec<String> = row.keys().map(|k| format!("{k} = ?")).collect();
    let mut vals: Vec<Value> = row.values().map(to_sql).collect();
    vals.push(Value::Integer(id));
    c.execute(&format!("UPDATE {t} SET {} WHERE id = ?", sets.join(", ")), rusqlite::params_from_iter(vals))?;
    Ok(())
}

fn raw_delete(c: &Connection, t: &str, id: i64) -> R<()> {
    check_table(t)?;
    c.execute(&format!("DELETE FROM {t} WHERE id = ?"), [id])?;
    Ok(())
}

/// Who made a change (web version). The desktop app has no users: `None`.
#[derive(Clone, Debug)]
pub struct Author {
    pub id: i64,
    pub name: String,
}

pub struct Tx<'c> {
    tx: Transaction<'c>,
    ops: Vec<RowOp>,
    label: String,
    journal: bool,
    author: Option<Author>,
}

impl<'c> Tx<'c> {
    pub fn begin(conn: &'c mut Connection, label: &str) -> R<Self> {
        Self::begin_as(conn, label, None)
    }

    pub fn begin_as(conn: &'c mut Connection, label: &str, author: Option<Author>) -> R<Self> {
        Ok(Tx { tx: conn.transaction()?, ops: vec![], label: label.to_string(), journal: true, author })
    }

    /// For bulk work that should not appear in undo history (sample tree, import into a new tree).
    pub fn begin_unjournaled(conn: &'c mut Connection) -> R<Self> {
        Ok(Tx { tx: conn.transaction()?, ops: vec![], label: String::new(), journal: false, author: None })
    }

    pub fn c(&self) -> &Connection {
        &self.tx
    }

    pub fn set_label(&mut self, label: &str) {
        self.label = label.to_string();
    }

    pub fn insert(&mut self, t: &str, mut row: Row) -> R<i64> {
        row.remove("id");
        let id = raw_insert(&self.tx, t, &row)?;
        if self.journal {
            let full = read_row(&self.tx, t, id)?.expect("row just inserted");
            self.ops.push(RowOp::Insert { t: t.into(), id, row: full });
        }
        Ok(id)
    }

    pub fn update(&mut self, t: &str, id: i64, mut row: Row) -> R<()> {
        row.remove("id");
        let Some(current) = read_row(&self.tx, t, id)? else {
            return fail(format!("{t} {id} no longer exists"));
        };
        let (mut before, mut after) = (Map::new(), Map::new());
        for (k, v) in row {
            let Some(old) = current.get(&k) else {
                return fail(format!("{t} has no field {k}"));
            };
            if to_sql(old) != to_sql(&v) {
                before.insert(k.clone(), old.clone());
                after.insert(k, v);
            }
        }
        if after.is_empty() {
            return Ok(());
        }
        raw_update(&self.tx, t, id, &after)?;
        if self.journal {
            self.ops.push(RowOp::Update { t: t.into(), id, before, after });
        }
        Ok(())
    }

    pub fn delete(&mut self, t: &str, id: i64) -> R<()> {
        let Some(row) = read_row(&self.tx, t, id)? else {
            return Ok(());
        };
        raw_delete(&self.tx, t, id)?;
        if self.journal {
            self.ops.push(RowOp::Delete { t: t.into(), id, row });
        }
        Ok(())
    }

    pub fn commit(self) -> R<()> {
        if self.journal && !self.ops.is_empty() {
            let uid = self.author.as_ref().map(|a| a.id);
            // a new action discards what this author had undone
            self.tx.execute("DELETE FROM change WHERE undone = 1 AND user_id IS ?1", [uid])?;
            self.tx.execute(
                "INSERT INTO change(label, ops, user_id, user_name) VALUES (?1, ?2, ?3, ?4)",
                (&self.label, serde_json::to_string(&self.ops)?, uid, self.author.as_ref().map(|a| a.name.clone())),
            )?;
        }
        self.tx.commit()?;
        Ok(())
    }
}

fn apply(c: &Connection, op: &RowOp, forward: bool) -> R<()> {
    match (op, forward) {
        (RowOp::Insert { t, row, .. }, true) | (RowOp::Delete { t, row, .. }, false) => {
            raw_insert(c, t, row)?;
        }
        (RowOp::Insert { t, id, .. }, false) | (RowOp::Delete { t, id, .. }, true) => raw_delete(c, t, *id)?,
        (RowOp::Update { t, id, after, .. }, true) => raw_update(c, t, *id, after)?,
        (RowOp::Update { t, id, before, .. }, false) => raw_update(c, t, *id, before)?,
    }
    Ok(())
}

fn same(a: Option<&J>, b: &J) -> bool {
    a.map(|a| to_sql(a) == to_sql(b)).unwrap_or(false)
}

/// Is the data still as this op left it (undo) or as it found it (redo)? If someone else has
/// changed the same rows since, undoing would overwrite their work, so we refuse.
fn still_matches(c: &Connection, op: &RowOp, forward: bool) -> R<bool> {
    Ok(match (op, forward) {
        (RowOp::Insert { t, id, row }, false) | (RowOp::Delete { t, id, row }, true) => match read_row(c, t, *id)? {
            Some(cur) => row.iter().all(|(k, v)| same(cur.get(k), v)),
            None => false,
        },
        (RowOp::Insert { t, id, .. }, true) | (RowOp::Delete { t, id, .. }, false) => read_row(c, t, *id)?.is_none(),
        (RowOp::Update { t, id, after, before }, fwd) => {
            let expect = if fwd { before } else { after };
            match read_row(c, t, *id)? {
                Some(cur) => expect.iter().all(|(k, v)| same(cur.get(k), v)),
                None => false,
            }
        }
    })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub undo: Option<String>,
    pub redo: Option<String>,
}

/// What `user` can undo and redo (`None` = the desktop app, no users).
pub fn history(c: &Connection, user: Option<i64>) -> R<History> {
    let undo = c
        .query_row("SELECT label FROM change WHERE undone = 0 AND user_id IS ?1 ORDER BY id DESC LIMIT 1", [user], |r| r.get(0))
        .optional()?;
    let redo = c
        .query_row("SELECT label FROM change WHERE undone = 1 AND user_id IS ?1 ORDER BY id ASC LIMIT 1", [user], |r| r.get(0))
        .optional()?;
    Ok(History { undo, redo })
}

/// Changes whenever the tree's data changes (other people's edits included).
pub fn version(c: &Connection) -> R<String> {
    Ok(c.query_row("SELECT coalesce(max(id), 0) || ':' || coalesce(sum(undone), 0) FROM change", [], |r| r.get(0))?)
}

fn step(conn: &mut Connection, user: Option<i64>, forward: bool) -> R<Option<String>> {
    let tx = conn.transaction()?;
    let sql = if forward {
        "SELECT id, label, ops FROM change WHERE undone = 1 AND user_id IS ?1 ORDER BY id ASC LIMIT 1"
    } else {
        "SELECT id, label, ops FROM change WHERE undone = 0 AND user_id IS ?1 ORDER BY id DESC LIMIT 1"
    };
    let Some((id, label, ops)) = tx
        .query_row(sql, [user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .optional()?
    else {
        return Ok(None);
    };
    let ops: Vec<RowOp> = serde_json::from_str(&ops)?;
    let ordered: Vec<&RowOp> = if forward { ops.iter().collect() } else { ops.iter().rev().collect() };
    for op in ordered {
        if !still_matches(&tx, op, forward)? {
            return fail(format!(
                "Can't {} \"{label}\": someone has changed the same details since.",
                if forward { "redo" } else { "undo" }
            ));
        }
        apply(&tx, op, forward)?;
    }
    tx.execute("UPDATE change SET undone = ?2 WHERE id = ?1", (id, if forward { 0 } else { 1 }))?;
    tx.commit()?;
    Ok(Some(label))
}

/// Undo `user`'s latest change. Returns its label, or None when there is nothing to undo.
pub fn undo(conn: &mut Connection, user: Option<i64>) -> R<Option<String>> {
    step(conn, user, false)
}

pub fn redo(conn: &mut Connection, user: Option<i64>) -> R<Option<String>> {
    step(conn, user, true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(v: J) -> Row {
        v.as_object().unwrap().clone()
    }

    fn count(c: &Connection, t: &str) -> i64 {
        c.query_row(&format!("SELECT count(*) FROM {t}"), [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn insert_update_delete_undo_redo() {
        let mut c = crate::db::open_memory();
        let mut tx = Tx::begin(&mut c, "Add Ann").unwrap();
        let id = tx.insert("person", row(json!({"given": "Ann"}))).unwrap();
        tx.commit().unwrap();

        let mut tx = Tx::begin(&mut c, "Rename").unwrap();
        tx.update("person", id, row(json!({"given": "Anne", "surname": "Smith"}))).unwrap();
        tx.commit().unwrap();
        assert_eq!(history(&c, None).unwrap(), History { undo: Some("Rename".into()), redo: None });

        assert_eq!(undo(&mut c, None).unwrap().as_deref(), Some("Rename"));
        let r = read_row(&c, "person", id).unwrap().unwrap();
        assert_eq!(r["given"], "Ann");
        assert_eq!(r["surname"], J::Null);
        assert_eq!(undo(&mut c, None).unwrap().as_deref(), Some("Add Ann"));
        assert_eq!(count(&c, "person"), 0);
        assert_eq!(undo(&mut c, None).unwrap(), None);

        assert_eq!(redo(&mut c, None).unwrap().as_deref(), Some("Add Ann"));
        assert_eq!(redo(&mut c, None).unwrap().as_deref(), Some("Rename"));
        assert_eq!(read_row(&c, "person", id).unwrap().unwrap()["given"], "Anne");

        let mut tx = Tx::begin(&mut c, "Delete").unwrap();
        tx.delete("person", id).unwrap();
        tx.commit().unwrap();
        assert_eq!(count(&c, "person"), 0);
        undo(&mut c, None).unwrap();
        let r = read_row(&c, "person", id).unwrap().unwrap();
        assert_eq!(r["surname"], "Smith");
        // full text index follows undo, because it is maintained by triggers
        let hits: i64 = c.query_row("SELECT count(*) FROM person_fts WHERE person_fts MATCH 'mith'", [], |r| r.get(0)).unwrap();
        assert_eq!(hits, 1);
    }

    #[test]
    fn new_action_discards_redo() {
        let mut c = crate::db::open_memory();
        for name in ["A", "B"] {
            let mut tx = Tx::begin(&mut c, name).unwrap();
            tx.insert("person", row(json!({"given": name}))).unwrap();
            tx.commit().unwrap();
        }
        undo(&mut c, None).unwrap();
        let mut tx = Tx::begin(&mut c, "C").unwrap();
        tx.insert("person", row(json!({"given": "C"}))).unwrap();
        tx.commit().unwrap();
        assert_eq!(history(&c, None).unwrap(), History { undo: Some("C".into()), redo: None });
    }

    #[test]
    fn unchanged_update_records_nothing_and_unknown_fields_fail() {
        let mut c = crate::db::open_memory();
        let mut tx = Tx::begin(&mut c, "Add").unwrap();
        let id = tx.insert("person", row(json!({"given": "Ann"}))).unwrap();
        tx.commit().unwrap();
        let mut tx = Tx::begin(&mut c, "Same").unwrap();
        tx.update("person", id, row(json!({"given": "Ann"}))).unwrap();
        assert!(tx.update("person", id, row(json!({"hacker; DROP": 1}))).is_err());
        tx.commit().unwrap();
        assert_eq!(history(&c, None).unwrap().undo.as_deref(), Some("Add"));
        assert!(Tx::begin(&mut c, "x").unwrap().insert("sqlite_master", Map::new()).is_err());
    }
}

#[cfg(test)]
mod multi_user_tests {
    use super::*;
    use serde_json::json;

    fn as_user(c: &mut Connection, id: i64, label: &str, f: impl FnOnce(&mut Tx)) {
        let mut tx = Tx::begin_as(c, label, Some(Author { id, name: format!("user{id}") })).unwrap();
        f(&mut tx);
        tx.commit().unwrap();
    }

    fn obj(v: serde_json::Value) -> Row {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn each_user_undoes_their_own_changes_and_conflicts_are_refused() {
        let mut c = crate::db::open_memory();
        let mut ann = 0;
        as_user(&mut c, 1, "Add Ann", |tx| ann = tx.insert("person", obj(json!({"given": "Ann"}))).unwrap());
        let v1 = version(&c).unwrap();
        as_user(&mut c, 2, "Add Bob", |tx| {
            tx.insert("person", obj(json!({"given": "Bob"}))).unwrap();
        });
        assert_ne!(v1, version(&c).unwrap());
        assert_eq!(history(&c, Some(1)).unwrap().undo.as_deref(), Some("Add Ann"));
        assert_eq!(history(&c, Some(2)).unwrap().undo.as_deref(), Some("Add Bob"));
        // user 2 renames Ann; user 1 can no longer undo adding her
        as_user(&mut c, 2, "Rename Ann", |tx| tx.update("person", ann, obj(json!({"given": "Anne"}))).unwrap());
        let err = undo(&mut c, Some(1)).unwrap_err();
        assert!(err.0.contains("someone has changed"), "{}", err.0);
        assert!(read_row(&c, "person", ann).unwrap().is_some(), "the refused undo changed nothing");
        // user 2 undoes the rename, then user 1 can undo
        assert_eq!(undo(&mut c, Some(2)).unwrap().as_deref(), Some("Rename Ann"));
        assert_eq!(undo(&mut c, Some(1)).unwrap().as_deref(), Some("Add Ann"));
        assert!(read_row(&c, "person", ann).unwrap().is_none());
        // user 1's new change leaves user 2's redo alone
        as_user(&mut c, 1, "Add Cy", |tx| {
            tx.insert("person", obj(json!({"given": "Cy"}))).unwrap();
        });
        assert_eq!(history(&c, Some(2)).unwrap().redo.as_deref(), Some("Rename Ann"));
        assert_eq!(history(&c, Some(1)).unwrap().redo, None);
    }
}
