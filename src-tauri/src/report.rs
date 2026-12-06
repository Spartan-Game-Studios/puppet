//! The HELP window's bug report (src/app/help.ts): the system details the
//! webview can't see, and saving the report where the user picks.
//!
//! Nothing here sends anything anywhere. The report is built in the webview,
//! shown to the user, and only leaves the machine when they paste or attach it.

use serde::Serialize;
use std::path::Path;
use std::process::Command;
use tauri::AppHandle;

#[derive(Serialize, Debug, Default)]
pub struct SystemInfo {
    pub app_version: String,
    /// "macos", "windows", "linux".
    pub os: &'static str,
    pub arch: &'static str,
    /// macOS product version, Windows `ver`, Linux kernel release.
    pub os_version: Option<String>,
    /// Linux: PRETTY_NAME from os-release (the host's, when running inside
    /// Steam's runtime container).
    pub distro: Option<String>,
    /// Linux: x11 / wayland, and the desktop (GNOME, KDE...).
    pub session: Option<String>,
    pub desktop: Option<String>,
    /// Linux: started from the AppImage.
    pub appimage: bool,
    /// Started by the Steam client.
    pub steam: bool,
    /// Linux: inside Steam's runtime container (pressure-vessel).
    pub steam_runtime: bool,
    /// Built with the demo clock.
    pub demo_build: bool,
}

/// PRETTY_NAME (or NAME) from an os-release file's text.
pub fn os_release_name(text: &str) -> Option<String> {
    let field = |key: &str| {
        text.lines()
            .find_map(|l| l.strip_prefix(key)?.strip_prefix('='))
            .map(|v| v.trim().trim_matches(|c| c == '"' || c == '\'').to_string())
            .filter(|v| !v.is_empty())
    };
    field("PRETTY_NAME").or_else(|| field("NAME"))
}

/// A plain file name ending in `.txt` (no directories, no control characters).
pub fn report_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().filter(|c| !c.is_control() && !"<>:\"|?*".contains(*c)).collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    let stem = clean.strip_suffix(".txt").unwrap_or(clean).trim();
    let stem: String = stem.chars().take(100).collect();
    format!("{}.txt", if stem.is_empty() { "vpuppet-bug-report" } else { &stem })
}

#[allow(dead_code)]
fn run(cmd: &str, args: &[&str]) -> Option<String> {
    let mut c = Command::new(cmd);
    c.args(args);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash
    }
    let out = c.output().ok().filter(|o| o.status.success())?;
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (!s.is_empty()).then_some(s)
}

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

pub fn system_info_now(app_version: String) -> SystemInfo {
    let mut s = SystemInfo {
        app_version,
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        steam: env("SteamAppId").is_some() || env("SteamGameId").is_some(),
        demo_build: cfg!(feature = "demo"),
        ..Default::default()
    };
    #[cfg(target_os = "macos")]
    {
        s.os_version = run("sw_vers", &["-productVersion"]);
    }
    #[cfg(target_os = "windows")]
    {
        s.os_version = run("cmd", &["/C", "ver"]);
    }
    #[cfg(target_os = "linux")]
    {
        s.os_version = run("uname", &["-r"]);
        // Inside Steam's container /etc is the runtime's; the host's is under /run/host.
        s.steam_runtime = Path::new("/run/host/os-release").exists() || env("PRESSURE_VESSEL_RUNTIME").is_some();
        s.distro = ["/run/host/os-release", "/etc/os-release", "/usr/lib/os-release"]
            .iter()
            .find_map(|p| std::fs::read_to_string(p).ok().as_deref().and_then(os_release_name));
        s.session = env("XDG_SESSION_TYPE");
        s.desktop = env("XDG_CURRENT_DESKTOP");
        s.appimage = env("APPIMAGE").is_some();
    }
    let _ = Path::new(""); // keep the import used on every OS
    s
}

#[tauri::command(async)]
pub fn system_info(app: AppHandle) -> SystemInfo {
    system_info_now(app.package_info().version.to_string())
}

/// Save the bug report where the user picks in the Save dialog. Returns the
/// chosen path, or None if they cancelled. The webview never names a path.
#[tauri::command(async)]
pub fn report_save(app: AppHandle, name: String, text: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(picked) = app.dialog().file().set_file_name(report_name(&name)).add_filter("Text", &["txt"]).blocking_save_file() else {
        return Ok(None);
    };
    let mut path = picked.into_path().map_err(|e| e.to_string())?;
    if path.extension().and_then(|e| e.to_str()).map(|e| !e.eq_ignore_ascii_case("txt")).unwrap_or(true) {
        path.set_extension("txt");
    }
    std::fs::write(&path, text.as_bytes()).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(Some(path.display().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_os_release() {
        let ubuntu = "NAME=\"Ubuntu\"\nVERSION_ID=\"24.04\"\nPRETTY_NAME=\"Ubuntu 24.04.1 LTS\"\n";
        assert_eq!(os_release_name(ubuntu).as_deref(), Some("Ubuntu 24.04.1 LTS"));
        assert_eq!(os_release_name("NAME=Arch Linux\nID=arch\n").as_deref(), Some("Arch Linux"));
        assert_eq!(os_release_name("PRETTY_NAME='SteamOS'\n").as_deref(), Some("SteamOS"));
        assert_eq!(os_release_name("ID=x\n"), None);
        assert_eq!(os_release_name("PRETTY_NAME=\"\"\nNAME=Fedora Linux\n").as_deref(), Some("Fedora Linux"));
    }

    #[test]
    fn report_names_stay_plain() {
        assert_eq!(report_name("vpuppet-bug-report-2026-12-05"), "vpuppet-bug-report-2026-12-05.txt");
        assert_eq!(report_name("../../etc/passwd"), "passwd.txt");
        assert_eq!(report_name("C:\\x\\a:b?.txt"), "ab.txt");
        assert_eq!(report_name(".."), "vpuppet-bug-report.txt");
        assert_eq!(report_name(""), "vpuppet-bug-report.txt");
    }

    #[test]
    fn system_info_has_the_basics() {
        let s = system_info_now("9.9.9".into());
        assert_eq!(s.app_version, "9.9.9");
        assert!(!s.os.is_empty() && !s.arch.is_empty());
    }
}
