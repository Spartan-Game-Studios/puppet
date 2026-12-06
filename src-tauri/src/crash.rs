//! Crash reports (Sentry) for the native side: Rust panics.
//!
//! - Only in builds made with `SENTRY_DSN` set (CI secret); other builds have
//!   no DSN and this does nothing.
//! - Only when the user has SEND CRASH REPORTS on (HELP window). The webview
//!   reads the setting and calls `crash_reports_configure` at start and on
//!   every change, like `mcp_configure`; until then nothing is sent.
//! - No personal data: no IP or user, the machine's host name is dropped, and
//!   user names are taken out of file paths before sending.

use std::sync::Mutex;

/// The DSN this build reports to (`SENTRY_DSN` at build time), if any.
pub const DSN: Option<&str> = option_env!("SENTRY_DSN");

#[derive(Default)]
pub struct CrashState(Mutex<Option<sentry::ClientInitGuard>>);

/// `/Users/x/`, `/home/x/`, `C:\Users\x\` -> `~/`.
pub fn scrub(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    'outer: while !rest.is_empty() {
        for prefix in ["/Users/", "/home/", "C:\\Users\\", "C:/Users/"] {
            if let Some(after) = rest.strip_prefix(prefix) {
                let end = after.find(['/', '\\', ' ', '"', '\'', '\n']).unwrap_or(after.len());
                out.push('~');
                rest = &after[end..];
                continue 'outer;
            }
        }
        let mut chars = rest.chars();
        out.push(chars.next().unwrap());
        rest = chars.as_str();
    }
    out
}

fn scrub_event(mut e: sentry::protocol::Event<'static>) -> Option<sentry::protocol::Event<'static>> {
    e.server_name = None;
    // A placeholder IP: without one Sentry looks up the sender's IP and keeps the
    // city, even with IP storage off. 0.0.0.0 resolves to nowhere.
    e.user = Some(sentry::User {
        ip_address: Some(sentry::protocol::IpAddress::Exact(std::net::Ipv4Addr::UNSPECIFIED.into())),
        ..Default::default()
    });
    if let Some(m) = e.message.as_mut() {
        *m = scrub(m);
    }
    for ex in e.exception.values.iter_mut() {
        if let Some(v) = ex.value.as_mut() {
            *v = scrub(v);
        }
        if let Some(st) = ex.stacktrace.as_mut() {
            for f in st.frames.iter_mut() {
                if let Some(p) = f.abs_path.as_mut() {
                    *p = scrub(p);
                }
                if let Some(p) = f.filename.as_mut() {
                    *p = scrub(p);
                }
            }
        }
    }
    for b in e.breadcrumbs.values.iter_mut() {
        if let Some(m) = b.message.as_mut() {
            *m = scrub(m);
        }
    }
    Some(e)
}

/// Turn native crash reports on or off. Returns whether they are on (false
/// when this build has no DSN).
#[tauri::command]
pub fn crash_reports_configure(
    app: tauri::AppHandle,
    state: tauri::State<'_, CrashState>,
    enabled: bool,
    environment: String,
) -> bool {
    let mut guard = state.0.lock().unwrap_or_else(|p| p.into_inner());
    let Some(dsn) = DSN.filter(|d| !d.is_empty()) else {
        return false;
    };
    if !enabled {
        // Dropping the guard flushes and closes the client.
        *guard = None;
        return false;
    }
    if guard.is_none() {
        let mut o = sentry::ClientOptions::default();
        o.release = Some(format!("vpuppet@{}", app.package_info().version).into());
        o.environment = Some(environment.into());
        o.send_default_pii = false;
        o.attach_stacktrace = true;
        o.before_send = Some(std::sync::Arc::new(scrub_event));
        *guard = Some(sentry::init((dsn, o)));
    }
    guard.as_ref().map(|g| g.is_enabled()).unwrap_or(false)
}

/// Whether this build can send crash reports at all (has a DSN).
#[tauri::command]
pub fn crash_reports_available() -> bool {
    DSN.is_some_and(|d| !d.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_user_names() {
        assert_eq!(scrub("/Users/alice/Library/x.vrm"), "~/Library/x.vrm");
        assert_eq!(scrub("open /home/bob/.config/a failed"), "open ~/.config/a failed");
        assert_eq!(scrub("C:\\Users\\Carol\\AppData\\x"), "~\\AppData\\x");
        assert_eq!(scrub("/usr/lib/x"), "/usr/lib/x");
        assert_eq!(scrub("ünïcode /home/d"), "ünïcode ~");
    }

    #[test]
    fn events_lose_host_and_user() {
        let mut e = sentry::protocol::Event::default();
        e.server_name = Some("alices-macbook".into());
        e.message = Some("panic at /Users/alice/x".into());
        let e = scrub_event(e).unwrap();
        assert_eq!(e.server_name, None);
        assert_eq!(e.user.and_then(|u| u.ip_address).map(|ip| ip.to_string()).as_deref(), Some("0.0.0.0"));
        assert_eq!(e.message.as_deref(), Some("panic at ~/x"));
    }

    #[test]
    fn no_dsn_means_off() {
        if DSN.is_none() {
            assert!(!crash_reports_available());
        }
    }
}
