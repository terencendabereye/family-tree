//! Backups. "Back up" writes one zip with the database and every photo/document. An automatic
//! copy of the database alone is kept once a day in the tree's `backups/` folder (last 10);
//! photos never change once added, so the database copy is enough to undo a bad day.

use crate::error::{fail, AppError, R};
use rusqlite::Connection;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const DB_FILE: &str = "tree.db";
const KEEP_AUTO: usize = 10;

/// yyyy-mm-dd and hhmm from a unix time (UTC).
pub fn stamp(secs: i64) -> (String, String) {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    (format!("{y:04}-{m:02}-{d:02}"), format!("{:02}{:02}", rem / 3600, rem % 3600 / 60))
}

/// Consistent copy of the database (works while it is open).
fn snapshot(conn: &Connection, to: &Path) -> R<()> {
    if to.exists() {
        std::fs::remove_file(to)?;
    }
    conn.execute("VACUUM INTO ?1", [to.to_string_lossy()])?;
    Ok(())
}

/// Once a day: copy the database into backups/ and keep the newest few.
pub fn auto_backup(conn: &Connection, dir: &Path) -> R<Option<PathBuf>> {
    let bdir = dir.join("backups");
    std::fs::create_dir_all(&bdir)?;
    let (day, _) = stamp(crate::family::now());
    let file = bdir.join(format!("tree-{day}.db"));
    if file.exists() {
        return Ok(None);
    }
    snapshot(conn, &file)?;
    let mut old: Vec<PathBuf> = std::fs::read_dir(&bdir)?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.file_name().map(|n| n.to_string_lossy().starts_with("tree-") && n.to_string_lossy().ends_with(".db")).unwrap_or(false))
        .collect();
    old.sort();
    while old.len() > KEEP_AUTO {
        let _ = std::fs::remove_file(old.remove(0));
    }
    Ok(Some(file))
}

/// Full backup: database + media in one zip.
pub fn backup(conn: &Connection, dir: &Path, out: &Path) -> R<usize> {
    let tmpdb = dir.join("backups").join("backup-snapshot.db");
    std::fs::create_dir_all(dir.join("backups"))?;
    snapshot(conn, &tmpdb)?;
    let part = out.with_extension("zip.part");
    let result = (|| -> R<usize> {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(&part)?);
        let deflate = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
        let store = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored).large_file(true);
        zip.start_file(DB_FILE, deflate)?;
        std::io::copy(&mut std::fs::File::open(&tmpdb)?, &mut zip)?;
        let mut files = 0;
        if let Ok(rd) = std::fs::read_dir(dir.join("media")) {
            for e in rd.flatten() {
                let p = e.path();
                if !p.is_file() || p.extension().map(|x| x == "part").unwrap_or(false) {
                    continue;
                }
                zip.start_file(format!("media/{}", e.file_name().to_string_lossy()), store)?;
                std::io::copy(&mut std::fs::File::open(&p)?, &mut zip)?;
                files += 1;
            }
        }
        zip.finish()?.flush()?;
        Ok(files)
    })();
    let _ = std::fs::remove_file(&tmpdb);
    match result {
        Ok(n) => {
            std::fs::rename(&part, out)?;
            Ok(n)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&part);
            Err(e)
        }
    }
}

/// Unpack a backup zip (or a single backed-up .db) into the new, empty folder `dir`.
pub fn restore(src: &Path, dir: &Path) -> R<()> {
    std::fs::create_dir_all(dir)?;
    let mut sig = [0u8; 4];
    std::fs::File::open(src)?.read_exact(&mut sig).map_err(|_| AppError("That file is empty.".into()))?;
    if sig != [0x50, 0x4B, 0x03, 0x04] {
        // a daily database copy
        let mut head = [0u8; 16];
        std::fs::File::open(src)?.read_exact(&mut head)?;
        if &head != b"SQLite format 3\0" {
            return fail("That is not a Family Tree backup.");
        }
        std::fs::copy(src, dir.join(DB_FILE))?;
        return Ok(());
    }
    let mut zip = zip::ZipArchive::new(std::fs::File::open(src)?)?;
    if zip.by_name(DB_FILE).is_err() {
        return fail("That zip is not a Family Tree backup (it has no tree.db).");
    }
    for i in 0..zip.len() {
        let mut f = zip.by_index(i)?;
        let Some(name) = f.enclosed_name() else { continue };
        let ok = name == Path::new(DB_FILE) || (name.starts_with("media") && name.components().count() == 2);
        if !ok || f.is_dir() {
            continue;
        }
        let out = dir.join(&name);
        if let Some(p) = out.parent() {
            std::fs::create_dir_all(p)?;
        }
        let mut w = std::fs::File::create(&out)?;
        std::io::copy(&mut f, &mut w)?;
        w.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stamps() {
        assert_eq!(stamp(0), ("1970-01-01".into(), "0000".into()));
        assert_eq!(stamp(1_764_072_000), ("2025-11-25".into(), "1200".into()));
    }

    #[test]
    fn backup_and_restore_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::open(&dir.path().join(DB_FILE)).unwrap();
        crate::sample::build(&mut conn).unwrap();
        std::fs::create_dir_all(dir.path().join("media")).unwrap();
        std::fs::write(dir.path().join("media").join("abc.txt"), "a document").unwrap();

        assert!(auto_backup(&conn, dir.path()).unwrap().is_some());
        assert!(auto_backup(&conn, dir.path()).unwrap().is_none(), "once a day");

        let out = dir.path().join("b.zip");
        assert_eq!(backup(&conn, dir.path(), &out).unwrap(), 1);
        let to = tempfile::tempdir().unwrap();
        let target = to.path().join("restored");
        restore(&out, &target).unwrap();
        let c2 = crate::db::open(&target.join(DB_FILE)).unwrap();
        assert_eq!(crate::family::tree_data(&c2).unwrap().people.len(), 38);
        assert_eq!(std::fs::read_to_string(target.join("media").join("abc.txt")).unwrap(), "a document");

        // the daily .db copy restores too
        let daily = std::fs::read_dir(dir.path().join("backups")).unwrap().flatten().next().unwrap().path();
        let t2 = to.path().join("daily");
        restore(&daily, &t2).unwrap();
        assert_eq!(crate::family::tree_data(&crate::db::open(&t2.join(DB_FILE)).unwrap()).unwrap().people.len(), 38);

        let bad = dir.path().join("x.zip");
        std::fs::write(&bad, "not a zip").unwrap();
        assert!(restore(&bad, &to.path().join("bad")).is_err());
    }
}
