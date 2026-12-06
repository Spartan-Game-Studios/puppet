//! Imported rigs for the mocap studio: VPuppet's own copies of the user's FBX / GLB characters, which baked takes are retargeted onto and exported with (src/mocap/rigs.ts).
//!
//! ```text
//! <appData>/rigs/rigs.json            index (names, bone maps, offsets), written atomically
//! <appData>/rigs/<sha256>/rig.fbx     the copied file (or rig.glb)
//! ```
//!
//! Same rules as the clip store (clips.rs): every path the frontend can
//! reach is built here from a validated id (the file's SHA-256, 64 lower-case
//! hex characters) and an extension from a fixed list, entries that are
//! symlinks are refused, and the import source path is only ever read.
//!
//! Exports made without a dialog (MCP `studio_export`) go to
//! `<appData>/exports/<name>.glb`, the name reduced to a plain file name.
//!
//! `PUPPET_RIGS_DIR` (or `PUPPET_SETTINGS_DIR`, as `<dir>/rigs`) moves the
//! store for tests.

use crate::library::{valid_id, write_atomic};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const EXTS: [&str; 2] = ["fbx", "glb"];
const INDEX: &str = "rigs.json";

/// The directory of one entry, or an error for anything that is not an id.
pub fn entry_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err(format!("not a rig id: {id:?}"));
    }
    let dir = root.join(id);
    if std::fs::symlink_metadata(&dir).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("rig entry is a symlink".into());
    }
    Ok(dir)
}

/// `<root>/<id>/rig.<ext>`; `ext` must be one of [`EXTS`].
pub fn entry_file(root: &Path, id: &str, ext: &str) -> Result<PathBuf, String> {
    if !EXTS.contains(&ext) {
        return Err(format!("not a rig type: {ext:?}"));
    }
    Ok(entry_dir(root, id)?.join(format!("rig.{ext}")))
}

/// Copy an external file into an entry (temp + rename). Returns false when
/// the entry already has the file (dedup by hash: nothing copied).
pub fn import_copy(root: &Path, src: &Path, id: &str, ext: &str) -> Result<bool, String> {
    let dest = entry_file(root, id, ext)?;
    if dest.is_file() {
        return Ok(false);
    }
    let dir = entry_dir(root, id)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let tmp = dir.join(format!(".rig.{ext}.{}.tmp", std::process::id()));
    std::fs::copy(src, &tmp).map_err(|e| format!("{}: {e}", src.display()))?;
    std::fs::rename(&tmp, &dest).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })?;
    Ok(true)
}

/// Delete one entry's directory (VPuppet's copy only; never follows a symlink out).
pub fn remove(root: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err(format!("not a rig id: {id:?}"));
    }
    let dir = root.join(id);
    match std::fs::symlink_metadata(&dir) {
        Ok(m) if m.file_type().is_symlink() => std::fs::remove_file(&dir).map_err(|e| e.to_string()),
        Ok(_) => std::fs::remove_dir_all(&dir).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

pub fn load_index(root: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(root.join(INDEX)) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn save_index(root: &Path, json: &str) -> Result<(), String> {
    write_atomic(&root.join(INDEX), json.as_bytes())
}

// ---------------------------------------------------------------- Tauri commands

pub fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = if let Some(d) = std::env::var_os("PUPPET_RIGS_DIR") {
        PathBuf::from(d)
    } else if let Some(d) = std::env::var_os("PUPPET_SETTINGS_DIR") {
        PathBuf::from(d).join("rigs")
    } else {
        app.path().app_data_dir().map_err(|e| e.to_string())?.join("rigs")
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
pub fn rigs_location(app: AppHandle) -> Result<String, String> {
    Ok(root(&app)?.display().to_string())
}

/// Copy the user's file into the store. `id` is the SHA-256 the frontend
/// computed from the same bytes it parsed.
#[tauri::command(async)]
pub fn rigs_import_path(app: AppHandle, path: String, id: String, ext: String) -> Result<bool, String> {
    import_copy(&root(&app)?, Path::new(&path), &id, &ext)
}

/// Raw binary body; headers `x-id` and `x-ext` name the destination.
#[tauri::command(async)]
pub fn rigs_write(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("rigs_write expects a binary body".into());
    };
    let h = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let path = entry_file(&root(&app)?, &h("x-id"), &h("x-ext"))?;
    write_atomic(&path, body)
}

#[tauri::command(async)]
pub fn rigs_read(app: AppHandle, id: String, ext: String) -> Result<tauri::ipc::Response, String> {
    let p = entry_file(&root(&app)?, &id, &ext)?;
    std::fs::read(&p).map(tauri::ipc::Response::new).map_err(|e| format!("rig.{ext}: {e}"))
}

#[tauri::command(async)]
pub fn rigs_delete(app: AppHandle, id: String) -> Result<(), String> {
    remove(&root(&app)?, &id)
}

#[tauri::command(async)]
pub fn rigs_index_load(app: AppHandle) -> Result<Option<String>, String> {
    load_index(&root(&app)?)
}

#[tauri::command(async)]
pub fn rigs_index_save(app: AppHandle, json: String) -> Result<(), String> {
    save_index(&root(&app)?, &json)
}

/// Save an exported animation (a GLB from the mocap studio) where the user
/// picks in the system Save dialog. The webview never names a path: Rust
/// asks, then writes there. Header `x-name` suggests a file name. Returns the
/// chosen path, or None if the user cancelled.
#[tauri::command(async)]
pub fn mocap_save_glb(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("mocap_save_glb expects a binary body".into());
    };
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("animation.glb");
    // A file name only, never a path.
    let name: String = name.rsplit(['/', '\\']).next().unwrap_or("animation.glb").chars().filter(|c| !c.is_control()).collect();
    let Some(picked) = app.dialog().file().set_file_name(&name).add_filter("glTF binary", &["glb"]).blocking_save_file() else {
        return Ok(None);
    };
    let mut path = picked.into_path().map_err(|e| e.to_string())?;
    if path.extension().and_then(|e| e.to_str()).map(|e| !e.eq_ignore_ascii_case("glb")).unwrap_or(true) {
        path.set_extension("glb");
    }
    write_atomic(&path, body)?;
    Ok(Some(path.display().to_string()))
}

/// A file name for an export: no directories, no control or reserved characters, `.glb` on the end.
pub fn export_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    let stem = clean.strip_suffix(".glb").or_else(|| clean.strip_suffix(".GLB")).unwrap_or(clean);
    let stem: String = stem.chars().take(120).collect();
    format!("{}.glb", if stem.trim().is_empty() { "animation" } else { stem.trim() })
}

/// Write `body` as `<dir>/<name>.glb`, or `<name> (2).glb` and so on when that
/// is taken: an agent exporting variants of one take keeps every one. Returns the path.
pub fn write_export(dir: &Path, name: &str, body: &[u8]) -> Result<PathBuf, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let file = export_name(name);
    let stem = file.strip_suffix(".glb").unwrap_or(&file);
    let path = (1..=999)
        .map(|n| dir.join(if n == 1 { file.clone() } else { format!("{stem} ({n}).glb") }))
        // symlink_metadata: a dangling symlink counts as taken too.
        .find(|p| std::fs::symlink_metadata(p).is_err())
        .ok_or("too many exports with this name")?;
    write_atomic(&path, body)?;
    Ok(path)
}

/// Save an exported animation without asking (for agents, which can't answer
/// a Save dialog): `<appData>/exports/<x-name>.glb`. Returns the path.
#[tauri::command(async)]
pub fn mocap_write_export(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(body) = request.body() else {
        return Err("mocap_write_export expects a binary body".into());
    };
    let name = request.headers().get("x-name").and_then(|v| v.to_str().ok()).unwrap_or("animation.glb");
    let dir = root(&app)?.parent().map(|p| p.join("exports")).ok_or("no data folder")?;
    Ok(write_export(&dir, name, body)?.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("puppet-rigs-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn paths_stay_inside_the_store() {
        let root = Path::new("/rigs");
        assert_eq!(entry_file(root, ID, "fbx").unwrap(), root.join(ID).join("rig.fbx"));
        assert_eq!(entry_file(root, ID, "glb").unwrap(), root.join(ID).join("rig.glb"));
        for ext in ["", "vrm", "../fbx", "fbx/../../x", "FBX", "gltf", "json"] {
            assert!(entry_file(root, ID, ext).is_err(), "{ext:?} accepted");
        }
        for id in ["..", "../etc", "/etc/passwd", &ID[..63], &ID.to_uppercase()] {
            assert!(entry_dir(root, id).is_err(), "{id:?} accepted");
        }
    }

    #[test]
    fn import_dedups_reads_back_and_removes() {
        let d = scratch("import");
        let root = d.join("rigs");
        let src = d.join("Wave.fbx");
        std::fs::write(&src, b"Kaydara FBX Binary").unwrap();
        assert!(import_copy(&root, &src, ID, "fbx").unwrap());
        assert!(!import_copy(&root, &src, ID, "fbx").unwrap());
        assert_eq!(std::fs::read(entry_file(&root, ID, "fbx").unwrap()).unwrap(), b"Kaydara FBX Binary");
        assert!(import_copy(&root, &src, "../escape", "fbx").is_err());
        assert!(import_copy(&root, &src, ID, "exe").is_err());

        assert_eq!(load_index(&root).unwrap(), None);
        save_index(&root, "{\"rigs\":[]}").unwrap();
        assert_eq!(load_index(&root).unwrap().as_deref(), Some("{\"rigs\":[]}"));

        remove(&root, ID).unwrap();
        assert!(!root.join(ID).exists());
        assert!(src.is_file(), "the original must never be touched");
        remove(&root, ID).unwrap();
        assert!(remove(&root, "..").is_err());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn exports_stay_in_their_folder() {
        assert_eq!(export_name("Sit - Mannequin"), "Sit - Mannequin.glb");
        assert_eq!(export_name("Sit.glb"), "Sit.glb");
        assert_eq!(export_name("../../etc/passwd"), "passwd.glb");
        assert_eq!(export_name("C:\\x\\Walk"), "Walk.glb");
        assert_eq!(export_name("a:b*c?"), "a_b_c_.glb");
        assert_eq!(export_name(".."), "animation.glb");
        assert_eq!(export_name(""), "animation.glb");
        let d = scratch("export");
        let p = write_export(&d.join("exports"), "../Walk", b"glTF").unwrap();
        assert_eq!(p, d.join("exports").join("Walk.glb"));
        assert_eq!(std::fs::read(&p).unwrap(), b"glTF");
        // A second export of the same name keeps the first.
        let p2 = write_export(&d.join("exports"), "Walk", b"glTF2").unwrap();
        assert_eq!(p2, d.join("exports").join("Walk (2).glb"));
        assert_eq!(std::fs::read(&p).unwrap(), b"glTF");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_entries_are_refused() {
        let d = scratch("symlink");
        let root = d.join("rigs");
        let outside = d.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep.txt"), b"keep").unwrap();
        std::fs::create_dir_all(&root).unwrap();
        std::os::unix::fs::symlink(&outside, root.join(ID)).unwrap();
        assert!(entry_file(&root, ID, "fbx").is_err());
        assert!(import_copy(&root, &outside.join("keep.txt"), ID, "glb").is_err());
        remove(&root, ID).unwrap();
        assert!(outside.join("keep.txt").is_file());
        std::fs::remove_dir_all(&d).unwrap();
    }
}
