//! Opening a tree database and bringing its schema up to date.

use crate::error::R;
use rusqlite::Connection;
use std::path::Path;

/// Each entry upgrades the schema by one version (PRAGMA user_version). Never edit a released one.
const MIGRATIONS: &[&str] = &[r#"
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE media(
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL,
  file_name TEXT,
  mime TEXT,
  size INTEGER,
  width INTEGER,
  height INTEGER,
  date_taken TEXT,
  caption TEXT,
  description TEXT,
  created INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE person(
  id INTEGER PRIMARY KEY,
  given TEXT, middle TEXT, surname TEXT, birth_surname TEXT, nickname TEXT, prefix TEXT, suffix TEXT,
  sex TEXT NOT NULL DEFAULT 'unknown' CHECK (sex IN ('female','male','other','unknown')),
  living TEXT NOT NULL DEFAULT 'auto' CHECK (living IN ('auto','yes','no')),
  birth_date TEXT, birth_sort INTEGER, birth_place TEXT,
  baptism_date TEXT, baptism_place TEXT,
  death_date TEXT, death_sort INTEGER, death_place TEXT, cause_of_death TEXT,
  burial_date TEXT, burial_place TEXT,
  occupation TEXT, summary TEXT, biography TEXT, notes TEXT,
  portrait_media INTEGER REFERENCES media(id), portrait_crop TEXT,
  created INTEGER NOT NULL DEFAULT (unixepoch()),
  updated INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE person_name(
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id),
  kind TEXT NOT NULL DEFAULT 'other',
  given TEXT, surname TEXT, notes TEXT
);

CREATE TABLE event(
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id),
  kind TEXT NOT NULL DEFAULT 'custom',
  title TEXT, date TEXT, date_sort INTEGER, place TEXT, description TEXT
);

CREATE TABLE contact(
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES person(id),
  kind TEXT NOT NULL DEFAULT 'phone',
  value TEXT, notes TEXT
);

CREATE TABLE custom_field(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','number','date','choice')),
  choices TEXT,
  ord INTEGER
);

CREATE TABLE custom_value(
  id INTEGER PRIMARY KEY,
  field_id INTEGER NOT NULL REFERENCES custom_field(id),
  person_id INTEGER NOT NULL REFERENCES person(id),
  value TEXT,
  UNIQUE (field_id, person_id)
);

CREATE TABLE partnership(
  id INTEGER PRIMARY KEY,
  a INTEGER REFERENCES person(id),
  b INTEGER REFERENCES person(id),
  kind TEXT NOT NULL DEFAULT 'married' CHECK (kind IN ('married','partners','engaged','other')),
  start_date TEXT, start_sort INTEGER, start_place TEXT,
  end_date TEXT,
  end_reason TEXT CHECK (end_reason IS NULL OR end_reason IN ('separated','divorced','widowed','other')),
  notes TEXT,
  ord_a INTEGER, ord_b INTEGER
);

CREATE TABLE parent_child(
  id INTEGER PRIMARY KEY,
  parent_id INTEGER NOT NULL REFERENCES person(id),
  child_id INTEGER NOT NULL REFERENCES person(id),
  kind TEXT NOT NULL DEFAULT 'biological' CHECK (kind IN ('biological','adoptive','step','foster','guardian')),
  partnership_id INTEGER REFERENCES partnership(id),
  start_date TEXT, end_date TEXT, notes TEXT,
  UNIQUE (parent_id, child_id)
);

CREATE TABLE source(
  id INTEGER PRIMARY KEY,
  title TEXT, author TEXT, publisher TEXT, date TEXT, repository TEXT, url TEXT, notes TEXT
);

CREATE TABLE citation(
  id INTEGER PRIMARY KEY,
  source_id INTEGER NOT NULL REFERENCES source(id),
  target_table TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  detail TEXT, quality INTEGER
);

CREATE TABLE media_link(
  id INTEGER PRIMARY KEY,
  media_id INTEGER NOT NULL REFERENCES media(id),
  person_id INTEGER REFERENCES person(id),
  event_id INTEGER REFERENCES event(id),
  partnership_id INTEGER REFERENCES partnership(id),
  source_id INTEGER REFERENCES source(id),
  rect TEXT,
  ord INTEGER
);

CREATE TABLE gedcom_extra(
  id INTEGER PRIMARY KEY,
  target_table TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  lines TEXT NOT NULL
);

CREATE TABLE change(
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  ops TEXT NOT NULL,
  undone INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE INDEX pc_child ON parent_child(child_id);
CREATE INDEX pc_partnership ON parent_child(partnership_id);
CREATE INDEX ps_a ON partnership(a);
CREATE INDEX ps_b ON partnership(b);
CREATE INDEX pn_person ON person_name(person_id);
CREATE INDEX ev_person ON event(person_id);
CREATE INDEX ct_person ON contact(person_id);
CREATE INDEX cv_person ON custom_value(person_id);
CREATE INDEX ml_person ON media_link(person_id);
CREATE INDEX ml_media ON media_link(media_id);
CREATE INDEX ci_target ON citation(target_table, target_id);
CREATE INDEX gx_target ON gedcom_extra(target_table, target_id);
CREATE INDEX media_hash ON media(hash);

-- Full-text search; trigram so "kas" finds "Mukasa".
CREATE VIRTUAL TABLE person_fts USING fts5(body, tokenize = 'trigram');
CREATE TRIGGER person_fts_ai AFTER INSERT ON person BEGIN
  INSERT INTO person_fts(rowid, body) VALUES (new.id, concat_ws(' ', new.given, new.middle, new.surname, new.birth_surname,
    new.nickname, new.birth_place, new.death_place, new.burial_place, new.occupation, new.summary, new.biography, new.notes));
END;
CREATE TRIGGER person_fts_au AFTER UPDATE ON person BEGIN
  DELETE FROM person_fts WHERE rowid = old.id;
  INSERT INTO person_fts(rowid, body) VALUES (new.id, concat_ws(' ', new.given, new.middle, new.surname, new.birth_surname,
    new.nickname, new.birth_place, new.death_place, new.burial_place, new.occupation, new.summary, new.biography, new.notes));
END;
CREATE TRIGGER person_fts_ad AFTER DELETE ON person BEGIN
  DELETE FROM person_fts WHERE rowid = old.id;
END;
"#, r#"
ALTER TABLE change ADD COLUMN user_id INTEGER;
ALTER TABLE change ADD COLUMN user_name TEXT;
CREATE INDEX change_user ON change(user_id, undone);
"#];

fn configure(c: &Connection) -> R<()> {
    c.pragma_update(None, "foreign_keys", "ON")?;
    c.busy_timeout(std::time::Duration::from_secs(5))?;
    Ok(())
}

fn migrate(c: &mut Connection) -> R<()> {
    let version = c.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? as usize;
    if version > MIGRATIONS.len() {
        return crate::error::fail("This family tree was made by a newer version of Family Tree. Please update the app.");
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        let tx = c.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        tx.commit()?;
    }
    Ok(())
}

pub fn open(path: &Path) -> R<Connection> {
    let mut c = Connection::open(path)?;
    c.pragma_update(None, "journal_mode", "WAL")?;
    configure(&c)?;
    migrate(&mut c)?;
    Ok(c)
}

#[cfg(test)]
pub fn open_memory() -> Connection {
    let mut c = Connection::open_in_memory().unwrap();
    configure(&c).unwrap();
    migrate(&mut c).unwrap();
    c
}

pub fn meta_get(c: &Connection, key: &str) -> R<Option<String>> {
    use rusqlite::OptionalExtension;
    Ok(c.query_row("SELECT value FROM meta WHERE key = ?", [key], |r| r.get(0)).optional()?)
}

pub fn meta_set(c: &Connection, key: &str, value: &str) -> R<()> {
    c.execute("INSERT INTO meta(key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn migrates_from_empty_and_reopens() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("tree.db");
        {
            let c = super::open(&p).unwrap();
            super::meta_set(&c, "name", "Test").unwrap();
        }
        let c = super::open(&p).unwrap();
        assert_eq!(super::meta_get(&c, "name").unwrap().as_deref(), Some("Test"));
        let v: i64 = c.pragma_query_value(None, "user_version", |r| r.get(0)).unwrap();
        assert_eq!(v as usize, super::MIGRATIONS.len());
    }
}
