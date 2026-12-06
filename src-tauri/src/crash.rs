//! Crash reports (Sentry) for the native side: Rust panics.
//!
//! - Only in builds made with `SENTRY_DSN` set (CI secret); other builds have
//!   no DSN and this does nothing.
//! - Only when the user has crash reports on (SETTINGS, or the start-up
//!   question). The webview reads the setting and calls
//!   `crash_reports_configure` at start and on every change, like
//!   `mcp_configure`; until then nothing is sent.
//! - No personal data: no IP or user, the machine's host name is dropped, and
//!   user names are taken out of file paths before sending. System details
//!   (OS, device contexts) and the log (breadcrumbs) go only if the user
//!   allows them.

use std::sync::Mutex;

/// The DSN this build reports to (`SENTRY_DSN` at build time), if any.
pub const DSN: Option<&str> = option_env!("SENTRY_DSN");

/// What may go with an error, besides the error itself: the user's choice in
/// SETTINGS → DIAGNOSTIC DATA (src/app/crash.ts `nativeInclude`).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, serde::Deserialize)]
#[serde(default)]
pub struct Include {
    /// The `os` context (OPERATING SYSTEM).
    pub os: bool,
    /// The `device` context: CPU architecture (CPU ARCHITECTURE).
    pub device: bool,
    /// The `rust` context: the runtime's version (WEBVIEW AND RUNTIME VERSIONS).
    pub runtime: bool,
    /// Breadcrumbs (STATUS MESSAGES).
    pub log: bool,
    /// VPuppet's version (VPUPPET VERSION).
    pub release: bool,
    /// full / demo / dev (BUILD TYPE).
    pub environment: bool,
}

#[derive(Default)]
pub struct CrashState(Mutex<Option<(sentry::ClientInitGuard, Include)>>);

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

fn scrub_event(mut e: sentry::protocol::Event<'static>, include: Include) -> Option<sentry::protocol::Event<'static>> {
    e.server_name = None;
    e.contexts.retain(|k, _| (k == "os" && include.os) || (k == "device" && include.device) || (k == "rust" && include.runtime));
    if !include.log {
        e.breadcrumbs.values.clear();
    }
    if !include.release {
        e.release = None;
    }
    if !include.environment {
        e.environment = None;
    }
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

/// The client the user's choice allows: version and build type only if
/// allowed, no personal data, and every event through `scrub_event`.
pub(crate) fn client_options(include: Include, version: &str, environment: String) -> sentry::ClientOptions {
    let mut o = sentry::ClientOptions::default();
    if include.release {
        o.release = Some(format!("vpuppet@{version}").into());
    }
    if include.environment {
        o.environment = Some(environment.into());
    }
    o.send_default_pii = false;
    o.attach_stacktrace = true;
    o.before_send = Some(std::sync::Arc::new(move |e| scrub_event(e, include)));
    if !include.log {
        o.max_breadcrumbs = 0;
    }
    o
}

/// Turn native crash reports on or off, with what may go along. Returns
/// whether they are on (false when this build has no DSN).
#[tauri::command]
pub fn crash_reports_configure(
    app: tauri::AppHandle,
    state: tauri::State<'_, CrashState>,
    enabled: bool,
    environment: String,
    include: Option<Include>,
) -> bool {
    let mut guard = state.0.lock().unwrap_or_else(|p| p.into_inner());
    let Some(dsn) = DSN.filter(|d| !d.is_empty()) else {
        return false;
    };
    let include = include.unwrap_or_default();
    // Off, or the choice changed: dropping the guard flushes and closes the client.
    if !enabled || guard.as_ref().is_some_and(|(_, i)| *i != include) {
        *guard = None;
    }
    if !enabled {
        return false;
    }
    if guard.is_none() {
        let o = client_options(include, &app.package_info().version.to_string(), environment);
        *guard = Some((sentry::init((dsn, o)), include));
    }
    guard.as_ref().map(|(g, _)| g.is_enabled()).unwrap_or(false)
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
        let e = scrub_event(e, ALL).unwrap();
        assert_eq!(e.server_name, None);
        assert_eq!(e.user.and_then(|u| u.ip_address).map(|ip| ip.to_string()).as_deref(), Some("0.0.0.0"));
        assert_eq!(e.message.as_deref(), Some("panic at ~/x"));
    }

    const ALL: Include = Include { os: true, device: true, runtime: true, log: true, release: true, environment: true };

    #[test]
    fn each_part_only_when_allowed() {
        let mut e = sentry::protocol::Event::default();
        e.contexts.insert("os".into(), sentry::protocol::Context::Os(Box::default()));
        e.contexts.insert("device".into(), sentry::protocol::Context::Device(Box::default()));
        e.contexts.insert("rust".into(), sentry::protocol::Context::Runtime(Box::default()));
        e.contexts.insert("other".into(), sentry::protocol::Context::Other(Default::default()));
        e.release = Some("vpuppet@0.1.0".into());
        e.environment = Some("full".into());
        e.breadcrumbs.values.push(sentry::Breadcrumb { message: Some("opened /home/bob/a.vrm".into()), ..Default::default() });
        let kept = scrub_event(e.clone(), ALL).unwrap();
        assert!(kept.contexts.contains_key("os") && kept.contexts.contains_key("device") && kept.contexts.contains_key("rust"));
        assert!(!kept.contexts.contains_key("other"));
        assert_eq!(kept.breadcrumbs.values[0].message.as_deref(), Some("opened ~/a.vrm"));
        let some = scrub_event(e.clone(), Include { os: true, release: true, ..Default::default() }).unwrap();
        assert_eq!(some.contexts.keys().collect::<Vec<_>>(), vec!["os"]);
        assert!(some.breadcrumbs.values.is_empty());
        assert_eq!(some.release.as_deref(), Some("vpuppet@0.1.0"));
        assert_eq!(some.environment, None);
        let none = scrub_event(e, Include::default()).unwrap();
        assert!(none.contexts.is_empty() && none.release.is_none());
    }

    /// What the real client sends: Sentry's own defaults (host name, OS,
    /// device and runtime contexts, environment) applied as `sentry::init`
    /// does, then a breadcrumb and an error, captured instead of sent.
    fn capture(include: Include) -> Vec<sentry::protocol::Event<'static>> {
        let options = sentry::apply_defaults(client_options(include, "0.1.0", "full".into()));
        sentry::test::with_captured_events_options(
            || {
                sentry::add_breadcrumb(sentry::Breadcrumb { message: Some("opened /home/bob/a.vrm".into()), ..Default::default() });
                sentry::capture_message("panic at /Users/alice/x.vrm", sentry::Level::Fatal);
            },
            options,
        )
    }

    #[test]
    fn the_native_client_sends_everything_allowed_and_nothing_personal() {
        let events = capture(ALL);
        assert_eq!(events.len(), 1);
        let e = &events[0];
        assert_eq!(e.release.as_deref(), Some("vpuppet@0.1.0"));
        assert_eq!(e.environment.as_deref(), Some("full"));
        assert!(e.contexts.contains_key("os"), "contexts: {:?}", e.contexts.keys());
        assert_eq!(e.breadcrumbs.values.len(), 1);
        assert_eq!(e.breadcrumbs.values[0].message.as_deref(), Some("opened ~/a.vrm"));
        assert_eq!(e.message.as_deref(), Some("panic at ~/x.vrm"));
        assert_eq!(e.server_name, None, "Sentry fills in the host name; it must not leave");
        assert_eq!(e.user.as_ref().and_then(|u| u.ip_address.as_ref()).map(|ip| ip.to_string()).as_deref(), Some("0.0.0.0"));
    }

    #[test]
    fn the_native_client_sends_only_the_error_when_nothing_is_allowed() {
        let e = capture(Include::default()).remove(0);
        assert_eq!(e.release, None);
        assert_eq!(e.environment, None, "Sentry defaults the environment; it must not leave");
        assert!(e.contexts.is_empty(), "contexts: {:?}", e.contexts.keys());
        assert!(e.breadcrumbs.values.is_empty());
        assert_eq!(e.message.as_deref(), Some("panic at ~/x.vrm"));
    }

    #[test]
    fn the_native_client_sends_single_items() {
        let e = capture(Include { os: true, release: true, ..Default::default() }).remove(0);
        assert_eq!(e.contexts.keys().map(String::as_str).collect::<Vec<_>>(), vec!["os"]);
        assert!(e.breadcrumbs.values.is_empty());
        assert_eq!(e.release.as_deref(), Some("vpuppet@0.1.0"));
        assert_eq!(e.environment, None);
    }

    #[test]
    fn include_reads_the_webview_shape() {
        let i: Include = serde_json::from_str(r#"{"os":true,"device":false,"runtime":true,"log":false,"release":true,"environment":false}"#).unwrap();
        assert_eq!(i, Include { os: true, runtime: true, release: true, ..Default::default() });
        let partial: Include = serde_json::from_str(r#"{"os":true}"#).unwrap();
        assert!(partial.os && !partial.release);
    }

    #[test]
    fn no_dsn_means_off() {
        if DSN.is_none() {
            assert!(!crash_reports_available());
        }
    }
}
