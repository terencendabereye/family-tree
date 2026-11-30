//! Everything about a family tree that doesn't depend on where it runs: the database and its
//! undo journal, family rules, dates, media, GEDCOM, posters, backups and the sample family.
pub mod backup;
pub mod commands;
pub mod dates;
pub mod db;
pub mod error;
pub mod family;
pub mod gedcom;
pub mod journal;
pub mod media;
pub mod poster;
pub mod sample;

use std::path::{Path, PathBuf};

pub const DB_FILE: &str = "tree.db";

/// A folder name Windows and Linux both accept.
pub fn safe_folder_name(name: &str) -> error::R<String> {
    let cleaned: String = name
        .trim()
        .chars()
        .map(|c| if r#"<>:"/\|?*"#.contains(c) || c.is_control() { '-' } else { c })
        .collect();
    let cleaned = cleaned.trim_end_matches(['.', ' ']).to_string();
    if cleaned.is_empty() {
        return error::fail("Please give the family tree a name.");
    }
    Ok(cleaned)
}

/// `parent/name`, or `parent/name (2)` etc. if that exists.
pub fn unique_dir(parent: &Path, name: &str) -> PathBuf {
    let mut dir = parent.join(name);
    let mut n = 2;
    while dir.exists() {
        dir = parent.join(format!("{name} ({n})"));
        n += 1;
    }
    dir
}
