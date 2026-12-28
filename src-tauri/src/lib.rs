// The desktop shell around App/fiddler.html. The page does all the work; this
// gives it the Fiddler folder through a handful of commands (viewer/desktop.ts
// calls them). Every path is relative to the folder the user picked, and paths
// that try to leave it are refused.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

/// The open Fiddler folder.
#[derive(Default)]
struct Root(Mutex<Option<PathBuf>>);

#[derive(Serialize)]
struct Entry {
    name: String,
    kind: &'static str,
}

fn resolve(root: &State<'_, Root>, rel: &str) -> Result<PathBuf, String> {
    let base = root.0.lock().unwrap().clone().ok_or("no folder is open")?;
    let rel = Path::new(rel);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err(format!("{} is outside the Fiddler folder", rel.display()));
    }
    Ok(base.join(rel))
}

/// Shows the system folder picker; None when it is cancelled.
#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    match app.dialog().file().set_title("Open the Fiddler folder").blocking_pick_folder() {
        Some(p) => Ok(Some(p.into_path().map_err(|e| e.to_string())?.display().to_string())),
        None => Ok(None),
    }
}

/// Makes `path` the open folder and returns its name.
#[tauri::command]
async fn open_folder(root: State<'_, Root>, path: String) -> Result<String, String> {
    let dir = PathBuf::from(&path);
    if !dir.is_dir() {
        return Err(format!("{path} is not a folder (moved or deleted?)"));
    }
    let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(path);
    *root.0.lock().unwrap() = Some(dir);
    Ok(name)
}

/// The file's modified time in ms, or None when there is no such file.
#[tauri::command]
async fn stat(root: State<'_, Root>, rel: String) -> Result<Option<f64>, String> {
    let Ok(meta) = fs::metadata(resolve(&root, &rel)?) else { return Ok(None) };
    if !meta.is_file() {
        return Ok(None);
    }
    let ms = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0.0, |d| d.as_millis() as f64);
    Ok(Some(ms))
}

/// The file's bytes, sent raw rather than as JSON so photos stay cheap.
#[tauri::command]
async fn read(root: State<'_, Root>, rel: String) -> Result<Response, String> {
    fs::read(resolve(&root, &rel)?).map(Response::new).map_err(|e| format!("{rel}: {e}"))
}

/// The folder's entries; empty when it does not exist.
#[tauri::command]
async fn list(root: State<'_, Root>, rel: String) -> Result<Vec<Entry>, String> {
    let Ok(dir) = fs::read_dir(resolve(&root, &rel)?) else { return Ok(vec![]) };
    Ok(dir
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let kind = if fs::metadata(e.path()).ok()?.is_dir() { "directory" } else { "file" };
            Some(Entry { name, kind })
        })
        .collect())
}

/// Writes through a temporary file and a rename, so a poller never sees half a file.
#[tauri::command]
async fn write(root: State<'_, Root>, rel: String, text: String) -> Result<(), String> {
    let path = resolve(&root, &rel)?;
    let err = |e: std::io::Error| format!("{rel}: {e}");
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(err)?;
    }
    let tmp = path.with_extension("fiddler-tmp");
    fs::write(&tmp, text).map_err(err)?;
    fs::rename(&tmp, &path).map_err(err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Root::default())
        .invoke_handler(tauri::generate_handler![pick_folder, open_folder, stat, read, list, write])
        .run(tauri::generate_context!())
        .expect("error while running Fiddler");
}
