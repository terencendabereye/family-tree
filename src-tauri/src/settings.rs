//! App settings (recent trees) in %USERPROFILE%\.family-tree\settings.json.
//! Kept outside AppData: Claude Desktop / MSIX redirects AppData for child processes.

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Recent {
    pub path: String,
    pub name: String,
    pub opened: i64,
}

#[derive(Serialize, Deserialize, Default)]
struct Settings {
    #[serde(default)]
    recent: Vec<Recent>,
}

fn home() -> PathBuf {
    std::env::var_os("FAMILY_TREE_HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn file() -> PathBuf {
    home().join(".family-tree").join("settings.json")
}

pub fn default_trees_dir() -> PathBuf {
    home().join("Family Trees")
}

fn load() -> Settings {
    std::fs::read_to_string(file()).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn save(s: &Settings) {
    let f = file();
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(json) = serde_json::to_string_pretty(s) {
        let tmp = f.with_extension("json.tmp");
        if std::fs::write(&tmp, json).is_ok() {
            let _ = std::fs::rename(&tmp, &f);
        }
    }
}

pub fn recent() -> Vec<Recent> {
    load().recent
}

pub fn remember(path: &str, name: &str) {
    let mut s = load();
    s.recent.retain(|r| !r.path.eq_ignore_ascii_case(path));
    s.recent.insert(0, Recent { path: path.into(), name: name.into(), opened: ft_core::family::now() });
    s.recent.truncate(12);
    save(&s);
}

pub fn forget(path: &str) {
    let mut s = load();
    s.recent.retain(|r| !r.path.eq_ignore_ascii_case(path));
    save(&s);
}
