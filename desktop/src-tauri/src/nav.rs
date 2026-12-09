//! Which addresses the window may show, and which it hands to the person's browser. Kept apart so it can be tested.
use url::Url;

/// The window shows only its own splash page and the server on this computer, on the port it was started with.
pub fn in_app(address: &str, port: u16) -> bool {
    let Ok(url) = Url::parse(address) else { return false };
    match url.scheme() {
        "tauri" => true,
        "about" => address == "about:blank",
        "http" | "https" => match url.host_str() {
            Some("tauri.localhost") => true, // the splash page on Windows
            Some("localhost") | Some("127.0.0.1") => url.scheme() == "http" && url.port() == Some(port),
            _ => false,
        },
        _ => false,
    }
}

/// What may be opened in the person's browser: web pages and mail links, nothing that runs a program.
pub fn external_ok(address: &str) -> bool {
    Url::parse(address).map(|u| matches!(u.scheme(), "http" | "https" | "mailto")).unwrap_or(false)
}

pub fn keychain_account_ok(account: &str) -> bool {
    account == "vault-unlock"
}

/// The https page that hands a network's sign-in to this app: scheme and host and path, nothing after.
pub fn redirect_base(address: &str) -> Result<String, String> {
    let url = Url::parse(address).map_err(|_| "That is not an address.".to_string())?;
    if url.scheme() != "https" || url.host_str().is_none() || url.query().is_some() || url.fragment().is_some() {
        return Err("Use an https address with nothing after the path.".into());
    }
    Ok(format!("{}{}", url.origin().ascii_serialization(), url.path().trim_end_matches('/')))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_stays_on_the_local_server() {
        assert!(in_app("http://localhost:47821/#/social", 47821));
        assert!(in_app("http://127.0.0.1:47821/", 47821));
        assert!(in_app("tauri://localhost/index.html", 47821));
        assert!(!in_app("http://localhost:9999/", 47821), "another local port is another program");
        assert!(!in_app("https://localhost:47821/", 47821));
        assert!(!in_app("https://example.com/", 47821));
        assert!(!in_app("http://localhost.evil.com:47821/", 47821));
        assert!(!in_app("javascript:alert(1)", 47821));
        assert!(!in_app("file:///etc/passwd", 47821));
    }

    #[test]
    fn only_web_and_mail_links_leave() {
        assert!(external_ok("https://developers.facebook.com/apps"));
        assert!(external_ok("mailto:a@b.co"));
        assert!(!external_ok("file:///Applications"));
        assert!(!external_ok("javascript:alert(1)"));
        assert!(!external_ok("ms-msdt:/id"));
    }

    #[test]
    fn redirect_base_is_clean_https() {
        assert_eq!(redirect_base("https://desk.example.com/oauth-relay/47821/").unwrap(), "https://desk.example.com/oauth-relay/47821");
        assert!(redirect_base("http://desk.example.com").is_err());
        assert!(redirect_base("https://desk.example.com/?x=1").is_err());
        assert!(redirect_base("nonsense").is_err());
        assert!(keychain_account_ok("vault-unlock") && !keychain_account_ok("anything"));
    }
}
