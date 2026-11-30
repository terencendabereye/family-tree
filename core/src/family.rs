//! Family operations (people, partnerships, parent links) with the integrity rules, and the
//! read queries the UI uses. Every write takes a `Tx`, so it is journaled for undo.

use crate::dates;
use crate::error::{fail, R};
use crate::journal::{query_rows, read_row, Row, Tx};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as J};

pub fn now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn current_year() -> i32 {
    // civil-from-days (Howard Hinnant), good for any date after 1970
    let days = now().div_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + if m <= 2 { 1 } else { 0 }) as i32
}

/// Date columns: (table, text column, sort column).
const DATE_COLS: &[(&str, &str, Option<&str>)] = &[
    ("person", "birth_date", Some("birth_sort")),
    ("person", "death_date", Some("death_sort")),
    ("person", "baptism_date", None),
    ("person", "burial_date", None),
    ("event", "date", Some("date_sort")),
    ("partnership", "start_date", Some("start_sort")),
    ("partnership", "end_date", None),
    ("parent_child", "start_date", None),
    ("parent_child", "end_date", None),
    ("media", "date_taken", None),
    ("source", "date", None),
];

/// Trim text, turn empty text into NULL, normalise dates and fill their sort keys.
pub fn normalize(table: &str, row: &mut Row) {
    for v in row.values_mut() {
        if let J::String(s) = v {
            let t = s.trim();
            *v = if t.is_empty() { J::Null } else { J::String(t.to_string()) };
        }
    }
    for (t, col, sort) in DATE_COLS {
        if *t != table {
            continue;
        }
        let Some(v) = row.get(*col).cloned() else { continue };
        let parsed = v.as_str().and_then(dates::parse);
        row.insert(col.to_string(), parsed.as_ref().map(|d| J::String(d.display())).unwrap_or(J::Null));
        if let Some(sort) = sort {
            row.insert(sort.to_string(), parsed.and_then(|d| d.sort_key()).map(J::from).unwrap_or(J::Null));
        }
    }
}

fn person_exists(c: &Connection, id: i64) -> R<()> {
    let n: i64 = c.query_row("SELECT count(*) FROM person WHERE id = ?", [id], |r| r.get(0))?;
    if n == 0 {
        return fail(format!("Person {id} no longer exists."));
    }
    Ok(())
}

pub fn display_name(c: &Connection, id: i64) -> R<String> {
    let (g, s, n): (Option<String>, Option<String>, Option<String>) =
        c.query_row("SELECT given, surname, nickname FROM person WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let name = [g.or(n), s].into_iter().flatten().collect::<Vec<_>>().join(" ");
    Ok(if name.is_empty() { "Unnamed person".into() } else { name })
}

// ---------- people ----------

pub fn add_person(tx: &mut Tx, mut row: Row) -> R<i64> {
    row.remove("created");
    row.remove("updated");
    normalize("person", &mut row);
    tx.insert("person", row)
}

pub fn update_person(tx: &mut Tx, id: i64, mut row: Row) -> R<()> {
    for k in ["created", "updated", "birth_sort", "death_sort"] {
        row.remove(k);
    }
    normalize("person", &mut row);
    let before = read_row(tx.c(), "person", id)?.ok_or_else(|| crate::error::AppError("Person no longer exists.".into()))?;
    if row.iter().all(|(k, v)| before.get(k).map(|o| crate::journal::to_sql(o) == crate::journal::to_sql(v)).unwrap_or(false)) {
        return Ok(());
    }
    row.insert("updated".into(), J::from(now()));
    tx.update("person", id, row)
}

fn ids(c: &Connection, sql: &str, id: i64) -> R<Vec<i64>> {
    let mut st = c.prepare_cached(sql)?;
    let v = st.query_map([id], |r| r.get(0))?.collect::<Result<Vec<i64>, _>>()?;
    Ok(v)
}

/// Delete a person and everything that only belongs to them. Partnerships keep the other
/// partner (with an unknown partner in place of this person).
pub fn delete_person(tx: &mut Tx, id: i64) -> R<()> {
    person_exists(tx.c(), id)?;
    let events = ids(tx.c(), "SELECT id FROM event WHERE person_id = ?", id)?;
    for e in &events {
        for ml in ids(tx.c(), "SELECT id FROM media_link WHERE event_id = ?", *e)? {
            tx.delete("media_link", ml)?;
        }
        for ci in ids(tx.c(), "SELECT id FROM citation WHERE target_table = 'event' AND target_id = ?", *e)? {
            tx.delete("citation", ci)?;
        }
    }
    for (t, sql) in [
        ("media_link", "SELECT id FROM media_link WHERE person_id = ?"),
        ("citation", "SELECT id FROM citation WHERE target_table = 'person' AND target_id = ?"),
        ("gedcom_extra", "SELECT id FROM gedcom_extra WHERE target_table = 'person' AND target_id = ?"),
        ("person_name", "SELECT id FROM person_name WHERE person_id = ?"),
        ("event", "SELECT id FROM event WHERE person_id = ?"),
        ("contact", "SELECT id FROM contact WHERE person_id = ?"),
        ("custom_value", "SELECT id FROM custom_value WHERE person_id = ?"),
        ("parent_child", "SELECT id FROM parent_child WHERE parent_id = ?1 OR child_id = ?1"),
    ] {
        for x in ids(tx.c(), sql, id)? {
            tx.delete(t, x)?;
        }
    }
    for p in ids(tx.c(), "SELECT id FROM partnership WHERE a = ?1 OR b = ?1", id)? {
        let row = read_row(tx.c(), "partnership", p)?.unwrap();
        let (a, b) = (row["a"].as_i64(), row["b"].as_i64());
        let other = if a == Some(id) { b } else { a };
        if other.is_none() {
            delete_partnership(tx, p)?;
        } else {
            let side = if a == Some(id) { "a" } else { "b" };
            tx.update("partnership", p, json!({ side: null }).as_object().unwrap().clone())?;
        }
    }
    tx.delete("person", id)
}

// ---------- partnerships ----------

fn partnership_count(c: &Connection, id: i64) -> R<i64> {
    Ok(c.query_row("SELECT count(*) FROM partnership WHERE a = ?1 OR b = ?1", [id], |r| r.get(0))?)
}

pub fn add_partnership(tx: &mut Tx, a: Option<i64>, b: Option<i64>, mut row: Row) -> R<i64> {
    if a.is_none() && b.is_none() {
        return fail("A partnership needs at least one known partner.");
    }
    if a.is_some() && a == b {
        return fail("A person can't be their own partner.");
    }
    for p in [a, b].into_iter().flatten() {
        person_exists(tx.c(), p)?;
    }
    if let Some(p) = a {
        row.insert("ord_a".into(), J::from(partnership_count(tx.c(), p)? + 1));
    }
    if let Some(p) = b {
        row.insert("ord_b".into(), J::from(partnership_count(tx.c(), p)? + 1));
    }
    row.insert("a".into(), a.map(J::from).unwrap_or(J::Null));
    row.insert("b".into(), b.map(J::from).unwrap_or(J::Null));
    normalize("partnership", &mut row);
    tx.insert("partnership", row)
}

pub fn update_partnership(tx: &mut Tx, id: i64, mut row: Row) -> R<()> {
    row.remove("start_sort");
    let cur = read_row(tx.c(), "partnership", id)?.ok_or_else(|| crate::error::AppError("Partnership no longer exists.".into()))?;
    let a = row.get("a").unwrap_or(&cur["a"]).as_i64();
    let b = row.get("b").unwrap_or(&cur["b"]).as_i64();
    if a.is_none() && b.is_none() {
        return fail("A partnership needs at least one known partner.");
    }
    if a.is_some() && a == b {
        return fail("A person can't be their own partner.");
    }
    // a partner who is replaced must not keep children through this partnership
    for side in ["a", "b"] {
        if let (Some(old), true) = (cur[side].as_i64(), row.contains_key(side)) {
            if row[side].as_i64() != Some(old) {
                for l in ids(tx.c(), "SELECT id FROM parent_child WHERE partnership_id = ?1", id)? {
                    let link = read_row(tx.c(), "parent_child", l)?.unwrap();
                    if link["parent_id"].as_i64() == Some(old) {
                        tx.update("parent_child", l, json!({"partnership_id": null}).as_object().unwrap().clone())?;
                    }
                }
            }
        }
    }
    normalize("partnership", &mut row);
    tx.update("partnership", id, row)
}

pub fn delete_partnership(tx: &mut Tx, id: i64) -> R<()> {
    for l in ids(tx.c(), "SELECT id FROM parent_child WHERE partnership_id = ?", id)? {
        tx.update("parent_child", l, json!({"partnership_id": null}).as_object().unwrap().clone())?;
    }
    for ml in ids(tx.c(), "SELECT id FROM media_link WHERE partnership_id = ?", id)? {
        tx.delete("media_link", ml)?;
    }
    for ci in ids(tx.c(), "SELECT id FROM citation WHERE target_table = 'partnership' AND target_id = ?", id)? {
        tx.delete("citation", ci)?;
    }
    tx.delete("partnership", id)
}

// ---------- parent links ----------

pub const LINK_KINDS: &[&str] = &["biological", "adoptive", "step", "foster", "guardian"];

fn check_link(c: &Connection, parent: i64, child: i64, kind: &str, partnership: Option<i64>, ignore_link: Option<i64>) -> R<()> {
    if !LINK_KINDS.contains(&kind) {
        return fail(format!("Unknown relationship kind {kind}."));
    }
    if parent == child {
        return fail("A person can't be their own parent.");
    }
    person_exists(c, parent)?;
    person_exists(c, child)?;
    let ignore = ignore_link.unwrap_or(-1);
    let dup: i64 = c.query_row(
        "SELECT count(*) FROM parent_child WHERE parent_id = ?1 AND child_id = ?2 AND id <> ?3",
        (parent, child, ignore),
        |r| r.get(0),
    )?;
    if dup > 0 {
        return fail(format!("{} is already a parent of {}.", display_name(c, parent)?, display_name(c, child)?));
    }
    // the parent must not be the child or one of the child's descendants
    let cycle: i64 = c.query_row(
        "WITH RECURSIVE d(id) AS (SELECT ?1 UNION SELECT pc.child_id FROM parent_child pc JOIN d ON pc.parent_id = d.id WHERE pc.id <> ?3)
         SELECT count(*) FROM d WHERE id = ?2",
        (child, parent, ignore),
        |r| r.get(0),
    )?;
    if cycle > 0 {
        return fail(format!(
            "{} can't be a parent of {}: they are already one of their descendants.",
            display_name(c, parent)?,
            display_name(c, child)?
        ));
    }
    if kind == "biological" {
        let bio: i64 = c.query_row(
            "SELECT count(*) FROM parent_child WHERE child_id = ?1 AND kind = 'biological' AND id <> ?2",
            (child, ignore),
            |r| r.get(0),
        )?;
        if bio >= 2 {
            return fail(format!(
                "{} already has two biological parents. Choose another kind (adoptive, step, foster or guardian) or remove one first.",
                display_name(c, child)?
            ));
        }
    }
    if let Some(p) = partnership {
        let ok: i64 = c.query_row("SELECT count(*) FROM partnership WHERE id = ?1 AND (a = ?2 OR b = ?2)", (p, parent), |r| r.get(0))?;
        if ok == 0 {
            return fail("That partnership does not include this parent.");
        }
    }
    Ok(())
}

pub fn add_parent_link(tx: &mut Tx, parent: i64, child: i64, kind: &str, partnership: Option<i64>) -> R<i64> {
    check_link(tx.c(), parent, child, kind, partnership, None)?;
    tx.insert(
        "parent_child",
        json!({"parent_id": parent, "child_id": child, "kind": kind, "partnership_id": partnership}).as_object().unwrap().clone(),
    )
}

pub fn update_parent_link(tx: &mut Tx, id: i64, mut row: Row) -> R<()> {
    let cur = read_row(tx.c(), "parent_child", id)?.ok_or_else(|| crate::error::AppError("Link no longer exists.".into()))?;
    let get = |k: &str| row.get(k).unwrap_or(&cur[k]).clone();
    let parent = get("parent_id").as_i64().unwrap_or(0);
    let child = get("child_id").as_i64().unwrap_or(0);
    let kind = get("kind").as_str().unwrap_or("biological").to_string();
    let partnership = get("partnership_id").as_i64();
    check_link(tx.c(), parent, child, &kind, partnership, Some(id))?;
    normalize("parent_child", &mut row);
    tx.update("parent_child", id, row)
}

// ---------- adding relatives ----------

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Relation {
    Parent,
    Partner,
    Child,
    Sibling,
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct AddRelative {
    pub anchor: i64,
    pub relation: Option<Relation>,
    /// fields of a new person; ignored when `existing` is set
    #[serde(default)]
    pub person: Row,
    pub existing: Option<i64>,
    /// child: which partnership of the anchor the child belongs to. 0 = none (only the anchor
    /// is recorded as parent). Missing = the anchor's only partnership, if there is exactly one.
    pub child_of: Option<i64>,
    /// parent-child kind (default biological)
    pub kind: Option<String>,
    /// partnership kind for a new partner (default married)
    pub partner_kind: Option<String>,
}

fn partnerships_of(c: &Connection, id: i64) -> R<Vec<Row>> {
    query_rows(c, "SELECT * FROM partnership WHERE a = ?1 OR b = ?1 ORDER BY id", [id])
}

fn find_partnership(c: &Connection, x: i64, y: i64) -> R<Option<i64>> {
    Ok(c.query_row(
        "SELECT id FROM partnership WHERE (a = ?1 AND b = ?2) OR (a = ?2 AND b = ?1) ORDER BY id DESC LIMIT 1",
        (x, y),
        |r| r.get(0),
    )
    .optional()?)
}

/// Add a new (or link an existing) parent, partner, child or sibling of `anchor`.
/// Returns the id of the relative.
pub fn add_relative(tx: &mut Tx, req: AddRelative) -> R<i64> {
    let anchor = req.anchor;
    person_exists(tx.c(), anchor)?;
    let relation = req.relation.ok_or_else(|| crate::error::AppError("Missing relation.".into()))?;
    let kind = req.kind.clone().unwrap_or_else(|| "biological".into());

    // check what can be checked before creating anyone, so a refusal leaves nothing behind
    let child_partnership = if relation == Relation::Child {
        match req.child_of {
            Some(0) => None,
            Some(p) => {
                let ok: i64 = tx.c().query_row("SELECT count(*) FROM partnership WHERE id = ?1 AND (a = ?2 OR b = ?2)", (p, anchor), |r| r.get(0))?;
                if ok == 0 {
                    return fail("That partnership does not include this person.");
                }
                Some(p)
            }
            None => {
                let ps = partnerships_of(tx.c(), anchor)?;
                match ps.len() {
                    0 => None,
                    1 => ps[0]["id"].as_i64(),
                    _ => return fail("Choose which partnership the child belongs to."),
                }
            }
        }
    } else {
        None
    };
    let sibling_links: Vec<Row> = if relation == Relation::Sibling {
        let links = query_rows(
            tx.c(),
            "SELECT parent_id, kind, partnership_id FROM parent_child WHERE child_id = ? AND kind IN ('biological','adoptive') ORDER BY id",
            [anchor],
        )?;
        if links.is_empty() {
            return fail("Add a parent first: siblings are linked through their parents.");
        }
        links
    } else {
        vec![]
    };

    let target = match req.existing {
        Some(id) => {
            person_exists(tx.c(), id)?;
            if id == anchor {
                return fail("Choose someone else.");
            }
            id
        }
        None => add_person(tx, req.person.clone())?,
    };
    let anchor_name = display_name(tx.c(), anchor)?;
    let target_name = display_name(tx.c(), target)?;

    match relation {
        Relation::Partner => {
            let mut row = Row::new();
            row.insert("kind".into(), J::String(req.partner_kind.clone().unwrap_or_else(|| "married".into())));
            add_partnership(tx, Some(anchor), Some(target), row)?;
            tx.set_label(&format!("Add {target_name} as partner of {anchor_name}"));
        }
        Relation::Parent => {
            let others = query_rows(
                tx.c(),
                "SELECT id, parent_id, partnership_id FROM parent_child WHERE child_id = ? AND kind = ?",
                (anchor, &kind),
            )?;
            let link = add_parent_link(tx, target, anchor, &kind, None)?;
            // with exactly one other parent of the same kind, the two become a couple
            if others.len() == 1 {
                let q = others[0]["parent_id"].as_i64().unwrap();
                let q_link = others[0]["id"].as_i64().unwrap();
                let existing_p = others[0]["partnership_id"].as_i64();
                let p = match existing_p {
                    // q's partnership with an unknown partner: fill in the new parent
                    Some(p) => {
                        let row = read_row(tx.c(), "partnership", p)?.unwrap();
                        let side = if row["a"].is_null() { Some("a") } else if row["b"].is_null() { Some("b") } else { None };
                        match side {
                            Some(side) => {
                                tx.update("partnership", p, json!({ side: target }).as_object().unwrap().clone())?;
                                p
                            }
                            None => match find_partnership(tx.c(), q, target)? {
                                Some(p) => p,
                                None => add_partnership(tx, Some(q), Some(target), Row::new())?,
                            },
                        }
                    }
                    None => match find_partnership(tx.c(), q, target)? {
                        Some(p) => p,
                        None => add_partnership(tx, Some(q), Some(target), Row::new())?,
                    },
                };
                tx.update("parent_child", link, json!({"partnership_id": p}).as_object().unwrap().clone())?;
                if existing_p != Some(p) {
                    tx.update("parent_child", q_link, json!({"partnership_id": p}).as_object().unwrap().clone())?;
                }
            }
            tx.set_label(&format!("Add {target_name} as parent of {anchor_name}"));
        }
        Relation::Child => {
            add_parent_link(tx, anchor, target, &kind, child_partnership)?;
            if let Some(p) = child_partnership {
                let row = read_row(tx.c(), "partnership", p)?.unwrap();
                let other = if row["a"].as_i64() == Some(anchor) { row["b"].as_i64() } else { row["a"].as_i64() };
                if let Some(o) = other {
                    add_parent_link(tx, o, target, &kind, Some(p))?;
                }
            }
            tx.set_label(&format!("Add {target_name} as child of {anchor_name}"));
        }
        Relation::Sibling => {
            for l in &sibling_links {
                let parent = l["parent_id"].as_i64().unwrap();
                let exists: i64 = tx.c().query_row(
                    "SELECT count(*) FROM parent_child WHERE parent_id = ?1 AND child_id = ?2",
                    (parent, target),
                    |r| r.get(0),
                )?;
                if exists == 0 {
                    add_parent_link(tx, parent, target, l["kind"].as_str().unwrap(), l["partnership_id"].as_i64())?;
                }
            }
            tx.set_label(&format!("Add {target_name} as sibling of {anchor_name}"));
        }
    }
    Ok(target)
}

// ---------- generic detail rows (names, events, contacts, custom fields, sources) ----------

/// Tables the UI may edit row by row. People, partnerships and parent links have their own
/// functions because of the integrity rules.
pub const DETAIL_TABLES: &[&str] = &["person_name", "event", "contact", "custom_field", "custom_value", "source", "citation", "media", "media_link"];

fn check_detail(t: &str) -> R<()> {
    if DETAIL_TABLES.contains(&t) {
        Ok(())
    } else {
        fail(format!("{t} can't be edited this way"))
    }
}

pub fn add_row(tx: &mut Tx, t: &str, mut row: Row) -> R<i64> {
    check_detail(t)?;
    normalize(t, &mut row);
    tx.insert(t, row)
}

pub fn update_row(tx: &mut Tx, t: &str, id: i64, mut row: Row) -> R<()> {
    check_detail(t)?;
    row.retain(|k, _| !k.ends_with("_sort"));
    normalize(t, &mut row);
    tx.update(t, id, row)
}

pub fn delete_row(tx: &mut Tx, t: &str, id: i64) -> R<()> {
    check_detail(t)?;
    match t {
        "event" => {
            for ml in ids(tx.c(), "SELECT id FROM media_link WHERE event_id = ?", id)? {
                tx.delete("media_link", ml)?;
            }
            for ci in ids(tx.c(), "SELECT id FROM citation WHERE target_table = 'event' AND target_id = ?", id)? {
                tx.delete("citation", ci)?;
            }
        }
        "custom_field" => {
            for v in ids(tx.c(), "SELECT id FROM custom_value WHERE field_id = ?", id)? {
                tx.delete("custom_value", v)?;
            }
        }
        "source" => {
            for ci in ids(tx.c(), "SELECT id FROM citation WHERE source_id = ?", id)? {
                tx.delete("citation", ci)?;
            }
            for ml in ids(tx.c(), "SELECT id FROM media_link WHERE source_id = ?", id)? {
                tx.delete("media_link", ml)?;
            }
        }
        "media" => {
            for ml in ids(tx.c(), "SELECT id FROM media_link WHERE media_id = ?", id)? {
                tx.delete("media_link", ml)?;
            }
            for p in ids(tx.c(), "SELECT id FROM person WHERE portrait_media = ?", id)? {
                tx.update("person", p, json!({"portrait_media": null, "portrait_crop": null}).as_object().unwrap().clone())?;
            }
        }
        _ => {}
    }
    tx.delete(t, id)
}

/// Set (or clear, with an empty value) a custom field value for a person.
pub fn set_custom_value(tx: &mut Tx, field: i64, person: i64, value: Option<String>) -> R<()> {
    let existing: Option<i64> = tx
        .c()
        .query_row("SELECT id FROM custom_value WHERE field_id = ?1 AND person_id = ?2", (field, person), |r| r.get(0))
        .optional()?;
    let value = value.map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    match (existing, value) {
        (Some(id), Some(v)) => tx.update("custom_value", id, json!({"value": v}).as_object().unwrap().clone()),
        (Some(id), None) => tx.delete("custom_value", id),
        (None, Some(v)) => tx.insert("custom_value", json!({"field_id": field, "person_id": person, "value": v}).as_object().unwrap().clone()).map(|_| ()),
        (None, None) => Ok(()),
    }
}

/// Distinct places already used, for autocomplete.
pub fn places(c: &Connection) -> R<Vec<String>> {
    let mut st = c.prepare_cached(
        "SELECT p FROM (SELECT birth_place p FROM person UNION SELECT death_place FROM person UNION SELECT burial_place FROM person
           UNION SELECT baptism_place FROM person UNION SELECT place FROM event UNION SELECT start_place FROM partnership)
         WHERE p IS NOT NULL ORDER BY p COLLATE NOCASE",
    )?;
    let v = st.query_map([], |r| r.get(0))?.collect::<Result<Vec<String>, _>>()?;
    Ok(v)
}

// ---------- reading ----------

#[derive(Serialize)]
pub struct TreeData {
    pub name: String,
    pub people: Vec<Row>,
    pub partnerships: Vec<Row>,
    pub links: Vec<Row>,
}

/// Is the person to be treated as living (for privacy and the "living" filter)?
pub fn is_living(p: &Row, this_year: i32) -> bool {
    match p.get("living").and_then(|v| v.as_str()) {
        Some("yes") => return true,
        Some("no") => return false,
        _ => {}
    }
    for k in ["death_date", "burial_date"] {
        if !p.get(k).map(J::is_null).unwrap_or(true) {
            return false;
        }
    }
    match p.get("birth_sort").and_then(|v| v.as_i64()) {
        Some(s) => this_year as i64 - s / 10000 <= 100,
        None => true,
    }
}

pub fn tree_data(c: &Connection) -> R<TreeData> {
    let year = current_year();
    let mut people = query_rows(
        c,
        "SELECT p.id, p.given, p.middle, p.surname, p.birth_surname, p.nickname, p.prefix, p.suffix, p.sex, p.living, p.birth_date,
                p.birth_sort, p.birth_place, p.death_date, p.death_sort, p.death_place, p.burial_date, p.occupation, p.summary,
                p.portrait_media, p.portrait_crop, m.hash AS portrait_hash, m.width AS portrait_w, m.height AS portrait_h
         FROM person p LEFT JOIN media m ON m.id = p.portrait_media ORDER BY p.id",
        [],
    )?;
    for p in &mut people {
        let living = is_living(p, year);
        p.insert("is_living".into(), J::Bool(living));
        p.remove("burial_date");
    }
    Ok(TreeData {
        name: crate::db::meta_get(c, "name")?.unwrap_or_else(|| "Family tree".into()),
        people,
        partnerships: query_rows(c, "SELECT * FROM partnership ORDER BY id", [])?,
        links: query_rows(c, "SELECT * FROM parent_child ORDER BY id", [])?,
    })
}

#[derive(Serialize)]
pub struct PersonDetail {
    pub person: Row,
    pub names: Vec<Row>,
    pub events: Vec<Row>,
    pub contacts: Vec<Row>,
    pub custom: Vec<Row>,
    pub media: Vec<Row>,
}

pub fn person_detail(c: &Connection, id: i64) -> R<PersonDetail> {
    let person = read_row(c, "person", id)?.ok_or_else(|| crate::error::AppError("Person no longer exists.".into()))?;
    Ok(PersonDetail {
        person,
        names: query_rows(c, "SELECT * FROM person_name WHERE person_id = ? ORDER BY id", [id])?,
        events: query_rows(c, "SELECT * FROM event WHERE person_id = ? ORDER BY date_sort IS NULL, date_sort, id", [id])?,
        contacts: query_rows(c, "SELECT * FROM contact WHERE person_id = ? ORDER BY id", [id])?,
        custom: query_rows(
            c,
            "SELECT f.id AS field_id, f.name, f.kind, f.choices, v.id AS value_id, v.value
             FROM custom_field f LEFT JOIN custom_value v ON v.field_id = f.id AND v.person_id = ? ORDER BY f.ord, f.id",
            [id],
        )?,
        media: query_rows(
            c,
            "SELECT m.*, l.id AS link_id, l.rect FROM media_link l JOIN media m ON m.id = l.media_id WHERE l.person_id = ? ORDER BY l.ord, l.id",
            [id],
        )?,
    })
}

/// Search names, places, occupation and biography. Returns person ids, best first.
pub fn search(c: &Connection, q: &str) -> R<Vec<i64>> {
    let q = q.trim();
    if q.is_empty() {
        return Ok(vec![]);
    }
    if q.chars().count() >= 3 {
        let phrase = format!("\"{}\"", q.replace('"', "\"\""));
        let mut st = c.prepare_cached("SELECT rowid FROM person_fts WHERE person_fts MATCH ? ORDER BY rank LIMIT 200")?;
        let v = st.query_map([phrase], |r| r.get(0))?.collect::<Result<Vec<i64>, _>>()?;
        return Ok(v);
    }
    let like = format!("{}%", q.replace(['%', '_'], ""));
    let mut st = c.prepare_cached(
        "SELECT id FROM person WHERE given LIKE ?1 OR surname LIKE ?1 OR nickname LIKE ?1 ORDER BY surname, given LIMIT 200",
    )?;
    let v = st.query_map([like], |r| r.get(0))?.collect::<Result<Vec<i64>, _>>()?;
    Ok(v)
}

#[derive(Serialize, Debug)]
pub struct Problem {
    pub person: i64,
    pub message: String,
}

/// Odd data worth a look. These never block saving.
pub fn check_data(c: &Connection) -> R<Vec<Problem>> {
    let mut out = vec![];
    let year = current_year() as i64;
    let mut push = |sql: &str, f: &dyn Fn(&Row) -> String| -> R<()> {
        for r in query_rows(c, sql, [])? {
            out.push(Problem { person: r["person"].as_i64().unwrap(), message: f(&r) });
        }
        Ok(())
    };
    push(
        "SELECT id AS person FROM person WHERE death_sort IS NOT NULL AND birth_sort IS NOT NULL AND death_sort < birth_sort",
        &|_| "Death date is before birth date.".into(),
    )?;
    push(
        "SELECT id AS person, (death_sort - birth_sort) / 10000 AS age FROM person
         WHERE death_sort IS NOT NULL AND birth_sort IS NOT NULL AND (death_sort - birth_sort) / 10000 > 120",
        &|r| format!("Lived {} years according to the dates.", r["age"]),
    )?;
    push(
        &format!(
            "SELECT id AS person, {year} - birth_sort / 10000 AS age FROM person
             WHERE death_sort IS NULL AND death_date IS NULL AND burial_date IS NULL AND living <> 'no'
               AND birth_sort IS NOT NULL AND {year} - birth_sort / 10000 > 120"
        ),
        &|r| format!("Would be {} years old today. Is there a death date missing?", r["age"]),
    )?;
    push(
        "SELECT c.id AS person, p.given AS pg, p.surname AS ps, (c.birth_sort - p.birth_sort) / 10000 AS gap
         FROM parent_child l JOIN person c ON c.id = l.child_id JOIN person p ON p.id = l.parent_id
         WHERE l.kind = 'biological' AND c.birth_sort IS NOT NULL AND p.birth_sort IS NOT NULL
           AND (c.birth_sort < p.birth_sort OR (c.birth_sort - p.birth_sort) / 10000 < 12)",
        &|r| {
            let parent = [r["pg"].as_str(), r["ps"].as_str()].into_iter().flatten().collect::<Vec<_>>().join(" ");
            if r["gap"].as_i64().unwrap_or(0) < 0 {
                format!("Born before their parent {parent}.")
            } else {
                format!("Parent {parent} was {} at the birth.", r["gap"])
            }
        },
    )?;
    push(
        "SELECT c.id AS person, p.given AS pg, p.surname AS ps FROM parent_child l
         JOIN person c ON c.id = l.child_id JOIN person p ON p.id = l.parent_id
         WHERE l.kind = 'biological' AND c.birth_sort IS NOT NULL AND p.death_sort IS NOT NULL
           AND c.birth_sort / 10000 > p.death_sort / 10000 + 1",
        &|r| {
            let parent = [r["pg"].as_str(), r["ps"].as_str()].into_iter().flatten().collect::<Vec<_>>().join(" ");
            format!("Born more than a year after their parent {parent} died.")
        },
    )?;
    Ok(out)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::journal::{undo, Tx};

    pub fn person(c: &mut Connection, given: &str, birth: &str) -> i64 {
        let mut tx = Tx::begin(c, "add").unwrap();
        let id = add_person(&mut tx, json!({"given": given, "surname": "Test", "birth_date": birth}).as_object().unwrap().clone()).unwrap();
        tx.commit().unwrap();
        id
    }

    fn rel(c: &mut Connection, anchor: i64, relation: Relation, given: &str, child_of: Option<i64>) -> R<i64> {
        let mut tx = Tx::begin(c, "rel")?;
        let id = add_relative(
            &mut tx,
            AddRelative {
                anchor,
                relation: Some(relation),
                person: json!({"given": given}).as_object().unwrap().clone(),
                child_of,
                ..Default::default()
            },
        )?;
        tx.commit()?;
        Ok(id)
    }

    fn link(c: &mut Connection, p: i64, ch: i64, kind: &str) -> R<i64> {
        let mut tx = Tx::begin(c, "link")?;
        let id = add_parent_link(&mut tx, p, ch, kind, None)?;
        tx.commit()?;
        Ok(id)
    }

    fn count(c: &Connection, sql: &str) -> i64 {
        c.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn dates_are_normalised_with_sort_keys() {
        let mut c = crate::db::open_memory();
        let id = person(&mut c, "Ann", "abt 1950");
        let r = read_row(&c, "person", id).unwrap().unwrap();
        assert_eq!(r["birth_date"], "c. 1950");
        assert_eq!(r["birth_sort"], 19500000);
    }

    #[test]
    fn no_one_is_their_own_ancestor() {
        let mut c = crate::db::open_memory();
        let a = person(&mut c, "A", "1900");
        let b = person(&mut c, "B", "1930");
        let d = person(&mut c, "D", "1960");
        link(&mut c, a, b, "biological").unwrap();
        link(&mut c, b, d, "biological").unwrap();
        assert!(link(&mut c, d, a, "adoptive").unwrap_err().0.contains("descendants"));
        assert!(link(&mut c, a, a, "biological").is_err());
        assert!(link(&mut c, a, b, "adoptive").unwrap_err().0.contains("already a parent"));
    }

    #[test]
    fn at_most_two_biological_parents() {
        let mut c = crate::db::open_memory();
        let ch = person(&mut c, "Child", "2000");
        let p1 = person(&mut c, "P1", "1970");
        let p2 = person(&mut c, "P2", "1970");
        let p3 = person(&mut c, "P3", "1970");
        link(&mut c, p1, ch, "biological").unwrap();
        link(&mut c, p2, ch, "biological").unwrap();
        assert!(link(&mut c, p3, ch, "biological").unwrap_err().0.contains("two biological"));
        link(&mut c, p3, ch, "step").unwrap();
    }

    #[test]
    fn adding_second_parent_makes_a_couple() {
        let mut c = crate::db::open_memory();
        let kid = person(&mut c, "Kid", "2000");
        let mum = rel(&mut c, kid, Relation::Parent, "Mum", None).unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM partnership"), 0);
        let dad = rel(&mut c, kid, Relation::Parent, "Dad", None).unwrap();
        let p = find_partnership(&c, mum, dad).unwrap().unwrap();
        assert_eq!(count(&c, &format!("SELECT count(*) FROM parent_child WHERE partnership_id = {p}")), 2);
        // one undo removes Dad, the couple and the link change
        undo(&mut c, None).unwrap();
        assert_eq!(count(&c, "SELECT count(*) FROM partnership"), 0);
        assert_eq!(count(&c, "SELECT count(*) FROM person"), 2);
        assert_eq!(count(&c, "SELECT count(*) FROM parent_child WHERE partnership_id IS NOT NULL"), 0);
    }

    #[test]
    fn children_follow_the_chosen_partnership() {
        let mut c = crate::db::open_memory();
        let x = person(&mut c, "X", "1950");
        let first = rel(&mut c, x, Relation::Partner, "First", None).unwrap();
        // only one partnership: used automatically
        let c1 = rel(&mut c, x, Relation::Child, "C1", None).unwrap();
        assert_eq!(count(&c, &format!("SELECT count(*) FROM parent_child WHERE child_id = {c1}")), 2);
        let second = rel(&mut c, x, Relation::Partner, "Second", None).unwrap();
        // two partnerships: must choose
        assert!(rel(&mut c, x, Relation::Child, "C2", None).unwrap_err().0.contains("Choose"));
        assert_eq!(count(&c, "SELECT count(*) FROM person WHERE given = 'C2'"), 0, "a refusal must leave nobody behind");
        let p2 = find_partnership(&c, x, second).unwrap().unwrap();
        let c2 = rel(&mut c, x, Relation::Child, "C2", Some(p2)).unwrap();
        let parents: Vec<i64> = ids(&c, "SELECT parent_id FROM parent_child WHERE child_id = ? ORDER BY parent_id", c2).unwrap();
        assert_eq!(parents, vec![x, second]);
        // child with only X recorded
        let c3 = rel(&mut c, x, Relation::Child, "C3", Some(0)).unwrap();
        assert_eq!(ids(&c, "SELECT parent_id FROM parent_child WHERE child_id = ?", c3).unwrap(), vec![x]);
        let _ = first;
        // partnership order per person
        let ords: Vec<i64> = ids(&c, "SELECT ord_a FROM partnership WHERE a = ? ORDER BY id", x).unwrap();
        assert_eq!(ords, vec![1, 2]);
    }

    #[test]
    fn siblings_share_parents() {
        let mut c = crate::db::open_memory();
        let a = person(&mut c, "A", "2000");
        assert!(rel(&mut c, a, Relation::Sibling, "S", None).unwrap_err().0.contains("parent first"));
        rel(&mut c, a, Relation::Parent, "M", None).unwrap();
        rel(&mut c, a, Relation::Parent, "F", None).unwrap();
        let s = rel(&mut c, a, Relation::Sibling, "S", None).unwrap();
        assert_eq!(count(&c, &format!("SELECT count(*) FROM parent_child WHERE child_id = {s} AND partnership_id IS NOT NULL")), 2);
    }

    #[test]
    fn delete_person_and_undo_restores_everything() {
        let mut c = crate::db::open_memory();
        let x = person(&mut c, "X", "1950");
        let y = rel(&mut c, x, Relation::Partner, "Y", None).unwrap();
        rel(&mut c, x, Relation::Child, "Kid", None).unwrap();
        let before = (
            count(&c, "SELECT count(*) FROM person"),
            count(&c, "SELECT count(*) FROM parent_child"),
            count(&c, "SELECT count(*) FROM partnership"),
        );
        let mut tx = Tx::begin(&mut c, "del").unwrap();
        delete_person(&mut tx, y).unwrap();
        tx.commit().unwrap();
        // the partnership stays, with X and an unknown partner, and Kid keeps X
        assert_eq!(count(&c, "SELECT count(*) FROM partnership WHERE b IS NULL"), 1);
        assert_eq!(count(&c, "SELECT count(*) FROM parent_child"), 1);
        undo(&mut c, None).unwrap();
        let after = (
            count(&c, "SELECT count(*) FROM person"),
            count(&c, "SELECT count(*) FROM parent_child"),
            count(&c, "SELECT count(*) FROM partnership"),
        );
        assert_eq!(before, after);
        assert_eq!(count(&c, "SELECT count(*) FROM partnership WHERE b IS NULL"), 0);
    }

    #[test]
    fn search_and_problems() {
        let mut c = crate::db::open_memory();
        let p = person(&mut c, "Nakato", "1950");
        let k = person(&mut c, "Kid", "1940");
        link(&mut c, p, k, "biological").unwrap();
        assert_eq!(search(&c, "kat").unwrap(), vec![p]);
        assert_eq!(search(&c, "Na").unwrap(), vec![p]);
        let probs = check_data(&c).unwrap();
        assert!(probs.iter().any(|x| x.person == k && x.message.contains("Born before")), "{probs:?}");
    }

    #[test]
    fn living_rule() {
        let y = current_year();
        assert!(y >= 2025);
        let mk = |v: J| v.as_object().unwrap().clone();
        assert!(is_living(&mk(json!({"living": "auto", "birth_sort": (y as i64 - 30) * 10000})), y));
        assert!(!is_living(&mk(json!({"living": "auto", "birth_sort": 18500000})), y));
        assert!(!is_living(&mk(json!({"living": "auto", "death_date": "1990"})), y));
        assert!(is_living(&mk(json!({"living": "yes", "death_date": "1990"})), y));
    }
}

#[cfg(test)]
mod detail_tests {
    use super::*;
    use crate::journal::{undo, Tx};

    #[test]
    fn detail_rows_and_custom_values() {
        let mut c = crate::db::open_memory();
        let p = tests::person(&mut c, "Ann", "1950");
        let mut tx = Tx::begin(&mut c, "x").unwrap();
        let e = add_row(&mut tx, "event", json!({"person_id": p, "kind": "education", "date": "abt 1968", "title": "Makerere"}).as_object().unwrap().clone()).unwrap();
        assert!(add_row(&mut tx, "person", Row::new()).is_err());
        let f = add_row(&mut tx, "custom_field", json!({"name": "School"}).as_object().unwrap().clone()).unwrap();
        set_custom_value(&mut tx, f, p, Some("x".into())).unwrap();
        tx.commit().unwrap();
        let ev = read_row(&c, "event", e).unwrap().unwrap();
        assert_eq!(ev["date"], "c. 1968");
        assert_eq!(ev["date_sort"], 19680000);
        let mut tx = Tx::begin(&mut c, "del").unwrap();
        delete_row(&mut tx, "custom_field", f).unwrap();
        tx.commit().unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM custom_value", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        undo(&mut c, None).unwrap();
        assert_eq!(c.query_row("SELECT count(*) FROM custom_value", [], |r| r.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(places(&c).unwrap(), Vec::<String>::new());
    }
}
