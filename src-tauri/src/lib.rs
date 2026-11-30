mod settings;

use ft_core::{backup, db, error, family, gedcom, journal, media, poster, safe_folder_name, sample, unique_dir, DB_FILE};

use error::{fail, R};
use family::{AddRelative, PersonDetail, Problem, TreeData};
use journal::{History, Row, Tx};
use rusqlite::Connection;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::State;

struct OpenTree {
    conn: Connection,
    dir: PathBuf,
}

#[derive(Default)]
struct AppState(Mutex<Option<OpenTree>>);

#[derive(Serialize)]
struct TreeInfo {
    path: String,
    name: String,
}


impl AppState {
    fn read<T>(&self, f: impl FnOnce(&Connection) -> R<T>) -> R<T> {
        let g = self.0.lock().unwrap();
        match g.as_ref() {
            Some(t) => f(&t.conn),
            None => fail("No family tree is open."),
        }
    }

    fn write<T>(&self, label: &str, f: impl FnOnce(&mut Tx) -> R<T>) -> R<T> {
        let mut g = self.0.lock().unwrap();
        let Some(t) = g.as_mut() else { return fail("No family tree is open.") };
        let mut tx = Tx::begin(&mut t.conn, label)?;
        let out = f(&mut tx)?;
        tx.commit()?;
        Ok(out)
    }

    fn with_conn<T>(&self, f: impl FnOnce(&mut Connection) -> R<T>) -> R<T> {
        let mut g = self.0.lock().unwrap();
        match g.as_mut() {
            Some(t) => f(&mut t.conn),
            None => fail("No family tree is open."),
        }
    }
}

fn activate(state: &AppState, dir: PathBuf, conn: Connection) -> R<TreeInfo> {
    let name = db::meta_get(&conn, "name")?.unwrap_or_else(|| dir.file_name().unwrap_or_default().to_string_lossy().into());
    for sub in ["media", "thumbs", "backups"] {
        std::fs::create_dir_all(dir.join(sub))?;
    }
    let path = dir.to_string_lossy().to_string();
    settings::remember(&path, &name);
    let _ = backup::auto_backup(&conn, &dir);
    *state.0.lock().unwrap() = Some(OpenTree { conn, dir });
    Ok(TreeInfo { path, name })
}

#[tauri::command]
fn default_dir() -> String {
    settings::default_trees_dir().to_string_lossy().into()
}

#[tauri::command]
fn recent_trees() -> Vec<settings::Recent> {
    settings::recent()
        .into_iter()
        .filter(|r| Path::new(&r.path).join(DB_FILE).exists())
        .collect()
}

#[tauri::command]
fn forget_recent(path: String) {
    settings::forget(&path);
}

#[tauri::command]
fn create_tree(state: State<AppState>, parent: String, name: String) -> R<TreeInfo> {
    let folder = safe_folder_name(&name)?;
    std::fs::create_dir_all(&parent)?;
    let dir = unique_dir(Path::new(&parent), &folder);
    std::fs::create_dir_all(&dir)?;
    let conn = db::open(&dir.join(DB_FILE))?;
    db::meta_set(&conn, "name", name.trim())?;
    activate(&state, dir, conn)
}

#[tauri::command]
fn create_sample(state: State<AppState>, parent: String) -> R<TreeInfo> {
    std::fs::create_dir_all(&parent)?;
    let dir = unique_dir(Path::new(&parent), "Sample family");
    std::fs::create_dir_all(&dir)?;
    let mut conn = db::open(&dir.join(DB_FILE))?;
    sample::build(&mut conn)?;
    activate(&state, dir, conn)
}

#[derive(Serialize)]
struct ImportResult {
    tree: TreeInfo,
    report: gedcom::ImportReport,
}

/// Import a GEDCOM file into a new tree folder (named after the file) and open it.
#[tauri::command]
fn import_gedcom(state: State<AppState>, parent: String, file: String) -> R<ImportResult> {
    let src = PathBuf::from(&file);
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Imported family".into());
    let folder = safe_folder_name(&stem)?;
    std::fs::create_dir_all(&parent)?;
    let dir = unique_dir(Path::new(&parent), &folder);
    std::fs::create_dir_all(&dir)?;
    let mut conn = db::open(&dir.join(DB_FILE))?;
    let report = match gedcom::import_file(&mut conn, &dir, &src) {
        Ok(r) => r,
        Err(e) => {
            drop(conn);
            let _ = std::fs::remove_dir_all(&dir);
            return Err(e);
        }
    };
    db::meta_set(&conn, "name", &stem)?;
    let tree = activate(&state, dir, conn)?;
    Ok(ImportResult { tree, report })
}

#[tauri::command]
fn export_gedcom(state: State<AppState>, out: String, version: gedcom::Version, privacy: gedcom::Privacy) -> R<gedcom::ExportReport> {
    let g = state.0.lock().unwrap();
    let Some(t) = g.as_ref() else { return fail("No family tree is open.") };
    gedcom::export(&t.conn, &t.dir, Path::new(&out), version, privacy)
}

/// Show a file the user just saved, or the tree folder, in Explorer.
#[tauri::command]
fn reveal_path(app: tauri::AppHandle, path: String) -> R<()> {
    use tauri_plugin_opener::OpenerExt;
    let p = PathBuf::from(&path);
    if !p.exists() {
        return fail("That file no longer exists.");
    }
    if p.is_dir() {
        app.opener().open_path(path, None::<&str>)?;
    } else {
        app.opener().reveal_item_in_dir(&p)?;
    }
    Ok(())
}

#[tauri::command]
fn export_poster(svg: String, out: String, options: poster::PosterOptions) -> R<poster::PosterReport> {
    poster::export(&svg, Path::new(&out), &options)
}

#[tauri::command]
fn backup_tree(state: State<AppState>, out: String) -> R<usize> {
    let g = state.0.lock().unwrap();
    let Some(t) = g.as_ref() else { return fail("No family tree is open.") };
    backup::backup(&t.conn, &t.dir, Path::new(&out))
}

/// Restore a backup into a new folder next to the others and open it (never overwrites a tree).
#[tauri::command]
fn restore_backup(state: State<AppState>, file: String, parent: String) -> R<TreeInfo> {
    let src = PathBuf::from(&file);
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Restored".into());
    let dir = unique_dir(Path::new(&parent), &safe_folder_name(&format!("{stem} (restored)"))?);
    if let Err(e) = backup::restore(&src, &dir) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(e);
    }
    let conn = db::open(&dir.join(DB_FILE))?;
    activate(&state, dir, conn)
}

#[tauri::command]
fn open_tree(state: State<AppState>, path: String) -> R<TreeInfo> {
    let mut dir = PathBuf::from(&path);
    if dir.file_name().map(|n| n == DB_FILE).unwrap_or(false) {
        dir.pop();
    }
    if !dir.join(DB_FILE).exists() {
        return fail(format!("There is no family tree in {}.", dir.display()));
    }
    let conn = db::open(&dir.join(DB_FILE))?;
    activate(&state, dir, conn)
}

#[tauri::command]
fn close_tree(state: State<AppState>) {
    *state.0.lock().unwrap() = None;
}

#[tauri::command]
fn rename_tree(state: State<AppState>, name: String) -> R<()> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return fail("Please give the family tree a name.");
    }
    let path = state.with_conn(|c| {
        db::meta_set(c, "name", &name)?;
        Ok(())
    });
    path?;
    let g = state.0.lock().unwrap();
    if let Some(t) = g.as_ref() {
        settings::remember(&t.dir.to_string_lossy(), &name);
    }
    Ok(())
}

#[tauri::command]
fn tree_data(state: State<AppState>) -> R<TreeData> {
    state.read(family::tree_data)
}

#[tauri::command]
fn person_detail(state: State<AppState>, id: i64) -> R<PersonDetail> {
    state.read(|c| family::person_detail(c, id))
}

#[tauri::command]
fn add_person(state: State<AppState>, row: Row) -> R<i64> {
    state.write("Add person", |tx| {
        let id = family::add_person(tx, row)?;
        tx.set_label(&format!("Add {}", family::display_name(tx.c(), id)?));
        Ok(id)
    })
}

#[tauri::command]
fn update_person(state: State<AppState>, id: i64, row: Row) -> R<()> {
    state.write("Edit person", |tx| {
        tx.set_label(&format!("Edit {}", family::display_name(tx.c(), id)?));
        family::update_person(tx, id, row)
    })
}

#[tauri::command]
fn delete_person(state: State<AppState>, id: i64) -> R<()> {
    state.write("Delete person", |tx| {
        tx.set_label(&format!("Delete {}", family::display_name(tx.c(), id)?));
        family::delete_person(tx, id)
    })
}

#[tauri::command]
fn add_relative(state: State<AppState>, req: AddRelative) -> R<i64> {
    state.write("Add relative", |tx| family::add_relative(tx, req))
}

#[tauri::command]
fn add_partnership(state: State<AppState>, a: Option<i64>, b: Option<i64>, row: Option<Row>) -> R<i64> {
    state.write("Add partnership", |tx| family::add_partnership(tx, a, b, row.unwrap_or_default()))
}

#[tauri::command]
fn update_partnership(state: State<AppState>, id: i64, row: Row) -> R<()> {
    state.write("Edit partnership", |tx| family::update_partnership(tx, id, row))
}

#[tauri::command]
fn delete_partnership(state: State<AppState>, id: i64) -> R<()> {
    state.write("Remove partnership", |tx| family::delete_partnership(tx, id))
}

#[tauri::command]
fn add_parent_link(state: State<AppState>, parent: i64, child: i64, kind: String, partnership: Option<i64>) -> R<i64> {
    state.write("Link parent", |tx| {
        tx.set_label(&format!(
            "Make {} a parent of {}",
            family::display_name(tx.c(), parent)?,
            family::display_name(tx.c(), child)?
        ));
        family::add_parent_link(tx, parent, child, &kind, partnership)
    })
}

#[tauri::command]
fn update_parent_link(state: State<AppState>, id: i64, row: Row) -> R<()> {
    state.write("Edit parent link", |tx| family::update_parent_link(tx, id, row))
}

#[tauri::command]
fn delete_parent_link(state: State<AppState>, id: i64) -> R<()> {
    state.write("Remove parent link", |tx| tx.delete("parent_child", id))
}

#[tauri::command]
fn add_row(state: State<AppState>, table: String, row: Row, label: Option<String>) -> R<i64> {
    state.write(label.as_deref().unwrap_or("Add details"), |tx| family::add_row(tx, &table, row))
}

#[tauri::command]
fn update_row(state: State<AppState>, table: String, id: i64, row: Row, label: Option<String>) -> R<()> {
    state.write(label.as_deref().unwrap_or("Edit details"), |tx| family::update_row(tx, &table, id, row))
}

#[tauri::command]
fn delete_row(state: State<AppState>, table: String, id: i64, label: Option<String>) -> R<()> {
    state.write(label.as_deref().unwrap_or("Remove details"), |tx| family::delete_row(tx, &table, id))
}

#[tauri::command]
fn set_custom_value(state: State<AppState>, field: i64, person: i64, value: Option<String>) -> R<()> {
    state.write("Edit custom field", |tx| family::set_custom_value(tx, field, person, value))
}

#[tauri::command]
fn places(state: State<AppState>) -> R<Vec<String>> {
    state.read(family::places)
}

#[tauri::command]
fn custom_fields(state: State<AppState>) -> R<Vec<Row>> {
    state.read(|c| journal::query_rows(c, "SELECT * FROM custom_field ORDER BY ord, id", []))
}

#[tauri::command]
fn import_media(state: State<AppState>, paths: Vec<String>, person: Option<i64>) -> R<media::ImportResult> {
    let mut g = state.0.lock().unwrap();
    let Some(t) = g.as_mut() else { return fail("No family tree is open.") };
    let dir = t.dir.clone();
    let mut tx = Tx::begin(&mut t.conn, "Add photos")?;
    let n = paths.len();
    tx.set_label(&if n == 1 { "Add a photo or document".to_string() } else { format!("Add {n} photos or documents") });
    let r = media::import(&mut tx, &dir, &paths, person)?;
    tx.commit()?;
    Ok(r)
}

#[tauri::command]
fn media_list(state: State<AppState>) -> R<Vec<Row>> {
    state.read(media::list)
}

#[tauri::command]
fn media_file(state: State<AppState>, id: i64) -> R<String> {
    let g = state.0.lock().unwrap();
    let Some(t) = g.as_ref() else { return fail("No family tree is open.") };
    Ok(media::file_path(&t.conn, &t.dir, id)?.to_string_lossy().to_string())
}

/// Open a media file (or, with `reveal`, its folder) in Windows.
#[tauri::command]
fn open_media(app: tauri::AppHandle, state: State<AppState>, id: i64, reveal: Option<bool>) -> R<()> {
    use tauri_plugin_opener::OpenerExt;
    let path = {
        let g = state.0.lock().unwrap();
        let Some(t) = g.as_ref() else { return fail("No family tree is open.") };
        media::file_path(&t.conn, &t.dir, id)?
    };
    if reveal.unwrap_or(false) {
        app.opener().reveal_item_in_dir(&path)?;
    } else {
        app.opener().open_path(path.to_string_lossy(), None::<&str>)?;
    }
    Ok(())
}

#[tauri::command]
fn tree_folder(state: State<AppState>) -> R<String> {
    let g = state.0.lock().unwrap();
    let Some(t) = g.as_ref() else { return fail("No family tree is open.") };
    Ok(t.dir.to_string_lossy().to_string())
}

/// Serves thumbnails and media files of the open tree to the window (ftmedia:).
fn serve_media(app: &tauri::AppHandle, path: &str) -> tauri::http::Response<Vec<u8>> {
    use tauri::Manager;
    let not_found = || tauri::http::Response::builder().status(404).body(Vec::new()).unwrap();
    let state = app.state::<AppState>();
    let dir = match state.0.lock().unwrap().as_ref() {
        Some(t) => t.dir.clone(),
        None => return not_found(),
    };
    let Some((file, mime)) = media::resolve(&dir, path) else { return not_found() };
    if !file.exists() && path.trim_start_matches('/').starts_with("thumb/") {
        // thumbnails are made on import; make missing ones (imported trees, deleted cache) on demand
        let hash = path.trim_start_matches('/').split('/').nth(1).unwrap_or_default();
        if let Ok(rd) = std::fs::read_dir(dir.join("media")) {
            if let Some(orig) = rd.flatten().map(|e| e.path()).find(|p| p.file_stem().map(|s| s == hash).unwrap_or(false)) {
                if let Ok(img) = media::load_image(&orig) {
                    let _ = media::make_thumbs(&dir, hash, &img);
                }
            }
        }
    }
    match std::fs::read(&file) {
        Ok(bytes) => tauri::http::Response::builder()
            .header("Content-Type", mime)
            .header("Cache-Control", "max-age=31536000, immutable")
            .header("Access-Control-Allow-Origin", "*")
            .body(bytes)
            .unwrap(),
        Err(_) => not_found(),
    }
}

#[tauri::command]
fn undo(state: State<AppState>) -> R<Option<String>> {
    state.with_conn(|c| journal::undo(c, None))
}

#[tauri::command]
fn redo(state: State<AppState>) -> R<Option<String>> {
    state.with_conn(|c| journal::redo(c, None))
}

#[tauri::command]
fn history(state: State<AppState>) -> R<History> {
    state.read(|c| journal::history(c, None))
}

#[tauri::command]
fn search(state: State<AppState>, q: String) -> R<Vec<i64>> {
    state.read(|c| family::search(c, &q))
}

#[tauri::command]
fn check_data(state: State<AppState>) -> R<Vec<Problem>> {
    state.read(family::check_data)
}

/// Apply the theme to the native window: title bar, WebView colour scheme and Mica follow it.
#[tauri::command]
fn set_app_theme(window: tauri::WebviewWindow, mode: String) -> Result<(), String> {
    let theme = match mode.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    window.set_theme(theme).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        let dark = match mode.as_str() {
            "light" => Some(false),
            "dark" => Some(true),
            _ => None,
        };
        let _ = window_vibrancy::apply_mica(&window, dark);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_uri_scheme_protocol("ftmedia", |ctx, req| serve_media(ctx.app_handle(), req.uri().path()))
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            default_dir,
            recent_trees,
            forget_recent,
            create_tree,
            create_sample,
            open_tree,
            import_gedcom,
            export_gedcom,
            export_poster,
            reveal_path,
            backup_tree,
            restore_backup,
            close_tree,
            rename_tree,
            tree_data,
            person_detail,
            add_person,
            update_person,
            delete_person,
            add_relative,
            add_partnership,
            update_partnership,
            delete_partnership,
            add_parent_link,
            update_parent_link,
            delete_parent_link,
            add_row,
            update_row,
            delete_row,
            set_custom_value,
            places,
            custom_fields,
            import_media,
            media_list,
            media_file,
            open_media,
            tree_folder,
            undo,
            redo,
            history,
            search,
            check_data,
            set_app_theme,
        ])
        .setup(|app| {
            #[cfg(target_os = "windows")]
            {
                use tauri::Manager;
                let window = app.get_webview_window("main").unwrap();
                let _ = window_vibrancy::apply_mica(&window, None);
            }
            let _ = app;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
