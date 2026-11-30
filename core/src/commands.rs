//! One entry point for the tree commands the UI calls, by name with JSON arguments — the same
//! names and argument names as the desktop app's Tauri commands. The web server routes
//! `/api/t/<tree>/call/<command>` here.

use crate::error::{fail, AppError, R};
use crate::family::{self, display_name, AddRelative};
use crate::journal::{self, query_rows, Author, Row, Tx};
use crate::media;
use rusqlite::Connection;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value as J;

/// Commands that only read; viewers may call these.
pub const READ: &[&str] = &[
    "tree_data", "person_detail", "history", "tree_version", "search", "check_data", "places", "custom_fields", "media_list",
];

pub fn is_read(cmd: &str) -> bool {
    READ.contains(&cmd)
}

fn arg<T: DeserializeOwned>(args: &J, name: &str) -> R<T> {
    let v = args.get(name).cloned().unwrap_or(J::Null);
    serde_json::from_value(v).map_err(|e| AppError(format!("argument {name}: {e}")))
}

fn json<T: Serialize>(v: T) -> R<J> {
    Ok(serde_json::to_value(v)?)
}

fn write<T: Serialize>(conn: &mut Connection, author: &Option<Author>, label: &str, f: impl FnOnce(&mut Tx) -> R<T>) -> R<J> {
    let mut tx = Tx::begin_as(conn, label, author.clone())?;
    let out = f(&mut tx)?;
    tx.commit()?;
    json(out)
}

pub fn call(conn: &mut Connection, cmd: &str, args: &J, author: Option<Author>) -> R<J> {
    let user = author.as_ref().map(|a| a.id);
    let a = &author;
    match cmd {
        "tree_data" => json(family::tree_data(conn)?),
        "person_detail" => json(family::person_detail(conn, arg(args, "id")?)?),
        "history" => json(journal::history(conn, user)?),
        "tree_version" => json(journal::version(conn)?),
        "search" => json(family::search(conn, &arg::<String>(args, "q")?)?),
        "check_data" => json(family::check_data(conn)?),
        "places" => json(family::places(conn)?),
        "custom_fields" => json(query_rows(conn, "SELECT * FROM custom_field ORDER BY ord, id", [])?),
        "media_list" => json(media::list(conn)?),
        "undo" => json(journal::undo(conn, user)?),
        "redo" => json(journal::redo(conn, user)?),
        "add_person" => {
            let row: Row = arg(args, "row")?;
            write(conn, a, "Add person", |tx| {
                let id = family::add_person(tx, row)?;
                tx.set_label(&format!("Add {}", display_name(tx.c(), id)?));
                Ok(id)
            })
        }
        "update_person" => {
            let (id, row): (i64, Row) = (arg(args, "id")?, arg(args, "row")?);
            write(conn, a, "Edit person", |tx| {
                tx.set_label(&format!("Edit {}", display_name(tx.c(), id)?));
                family::update_person(tx, id, row)
            })
        }
        "delete_person" => {
            let id: i64 = arg(args, "id")?;
            write(conn, a, "Delete person", |tx| {
                tx.set_label(&format!("Delete {}", display_name(tx.c(), id)?));
                family::delete_person(tx, id)
            })
        }
        "add_relative" => {
            let req: AddRelative = arg(args, "req")?;
            write(conn, a, "Add relative", |tx| family::add_relative(tx, req))
        }
        "add_partnership" => {
            let (pa, pb, row): (Option<i64>, Option<i64>, Option<Row>) = (arg(args, "a")?, arg(args, "b")?, arg(args, "row")?);
            write(conn, a, "Add partnership", |tx| family::add_partnership(tx, pa, pb, row.unwrap_or_default()))
        }
        "update_partnership" => {
            let (id, row): (i64, Row) = (arg(args, "id")?, arg(args, "row")?);
            write(conn, a, "Edit partnership", |tx| family::update_partnership(tx, id, row))
        }
        "delete_partnership" => {
            let id: i64 = arg(args, "id")?;
            write(conn, a, "Remove partnership", |tx| family::delete_partnership(tx, id))
        }
        "add_parent_link" => {
            let (parent, child, kind, partnership): (i64, i64, String, Option<i64>) =
                (arg(args, "parent")?, arg(args, "child")?, arg(args, "kind")?, arg(args, "partnership")?);
            write(conn, a, "Link parent", |tx| {
                tx.set_label(&format!("Make {} a parent of {}", display_name(tx.c(), parent)?, display_name(tx.c(), child)?));
                family::add_parent_link(tx, parent, child, &kind, partnership)
            })
        }
        "update_parent_link" => {
            let (id, row): (i64, Row) = (arg(args, "id")?, arg(args, "row")?);
            write(conn, a, "Edit parent link", |tx| family::update_parent_link(tx, id, row))
        }
        "delete_parent_link" => {
            let id: i64 = arg(args, "id")?;
            write(conn, a, "Remove parent link", |tx| tx.delete("parent_child", id))
        }
        "add_row" => {
            let (table, row, label): (String, Row, Option<String>) = (arg(args, "table")?, arg(args, "row")?, arg(args, "label")?);
            write(conn, a, label.as_deref().unwrap_or("Add details"), |tx| family::add_row(tx, &table, row))
        }
        "update_row" => {
            let (table, id, row, label): (String, i64, Row, Option<String>) = (arg(args, "table")?, arg(args, "id")?, arg(args, "row")?, arg(args, "label")?);
            write(conn, a, label.as_deref().unwrap_or("Edit details"), |tx| family::update_row(tx, &table, id, row))
        }
        "delete_row" => {
            let (table, id, label): (String, i64, Option<String>) = (arg(args, "table")?, arg(args, "id")?, arg(args, "label")?);
            write(conn, a, label.as_deref().unwrap_or("Remove details"), |tx| family::delete_row(tx, &table, id))
        }
        "set_custom_value" => {
            let (field, person, value): (i64, i64, Option<String>) = (arg(args, "field")?, arg(args, "person")?, arg(args, "value")?);
            write(conn, a, "Edit custom field", |tx| family::set_custom_value(tx, field, person, value))
        }
        _ => fail(format!("Unknown command {cmd}.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn dispatches_reads_and_writes() {
        let mut c = crate::db::open_memory();
        let author = Some(Author { id: 7, name: "Ann".into() });
        let id = call(&mut c, "add_person", &json!({"row": {"given": "Grace", "birth_date": "1960"}}), author.clone()).unwrap();
        let kid = call(&mut c, "add_relative", &json!({"req": {"anchor": id, "relation": "child", "person": {"given": "Ruth"}}}), author.clone()).unwrap();
        assert!(kid.as_i64().unwrap() > 0);
        let t = call(&mut c, "tree_data", &json!({}), None).unwrap();
        assert_eq!(t["people"].as_array().unwrap().len(), 2);
        assert_eq!(call(&mut c, "history", &json!({}), author.clone()).unwrap()["undo"], "Add Ruth as child of Grace");
        assert_eq!(call(&mut c, "history", &json!({}), None).unwrap()["undo"], J::Null, "the desktop user has no changes here");
        assert!(call(&mut c, "nope", &json!({}), None).is_err());
        assert!(call(&mut c, "person_detail", &json!({"id": "x"}), None).unwrap_err().0.contains("argument id"));
        assert!(is_read("tree_data") && !is_read("add_person"));
    }
}
