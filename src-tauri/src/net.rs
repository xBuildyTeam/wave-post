// The private route (SPEC sec 7). In private mode the webview is built with a SOCKS5 proxy and
// Rust requests use socks5h (remote DNS), so neither relays nor DNS servers see the user's IP.
// If no route is running, the proxy points at a port nothing listens on: requests fail instead
// of silently going direct. Direct mode is only ever the user's explicit choice.
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::store;

const TOR_PORTS: [u16; 2] = [9050, 9150];
const MODE_KEY: &str = "network.mode";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Private,
    Direct,
}

impl Mode {
    pub fn parse(s: &str) -> Mode {
        if s == "direct" {
            Mode::Direct
        } else {
            Mode::Private
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Private => "private",
            Mode::Direct => "direct",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Arti,
    Tor,
    None,
}

/// How Rust-side requests must travel: through the SOCKS port, or directly.
#[derive(Clone, Copy, Debug)]
pub enum Route {
    Socks(u16),
    Direct,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct NetworkStatus {
    pub mode: &'static str,
    pub private_ready: bool,
    /// Plain words for the UI. Never an IP address or a port (SPEC 7).
    pub detail: String,
}

struct Inner {
    mode: Mode,
    port: u16,
    source: Source,
    arti: Option<Child>,
    /// Last end-to-end check through the route (time, port, worked). arti and Tor open their
    /// SOCKS port before they have built a circuit, so an open port alone isn't "ready".
    checked: Option<(Instant, u16, bool)>,
}

pub struct NetState {
    inner: Mutex<Inner>,
    window_seq: AtomicU32,
}

fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

/// Hosts used to prove the route works. Some relays refuse Tor exits (nos.lol does), so the
/// route counts as ready as soon as any one of them answers through it.
const CHECK_HOSTS: [&str; 4] = [
    "relay.snort.social",
    "nostr.bitcoiner.social",
    "relay.damus.io",
    "nos.lol",
];

/// Asks the SOCKS proxy to open a connection to a public relay. Succeeds only once arti/Tor has
/// actually bootstrapped. Uses domain names (remote DNS), so nothing is resolved locally.
/// Asks every check host at once and answers as soon as one gets through (at most ~9 s).
fn socks_reaches(port: u16) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    for h in CHECK_HOSTS.iter() {
        let tx = tx.clone();
        let host = h.as_bytes();
        std::thread::spawn(move || {
            let _ = tx.send(socks_reaches_host(port, host));
        });
    }
    drop(tx);
    let deadline = std::time::Instant::now() + Duration::from_secs(9);
    while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
        match rx.recv_timeout(left) {
            Ok(true) => return true,
            Ok(false) => continue,
            Err(_) => return false,
        }
    }
    false
}

fn socks_reaches_host(port: u16, host: &[u8]) -> bool {
    use std::io::{Read, Write};
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(500)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(8)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(3)));
    let mut buf = [0u8; 10];
    if s.write_all(&[5, 1, 0]).is_err() || s.read_exact(&mut buf[..2]).is_err() || buf[..2] != [5, 0] {
        return false;
    }
    let mut req = vec![5, 1, 0, 3, host.len() as u8];
    req.extend_from_slice(host);
    req.extend_from_slice(&443u16.to_be_bytes());
    if s.write_all(&req).is_err() || s.read_exact(&mut buf[..2]).is_err() {
        return false;
    }
    buf[0] == 5 && buf[1] == 0
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(19_150)
}

fn arti_installed() -> bool {
    Command::new("arti")
        .arg("--version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn spawn_arti(port: u16) -> Option<Child> {
    Command::new("arti")
        .args(["proxy", "-p", &port.to_string()])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

pub fn detail_for(mode: Mode, ready: bool, source: Source) -> String {
    match (mode, ready, source) {
        (Mode::Direct, _, _) => "direct connection: relays can see your IP".into(),
        (Mode::Private, true, Source::Arti) => "private route on (arti): relays see the route, not you".into(),
        (Mode::Private, true, _) => "private route on (tor): relays see the route, not you".into(),
        (Mode::Private, false, Source::Arti) => {
            "private route starting (arti). the first start can take a minute".into()
        }
        (Mode::Private, false, Source::Tor) => "tor is running but no relay answered through it yet. retrying".into(),
        (Mode::Private, false, _) => "private route is off: install arti or start tor, or connect directly".into(),
    }
}

impl NetState {
    /// Reads the saved mode and, in private mode, finds or starts a route. Never blocks on arti:
    /// the window proxy points at arti's port right away and works as soon as arti is up.
    pub fn load(app: &AppHandle) -> NetState {
        let mode = store::get(app, MODE_KEY)
            .ok()
            .flatten()
            .and_then(|v| v.as_str().map(Mode::parse))
            .unwrap_or(Mode::Private);
        let mut inner = Inner {
            mode,
            port: 0,
            source: Source::None,
            arti: None,
            checked: None,
        };
        if mode == Mode::Private {
            Self::find_route(&mut inner);
        }
        NetState {
            inner: Mutex::new(inner),
            window_seq: AtomicU32::new(0),
        }
    }

    fn find_route(inner: &mut Inner) {
        if let Some(p) = TOR_PORTS.iter().copied().find(|p| port_open(*p)) {
            inner.port = p;
            inner.source = Source::Tor;
        } else if arti_installed() {
            let p = free_port();
            inner.arti = spawn_arti(p);
            inner.port = p;
            inner.source = if inner.arti.is_some() {
                Source::Arti
            } else {
                Source::None
            };
        } else {
            // Nothing to route through: point at a closed port so nothing leaks.
            inner.port = free_port();
            inner.source = Source::None;
        }
    }

    pub fn status(&self) -> NetworkStatus {
        let (mode, port, source, cached) = {
            let inner = self.inner.lock().unwrap();
            (inner.mode, inner.port, inner.source, inner.checked)
        };
        let ready = if mode != Mode::Private || source == Source::None || !port_open(port) {
            false
        } else {
            match cached {
                // A working route stays trusted for 60 s; a failed one is retried after 10 s.
                Some((at, p, ok)) if p == port && at.elapsed() < Duration::from_secs(if ok { 60 } else { 10 }) => ok,
                _ => {
                    let ok = socks_reaches(port);
                    self.inner.lock().unwrap().checked = Some((Instant::now(), port, ok));
                    ok
                }
            }
        };
        NetworkStatus {
            mode: mode.as_str(),
            private_ready: ready,
            detail: detail_for(mode, ready, source),
        }
    }

    pub fn route(&self) -> Route {
        let inner = self.inner.lock().unwrap();
        match inner.mode {
            Mode::Direct => Route::Direct,
            Mode::Private => Route::Socks(inner.port),
        }
    }

    /// Proxy URL the main window must be built with, if any.
    pub fn proxy_url(&self) -> Option<url::Url> {
        let inner = self.inner.lock().unwrap();
        match inner.mode {
            Mode::Direct => None,
            Mode::Private => url::Url::parse(&format!("socks5://127.0.0.1:{}", inner.port)).ok(),
        }
    }

    pub fn set_mode(&self, app: &AppHandle, mode: Mode) -> Result<(), String> {
        store::set(app, MODE_KEY, serde_json::Value::String(mode.as_str().into()))?;
        let mut inner = self.inner.lock().unwrap();
        inner.mode = mode;
        if mode == Mode::Private && (inner.port == 0 || inner.source == Source::None) {
            Self::find_route(&mut inner);
        }
        Ok(())
    }

    /// Starts (or waits for) the private route. Returns true when the window must be rebuilt
    /// because the route ended up on a different port than the window's proxy.
    pub async fn start_private(&self) -> Result<bool, String> {
        let (port, need_spawn) = {
            let mut inner = self.inner.lock().unwrap();
            if inner.mode != Mode::Private {
                return Ok(false);
            }
            if inner.source != Source::None && matches!(inner.checked, Some((_, p, true)) if p == inner.port) {
                return Ok(false);
            }
            if let Some(p) = TOR_PORTS.iter().copied().find(|p| port_open(*p)) {
                let moved = p != inner.port;
                inner.port = p;
                inner.source = Source::Tor;
                return Ok(moved);
            }
            let alive = inner
                .arti
                .as_mut()
                .map(|c| matches!(c.try_wait(), Ok(None)))
                .unwrap_or(false);
            (inner.port, !alive)
        };
        if need_spawn {
            if !arti_installed() {
                return Ok(false);
            }
            let child = spawn_arti(port);
            let mut inner = self.inner.lock().unwrap();
            inner.source = if child.is_some() { Source::Arti } else { Source::None };
            inner.arti = child;
        }
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(60) {
            if port_open(port)
                && tokio::task::spawn_blocking(move || socks_reaches(port))
                    .await
                    .unwrap_or(false)
            {
                self.inner.lock().unwrap().checked = Some((Instant::now(), port, true));
                break;
            }
            tokio::time::sleep(Duration::from_millis(1500)).await;
        }
        Ok(false)
    }

    pub fn next_label(&self) -> String {
        format!("main-{}", self.window_seq.fetch_add(1, Ordering::SeqCst))
    }

    pub fn shutdown(&self) {
        if let Some(mut c) = self.inner.lock().unwrap().arti.take() {
            let _ = c.kill();
        }
    }
}

/// Builds the main window with the current proxy, then closes the previous one. The proxy is
/// fixed when a webview is created, so a mode or port change means a new window.
pub fn open_main_window(app: &AppHandle, net: &NetState) -> tauri::Result<()> {
    let old: Vec<_> = app.webview_windows().into_values().collect();
    let mut builder = WebviewWindowBuilder::new(app, net.next_label(), WebviewUrl::App("index.html".into()))
        .title("Wave | Post")
        .inner_size(1180.0, 780.0)
        .min_inner_size(720.0, 480.0);
    if let Some(proxy) = net.proxy_url() {
        builder = builder.proxy_url(proxy);
    }
    builder.build()?;
    for w in old {
        let _ = w.destroy();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has_ip_or_port(s: &str) -> bool {
        let digits_dot = regex_lite_ipv4(s);
        digits_dot
            || s.contains("127.0.0.1")
            || s.contains("::1")
            || s.contains(':') && s.chars().any(|c| c.is_ascii_digit())
    }

    fn regex_lite_ipv4(s: &str) -> bool {
        s.split(|c: char| !(c.is_ascii_digit() || c == '.'))
            .any(|t| t.split('.').count() == 4 && t.split('.').all(|p| !p.is_empty()))
    }

    #[test]
    fn status_detail_never_shows_an_ip_or_port() {
        for mode in [Mode::Private, Mode::Direct] {
            for ready in [true, false] {
                for source in [Source::Arti, Source::Tor, Source::None] {
                    let d = detail_for(mode, ready, source);
                    assert!(!has_ip_or_port(&d), "detail leaks an address: {d}");
                    assert!(!d.contains("9050") && !d.contains("9150"), "detail leaks a port: {d}");
                }
            }
        }
    }

    #[test]
    fn closed_port_is_not_a_route() {
        let port = free_port();
        assert!(!socks_reaches(port));
    }

    #[test]
    fn mode_parse_defaults_to_private() {
        assert_eq!(Mode::parse("direct"), Mode::Direct);
        assert_eq!(Mode::parse("private"), Mode::Private);
        assert_eq!(Mode::parse("anything"), Mode::Private);
    }
}
