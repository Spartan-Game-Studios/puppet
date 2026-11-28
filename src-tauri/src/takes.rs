//! Mocap takes: what RECORD captured, one source per stream, kept raw so the
//! studio can re-mix and re-bake a take later (src/mocap/).
//!
//! ```text
//! <appData>/takes/<id>/take.json      meta (name, duration, avatar, sources...), written atomically
//! <appData>/takes/<id>/webcam.jsonl   tracking results, one JSON object per line
//! <appData>/takes/<id>/vmc.jsonl      VMC frames in the capture format (scripts/fixtures/)
//! <appData>/takes/<id>/events.jsonl   expressions, emotes, calibration
//! ```
//!
//! Same rules as the clip store (clips.rs): every path is built here from a
//! validated id (64 lower-case hex characters, random rather than a content
//! hash, since a take grows while it records) and a stream name from a fixed
//! list; entries that are symlinks are refused.
//!
//! `PUPPET_TAKES_DIR` (or `PUPPET_SETTINGS_DIR`, as `<dir>/takes`) moves the
//! store for tests.

use crate::library::{valid_id, write_atomic};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const STREAMS: [&str; 3] = ["webcam", "vmc", "events"];
const META: &str = "take.json";

/// A new random id (the same shape as the content-hash ids elsewhere).
pub fn new_id() -> Result<String, String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| e.to_string())?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// The directory of one take, or an error for anything that is not an id or is a symlink.
pub fn entry_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err(format!("not a take id: {id:?}"));
    }
    let dir = root.join(id);
    if std::fs::symlink_metadata(&dir).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("take entry is a symlink".into());
    }
    Ok(dir)
}

/// `<root>/<id>/<stream>.jsonl`, or `take.json` for the stream name "take".
pub fn stream_file(root: &Path, id: &str, stream: &str) -> Result<PathBuf, String> {
    let name = if stream == "take" {
        META.to_string()
    } else if STREAMS.contains(&stream) {
        format!("{stream}.jsonl")
    } else {
        return Err(format!("not a take stream: {stream:?}"));
    };
    let p = entry_dir(root, id)?.join(name);
    if std::fs::symlink_metadata(&p).map(|m| m.file_type().is_symlink()).unwrap_or(false) {
        return Err("take file is a symlink".into());
    }
    Ok(p)
}

/// Make a new take with its meta; returns the id.
pub fn create(root: &Path, meta: &str) -> Result<String, String> {
    let id = new_id()?;
    let dir = entry_dir(root, &id)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(META), meta.as_bytes())?;
    Ok(id)
}

/// Append lines to a stream (the webview batches them). `text` must end with a newline.
pub fn append(root: &Path, id: &str, stream: &str, text: &str) -> Result<(), String> {
    if stream == "take" {
        return Err("the meta is replaced, not appended to".into());
    }
    let dir = entry_dir(root, id)?;
    if !dir.is_dir() {
        return Err(format!("no take {id}"));
    }
    let p = stream_file(root, id, stream)?;
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&p).map_err(|e| e.to_string())?;
    f.write_all(text.as_bytes()).map_err(|e| e.to_string())
}

pub fn write_meta(root: &Path, id: &str, meta: &str) -> Result<(), String> {
    let dir = entry_dir(root, id)?;
    if !dir.is_dir() {
        return Err(format!("no take {id}"));
    }
    write_atomic(&stream_file(root, id, "take")?, meta.as_bytes())
}

/// A stream's text; an empty string for a stream that was never written.
pub fn read(root: &Path, id: &str, stream: &str) -> Result<String, String> {
    match std::fs::read_to_string(stream_file(root, id, stream)?) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && stream != "take" => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

/// Every take's meta, newest first by directory mtime. Unreadable entries are skipped.
pub fn list(root: &Path) -> Result<Vec<String>, String> {
    let rd = match std::fs::read_dir(root) {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut out: Vec<(std::time::SystemTime, String)> = vec![];
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if !valid_id(&name) {
            continue;
        }
        let Ok(meta) = read(root, &name, "take") else { continue };
        let mtime = e.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
        out.push((mtime, meta));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(out.into_iter().map(|(_, m)| m).collect())
}

/// Delete one take (VPuppet's own files only; a symlinked entry is unlinked, never followed).
pub fn remove(root: &Path, id: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err(format!("not a take id: {id:?}"));
    }
    let dir = root.join(id);
    match std::fs::symlink_metadata(&dir) {
        Ok(m) if m.file_type().is_symlink() => std::fs::remove_file(&dir).map_err(|e| e.to_string()),
        Ok(_) => std::fs::remove_dir_all(&dir).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ---------------------------------------------------------------- Tauri commands

pub fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = if let Some(d) = std::env::var_os("PUPPET_TAKES_DIR") {
        PathBuf::from(d)
    } else if let Some(d) = std::env::var_os("PUPPET_SETTINGS_DIR") {
        PathBuf::from(d).join("takes")
    } else {
        app.path().app_data_dir().map_err(|e| e.to_string())?.join("takes")
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[tauri::command]
pub fn takes_location(app: AppHandle) -> Result<String, String> {
    Ok(root(&app)?.display().to_string())
}

#[tauri::command(async)]
pub fn take_create(app: AppHandle, meta: String) -> Result<String, String> {
    create(&root(&app)?, &meta)
}

#[tauri::command(async)]
pub fn take_append(app: AppHandle, id: String, stream: String, text: String) -> Result<(), String> {
    append(&root(&app)?, &id, &stream, &text)
}

#[tauri::command(async)]
pub fn take_write_meta(app: AppHandle, id: String, meta: String) -> Result<(), String> {
    write_meta(&root(&app)?, &id, &meta)
}

#[tauri::command(async)]
pub fn take_read(app: AppHandle, id: String, stream: String) -> Result<String, String> {
    read(&root(&app)?, &id, &stream)
}

#[tauri::command(async)]
pub fn takes_list(app: AppHandle) -> Result<Vec<String>, String> {
    list(&root(&app)?)
}

#[tauri::command(async)]
pub fn take_delete(app: AppHandle, id: String) -> Result<(), String> {
    remove(&root(&app)?, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("puppet-takes-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn paths_stay_inside_the_store() {
        let root = Path::new("/takes");
        let id = new_id().unwrap();
        assert!(valid_id(&id));
        assert_ne!(id, new_id().unwrap());
        assert_eq!(stream_file(root, &id, "vmc").unwrap(), root.join(&id).join("vmc.jsonl"));
        assert_eq!(stream_file(root, &id, "take").unwrap(), root.join(&id).join("take.json"));
        for s in ["", "../vmc", "vmc.jsonl", "audio", "WEBCAM", "take.json"] {
            assert!(stream_file(root, &id, s).is_err(), "{s:?} accepted");
        }
        for bad in ["..", "../etc", "/etc/passwd", &id[..63], &id.to_uppercase()] {
            assert!(entry_dir(root, bad).is_err(), "{bad:?} accepted");
        }
    }

    #[test]
    fn create_append_read_list_remove() {
        let d = scratch("roundtrip");
        let root = d.join("takes");
        assert_eq!(list(&root).unwrap(), Vec::<String>::new());
        let id = create(&root, "{\"name\":\"a\"}").unwrap();
        append(&root, &id, "vmc", "{\"t\":0}\n").unwrap();
        append(&root, &id, "vmc", "{\"t\":0.1}\n").unwrap();
        assert_eq!(read(&root, &id, "vmc").unwrap(), "{\"t\":0}\n{\"t\":0.1}\n");
        assert_eq!(read(&root, &id, "webcam").unwrap(), "", "an unwritten stream reads empty");
        assert!(append(&root, &id, "take", "x").is_err());
        write_meta(&root, &id, "{\"name\":\"b\"}").unwrap();
        assert_eq!(list(&root).unwrap(), vec!["{\"name\":\"b\"}".to_string()]);

        let missing = new_id().unwrap();
        assert!(append(&root, &missing, "vmc", "x\n").is_err(), "appending never creates a take");
        assert!(write_meta(&root, &missing, "{}").is_err());

        std::fs::create_dir_all(root.join("not-a-take")).unwrap();
        assert_eq!(list(&root).unwrap().len(), 1, "foreign folders are skipped");

        remove(&root, &id).unwrap();
        assert!(!root.join(&id).exists());
        remove(&root, &id).unwrap();
        assert!(remove(&root, "..").is_err());
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_refused() {
        let d = scratch("symlink");
        let root = d.join("takes");
        std::fs::create_dir_all(&root).unwrap();
        let outside = d.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        let id = new_id().unwrap();
        std::os::unix::fs::symlink(&outside, root.join(&id)).unwrap();
        assert!(append(&root, &id, "vmc", "x\n").is_err());
        assert!(read(&root, &id, "vmc").is_err());
        remove(&root, &id).unwrap();
        assert!(outside.is_dir(), "the link's target must survive");

        let real = create(&root, "{}").unwrap();
        let target = outside.join("secret.jsonl");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, root.join(&real).join("vmc.jsonl")).unwrap();
        assert!(append(&root, &real, "vmc", "x\n").is_err());
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        std::fs::remove_dir_all(&d).unwrap();
    }
}
