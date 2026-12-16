// fetchText for RSS (SPEC sec 2 and 7): http(s) only, 15 s timeout, at most 3 redirects, 1 MB
// cap, and never to loopback/private/link-local targets. In private mode it goes through the
// SOCKS port with remote DNS (socks5h), so the literal-address check is all we can and need to do;
// in direct mode resolved addresses are checked too.
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use serde::Serialize;

use crate::net::Route;

pub const MAX_BYTES: usize = 1024 * 1024;
const TIMEOUT: Duration = Duration::from_secs(15);
const MAX_REDIRECTS: usize = 3;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FetchTextResult {
    pub status: u16,
    pub text: String,
    pub content_type: String,
}

pub fn blocked_v4(ip: Ipv4Addr) -> bool {
    let o = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_unspecified()
        || ip.is_broadcast()
        || ip.is_multicast()
        || (o[0] == 100 && (o[1] & 0xc0) == 64) // 100.64.0.0/10 shared address space
        || o[0] == 0
}

pub fn blocked_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return blocked_v4(v4);
    }
    let s = ip.segments();
    ip.is_loopback()
        || ip.is_unspecified()
        || ip.is_multicast()
        || (s[0] & 0xfe00) == 0xfc00 // fc00::/7 unique local
        || (s[0] & 0xffc0) == 0xfe80 // fe80::/10 link local
}

pub fn blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => blocked_v4(v),
        IpAddr::V6(v) => blocked_v6(v),
    }
}

/// Checks a URL without resolving it: scheme, local host names and IP literals.
pub fn check_url(u: &url::Url) -> Result<(), String> {
    if !matches!(u.scheme(), "http" | "https") {
        return Err("only http and https feeds are allowed".into());
    }
    match u.host() {
        None => Err("that address has no host".into()),
        Some(url::Host::Ipv4(ip)) if blocked_v4(ip) => Err("local and private addresses are not allowed".into()),
        Some(url::Host::Ipv6(ip)) if blocked_v6(ip) => Err("local and private addresses are not allowed".into()),
        Some(url::Host::Domain(d)) => {
            let d = d.trim_end_matches('.').to_ascii_lowercase();
            if d == "localhost" || d.ends_with(".localhost") || d.ends_with(".local") || d.ends_with(".internal") {
                Err("local and private addresses are not allowed".into())
            } else {
                Ok(())
            }
        }
        Some(_) => Ok(()),
    }
}

async fn check_resolved(u: &url::Url) -> Result<(), String> {
    let host = u.host_str().ok_or("that address has no host")?;
    let port = u.port_or_known_default().unwrap_or(443);
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| "couldn't find that site".to_string())?;
    for a in addrs {
        if blocked_ip(a.ip()) {
            return Err("local and private addresses are not allowed".into());
        }
    }
    Ok(())
}

pub fn client(route: Route) -> Result<reqwest::Client, String> {
    let mut b = reqwest::Client::builder()
        .timeout(TIMEOUT)
        .user_agent("WavePost/0.1")
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS {
                attempt.error("too many redirects")
            } else if check_url(attempt.url()).is_err() {
                attempt.error("redirect to a local or private address")
            } else {
                attempt.follow()
            }
        }));
    match route {
        Route::Socks(port) => {
            let proxy = reqwest::Proxy::all(format!("socks5h://127.0.0.1:{port}")).map_err(|e| e.to_string())?;
            b = b.proxy(proxy);
        }
        Route::Direct => b = b.no_proxy(),
    }
    b.build().map_err(|e| e.to_string())
}

pub async fn fetch_text(raw: &str, route: Route) -> Result<FetchTextResult, String> {
    let u = url::Url::parse(raw).map_err(|_| "that isn't a valid address".to_string())?;
    check_url(&u)?;
    if matches!(route, Route::Direct) {
        check_resolved(&u).await?;
    }
    let mut res = client(route)?.get(u).send().await.map_err(|e| {
        if e.is_timeout() {
            "the feed took too long".to_string()
        } else {
            "couldn't load that feed".to_string()
        }
    })?;
    let status = res.status().as_u16();
    let content_type = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let mut body: Vec<u8> = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|_| "couldn't load that feed".to_string())? {
        if body.len() + chunk.len() > MAX_BYTES {
            return Err("that feed is bigger than 1 MB".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(FetchTextResult {
        status,
        text: String::from_utf8_lossy(&body).into_owned(),
        content_type,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn refused(s: &str) -> bool {
        check_url(&url::Url::parse(s).unwrap()).is_err()
    }

    #[test]
    fn refuses_local_and_private_targets() {
        for s in [
            "http://127.0.0.1/feed",
            "http://10.1.2.3/feed",
            "http://172.16.0.9/feed",
            "http://192.168.1.10/feed",
            "http://169.254.169.254/latest",
            "http://0.0.0.0/",
            "http://100.64.1.1/",
            "http://[::1]/",
            "http://[fc00::1]/",
            "http://[fd12:3456::1]/",
            "http://[fe80::1]/",
            "http://[::ffff:127.0.0.1]/",
            "http://localhost:8080/",
            "http://printer.local/",
            "file:///etc/passwd",
            "ftp://example.com/feed",
        ] {
            assert!(refused(s), "should refuse {s}");
        }
    }

    #[test]
    fn allows_public_feeds() {
        for s in [
            "https://example.com/feed.xml",
            "http://93.184.216.34/rss",
            "https://[2606:4700::1]/atom",
        ] {
            assert!(!refused(s), "should allow {s}");
        }
    }
}
