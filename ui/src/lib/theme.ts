// Omarchy theme (SPEC 9). Colors come from ~/.config/omarchy/current/theme/colors.toml,
// read by the host; fallback is Tokyo Night, Omarchy's default.

/** Tokyo Night, Omarchy's default theme. Keys are the Omarchy colors.toml keys. */
export const TOKYO_NIGHT: Record<string, string> = {
  background: "#1a1b26",
  foreground: "#c0caf5",
  accent: "#7aa2f7",
  selection: "#33467c",
  muted: "#565f89",
  red: "#f7768e",
  green: "#9ece6a",
  yellow: "#e0af68",
  cyan: "#7dcfff",
  magenta: "#bb9af7",
  blue: "#7aa2f7",
  dark_background: "#16161e",
  lighter_background: "#1f2335",
  bright_foreground: "#c0caf5",
  dark_foreground: "#a9b1d6",
};

/** CSS custom properties used by styles.css. */
export const CSS_VARS: Record<string, string> = {
  background: "--bg",
  dark_background: "--bg-dark",
  lighter_background: "--panel",
  foreground: "--fg",
  bright_foreground: "--fg-bright",
  dark_foreground: "--fg-dim",
  accent: "--accent",
  muted: "--muted",
  selection: "--selection",
  red: "--red",
  green: "--green",
  yellow: "--yellow",
  cyan: "--cyan",
  magenta: "--magenta",
  blue: "--blue",
};

/** Only accept plain color values: no url(), no expressions, nothing that can escape a CSS var. */
export function safeColor(value: string): string | null {
  const v = value.trim();
  if (/^#[0-9a-f]{3,8}$/i.test(v)) return v;
  if (/^rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(,\s*[\d.]+\s*)?\)$/i.test(v)) return v;
  if (/^hsla?\(\s*[\d.]+\s*,\s*[\d.]+%\s*,\s*[\d.]+%\s*(,\s*[\d.]+\s*)?\)$/i.test(v)) return v;
  if (/^[a-z]{3,20}$/i.test(v)) return v;
  return null;
}

/** Merge host colors over Tokyo Night, dropping anything unparseable. */
export function resolveTheme(colors: Record<string, string> | null | undefined): Record<string, string> {
  const out: Record<string, string> = { ...TOKYO_NIGHT };
  if (!colors) return out;
  for (const [key, value] of Object.entries(colors)) {
    if (!(key in CSS_VARS)) continue;
    const safe = safeColor(value);
    if (safe) out[key] = safe;
  }
  return out;
}

export function themeToCssVars(colors: Record<string, string>): Record<string, string> {
  const resolved = resolveTheme(colors);
  const vars: Record<string, string> = {};
  for (const [key, cssVar] of Object.entries(CSS_VARS)) {
    const value = resolved[key];
    if (value) vars[cssVar] = value;
  }
  return vars;
}

export function applyTheme(colors: Record<string, string> | null, root: HTMLElement): string {
  const vars = themeToCssVars(resolveTheme(colors));
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  const label = colors && Object.keys(colors).length > 0 ? "omarchy theme" : "tokyo night (follows omarchy)";
  root.dataset.theme = label;
  return label;
}

/** Parse a colors.toml body (flat `key = "#hex"` lines). Used by the Tauri host and by tests. */
export function parseColorsToml(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("[")) continue;
    const m = /^([A-Za-z0-9_]+)\s*=\s*["']([^"']+)["']\s*$/.exec(line);
    if (!m) continue;
    const [, key, value] = m;
    const safe = safeColor(value);
    if (safe) out[key] = safe;
  }
  return out;
}
