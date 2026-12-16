// Omarchy theme colors (SPEC sec 9). Omarchy keeps the current theme at
// ~/.config/omarchy/current/theme/colors.toml as `key = "#hex"` lines. The UI polls theme_get
// every 2 s, so a theme switch shows up live without a file watcher here.
use std::collections::HashMap;
use std::path::PathBuf;

pub fn colors_path() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".config/omarchy/current/theme/colors.toml"))
}

pub fn parse_colors(src: &str) -> Option<HashMap<String, String>> {
    let table: toml::Table = src.parse().ok()?;
    let colors: HashMap<String, String> = table
        .into_iter()
        .filter_map(|(k, v)| match v {
            toml::Value::String(s) if is_hex_color(&s) => Some((k, s)),
            _ => None,
        })
        .collect();
    if colors.is_empty() {
        None
    } else {
        Some(colors)
    }
}

fn is_hex_color(s: &str) -> bool {
    let h = s.strip_prefix('#').unwrap_or("");
    matches!(h.len(), 3 | 6 | 8) && h.chars().all(|c| c.is_ascii_hexdigit())
}

pub fn read_current() -> Option<HashMap<String, String>> {
    let src = std::fs::read_to_string(colors_path()?).ok()?;
    parse_colors(&src)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_omarchy_colors_toml() {
        let src = r##"
mode = "dark"
accent = "#7aa2f7"
background = "#1a1b26"
foreground = "#a9b1d6"
red = "#f7768e"
not_a_color = "hello"
"##;
        let c = parse_colors(src).unwrap();
        assert_eq!(c.get("accent").map(String::as_str), Some("#7aa2f7"));
        assert_eq!(c.get("background").map(String::as_str), Some("#1a1b26"));
        assert!(!c.contains_key("mode"));
        assert!(!c.contains_key("not_a_color"));
    }

    #[test]
    fn broken_or_empty_files_give_none() {
        assert!(parse_colors("this is not toml = = =").is_none());
        assert!(parse_colors("mode = \"dark\"").is_none());
    }
}
