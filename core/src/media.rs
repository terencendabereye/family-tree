//! Photos and documents. Files are copied into the tree folder under `media/`, named by their
//! SHA-256 so the same file is stored once; images get 256 px and 1024 px JPEG thumbnails
//! (rotated per EXIF) in `thumbs/`. The UI reads them through the `ftmedia:` protocol, which
//! only serves those two folders of the open tree.

use crate::error::{fail, R};
use crate::family::now;
use crate::journal::{query_rows, Row, Tx};
use image::{DynamicImage, ImageDecoder, ImageReader};
use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub const MAX_IMAGE_BYTES: u64 = 40 * 1024 * 1024;
pub const MAX_FILE_BYTES: u64 = 512 * 1024 * 1024;
pub const THUMB_SIZES: [u32; 2] = [256, 1024];

fn ext_of(p: &Path) -> String {
    p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

pub fn mime_for(ext: &str) -> &'static str {
    match ext {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        _ => "application/octet-stream",
    }
}

fn is_image(ext: &str) -> bool {
    matches!(ext, "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "tif" | "tiff")
}

pub fn file_name(hash: &str, ext: &str) -> String {
    if ext.is_empty() {
        hash.to_string()
    } else {
        format!("{hash}.{ext}")
    }
}

pub fn thumb_path(dir: &Path, hash: &str, size: u32) -> PathBuf {
    dir.join("thumbs").join(format!("{hash}_{size}.jpg"))
}

fn hash_file(path: &Path) -> R<String> {
    use std::io::Read;
    let mut f = std::fs::File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Decode an image with its EXIF rotation applied.
pub fn load_image(path: &Path) -> R<DynamicImage> {
    let mut dec = ImageReader::open(path)?.with_guessed_format()?.into_decoder()?;
    let orientation = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(dec)?;
    img.apply_orientation(orientation);
    Ok(img)
}

pub fn make_thumbs(dir: &Path, hash: &str, img: &DynamicImage) -> R<()> {
    for size in THUMB_SIZES {
        let out = thumb_path(dir, hash, size);
        if out.exists() {
            continue;
        }
        let t = if img.width() > size || img.height() > size { img.thumbnail(size, size) } else { img.clone() };
        let rgb = t.to_rgb8();
        let tmp = out.with_extension("tmp");
        let mut f = std::io::BufWriter::new(std::fs::File::create(&tmp)?);
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut f, 85).encode_image(&rgb)?;
        drop(f);
        std::fs::rename(&tmp, &out)?;
    }
    Ok(())
}

#[derive(Serialize, Debug)]
pub struct ImportResult {
    pub added: Vec<i64>,
    pub skipped: Vec<String>,
}

/// Copy files into the tree and create (or reuse) their media rows; optionally link them to a person.
pub fn import(tx: &mut Tx, dir: &Path, paths: &[String], person: Option<i64>) -> R<ImportResult> {
    std::fs::create_dir_all(dir.join("media"))?;
    std::fs::create_dir_all(dir.join("thumbs"))?;
    let mut added = vec![];
    let mut skipped = vec![];
    for p in paths {
        let path = Path::new(p);
        let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.clone());
        match import_one(tx, dir, path, &name, person) {
            Ok(id) => added.push(id),
            Err(e) => skipped.push(format!("{name}: {}", e.0)),
        }
    }
    Ok(ImportResult { added, skipped })
}

fn import_one(tx: &mut Tx, dir: &Path, path: &Path, name: &str, person: Option<i64>) -> R<i64> {
    let meta = std::fs::metadata(path)?;
    if meta.is_dir() {
        return fail("folders can't be added, choose the files inside");
    }
    let ext = ext_of(path);
    if matches!(ext.as_str(), "heic" | "heif" | "avif") {
        return fail("HEIC/HEIF photos are not supported yet. Save the photo as JPEG first (Photos app: Save as).");
    }
    let image = is_image(&ext);
    if image && meta.len() > MAX_IMAGE_BYTES {
        return fail("the image is larger than 40 MB");
    }
    if meta.len() > MAX_FILE_BYTES {
        return fail("the file is larger than 512 MB");
    }
    let hash = hash_file(path)?;
    let ext = if ext == "jpeg" { "jpg".to_string() } else { ext };
    let existing: Option<i64> = tx.c().query_row("SELECT id FROM media WHERE hash = ? ORDER BY id LIMIT 1", [&hash], |r| r.get(0)).optional()?;
    let id = match existing {
        Some(id) => id,
        None => {
            let (mut w, mut h) = (None, None);
            if image {
                let img = load_image(path).map_err(|e| crate::error::AppError(format!("could not read the image ({})", e.0)))?;
                w = Some(img.width());
                h = Some(img.height());
                make_thumbs(dir, &hash, &img)?;
            }
            let dest = dir.join("media").join(file_name(&hash, &ext));
            if !dest.exists() {
                let tmp = dest.with_extension("part");
                std::fs::copy(path, &tmp)?;
                std::fs::rename(&tmp, &dest)?;
            }
            tx.insert(
                "media",
                json!({
                    "hash": hash, "file_name": name, "mime": mime_for(&ext), "size": meta.len() as i64,
                    "width": w, "height": h, "caption": Path::new(name).file_stem().map(|s| s.to_string_lossy().to_string()),
                    "created": now(),
                })
                .as_object()
                .unwrap()
                .clone(),
            )?
        }
    };
    if let Some(pid) = person {
        let linked: i64 = tx.c().query_row("SELECT count(*) FROM media_link WHERE media_id = ?1 AND person_id = ?2", (id, pid), |r| r.get(0))?;
        if linked == 0 {
            let ord: i64 = tx.c().query_row("SELECT count(*) FROM media_link WHERE person_id = ?", [pid], |r| r.get(0))?;
            tx.insert("media_link", json!({"media_id": id, "person_id": pid, "ord": ord + 1}).as_object().unwrap().clone())?;
        }
        // the first photo becomes the portrait
        let has_portrait: Option<i64> = tx.c().query_row("SELECT portrait_media FROM person WHERE id = ?", [pid], |r| r.get(0))?;
        if has_portrait.is_none() && image {
            tx.update("person", pid, json!({"portrait_media": id}).as_object().unwrap().clone())?;
        }
    }
    Ok(id)
}

/// All media with the people each is linked to, newest first.
pub fn list(c: &rusqlite::Connection) -> R<Vec<Row>> {
    let mut rows = query_rows(c, "SELECT * FROM media ORDER BY created DESC, id DESC", [])?;
    let links = query_rows(c, "SELECT id, media_id, person_id, rect FROM media_link WHERE person_id IS NOT NULL ORDER BY id", [])?;
    for r in &mut rows {
        let id = r["id"].as_i64();
        let people: Vec<serde_json::Value> = links.iter().filter(|l| l["media_id"].as_i64() == id).map(|l| json!({"link": l["id"], "person": l["person_id"], "rect": l["rect"]})).collect();
        r.insert("people".into(), serde_json::Value::Array(people));
    }
    Ok(rows)
}

/// Resolve a protocol path ("thumb/<hash>/<size>" or "file/<hash>.<ext>") to a file inside the tree.
pub fn resolve(dir: &Path, path: &str) -> Option<(PathBuf, &'static str)> {
    let path = path.trim_start_matches('/');
    let mut parts = path.splitn(3, '/');
    let kind = parts.next()?;
    let ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_hexdigit());
    match kind {
        "thumb" => {
            let hash = parts.next()?;
            let size: u32 = parts.next()?.parse().ok()?;
            if !ok(hash) || !THUMB_SIZES.contains(&size) {
                return None;
            }
            Some((thumb_path(dir, hash, size), "image/jpeg"))
        }
        "file" => {
            let name = parts.next()?;
            let (hash, ext) = name.split_once('.').unwrap_or((name, ""));
            if !ok(hash) || !ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                return None;
            }
            Some((dir.join("media").join(file_name(hash, ext)), mime_for(ext)))
        }
        _ => None,
    }
}

/// Full path of a media file (for opening it in another program).
pub fn file_path(c: &rusqlite::Connection, dir: &Path, id: i64) -> R<PathBuf> {
    let (hash, mime, name): (String, Option<String>, Option<String>) =
        c.query_row("SELECT hash, mime, file_name FROM media WHERE id = ?", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let _ = mime;
    let ext = name.as_deref().map(|n| ext_of(Path::new(n))).unwrap_or_default();
    let ext = if ext == "jpeg" { "jpg".into() } else { ext };
    Ok(dir.join("media").join(file_name(&hash, &ext)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::journal::{undo, Tx};

    fn write_png(path: &Path, w: u32, h: u32) {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x % 255) as u8, (y % 255) as u8, 90]));
        img.save(path).unwrap();
    }

    #[test]
    fn import_dedupes_thumbs_and_portrait() {
        let dir = tempfile::tempdir().unwrap();
        let src = tempfile::tempdir().unwrap();
        let a = src.path().join("granny.png");
        write_png(&a, 1600, 1200);
        let b = src.path().join("copy of granny.png");
        std::fs::copy(&a, &b).unwrap();
        let heic = src.path().join("phone.heic");
        std::fs::write(&heic, b"not really").unwrap();
        let mut c = crate::db::open_memory();
        let p = crate::family::tests::person(&mut c, "Ann", "1950");
        let mut tx = Tx::begin(&mut c, "photos").unwrap();
        let r = import(&mut tx, dir.path(), &[a.to_string_lossy().into(), b.to_string_lossy().into(), heic.to_string_lossy().into()], Some(p)).unwrap();
        tx.commit().unwrap();
        assert_eq!(r.added.len(), 2);
        assert_eq!(r.added[0], r.added[1], "same file stored once");
        assert!(r.skipped[0].contains("HEIC"), "{:?}", r.skipped);
        let row = crate::journal::read_row(&c, "media", r.added[0]).unwrap().unwrap();
        assert_eq!(row["width"], 1600);
        let hash = row["hash"].as_str().unwrap();
        assert!(dir.path().join("media").join(format!("{hash}.png")).exists());
        let t = image::open(thumb_path(dir.path(), hash, 256)).unwrap();
        assert_eq!((t.width(), t.height()), (256, 192));
        assert_eq!(crate::journal::read_row(&c, "person", p).unwrap().unwrap()["portrait_media"], r.added[0]);
        let links: i64 = c.query_row("SELECT count(*) FROM media_link", [], |r| r.get(0)).unwrap();
        assert_eq!(links, 1);
        assert_eq!(list(&c).unwrap()[0]["people"].as_array().unwrap().len(), 1);
        // protocol paths only reach the two folders
        assert!(resolve(dir.path(), &format!("thumb/{hash}/256")).unwrap().0.exists());
        assert!(resolve(dir.path(), &format!("file/{hash}.png")).unwrap().0.exists());
        assert!(resolve(dir.path(), "file/..%2F..%2Ftree.db").is_none());
        assert!(resolve(dir.path(), "thumb/abc/999").is_none());
        assert!(resolve(dir.path(), "file/../tree.db").is_none());
        undo(&mut c, None).unwrap();
        assert!(crate::journal::read_row(&c, "person", p).unwrap().unwrap()["portrait_media"].is_null());
    }
}
