// Tauri host (standalone app). All OS access goes through Rust commands (src-tauri).
// No @tauri-apps/api dependency: the app is built with `withGlobalTauri`, which exposes
// window.__TAURI__.core.invoke. Keeping the UI to nostr-tools only is a SPEC 1 requirement.

import type { CardInfo, FetchTextResult, Host, MintRequest, MintResult, NetworkStatus } from "./types";

interface TauriGlobal {
  core: {
    invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  };
}

declare global {
  interface Window {
    __TAURI__?: TauriGlobal;
    __TAURI_INTERNALS__?: unknown;
  }
}

function tauri(): TauriGlobal | null {
  return typeof window !== "undefined" && window.__TAURI__ ? window.__TAURI__ : null;
}

export function isTauri(): boolean {
  return tauri() !== null || (typeof window !== "undefined" && typeof window.__TAURI_INTERNALS__ === "object");
}

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const api = tauri();
  if (!api) throw new Error("tauri api is not available");
  return api.core.invoke<T>(cmd, args);
}

export function createTauriHost(): Host {
  const themeListeners: Array<(c: Record<string, string>) => void> = [];
  let themeTimer: number | null = null;
  let lastTheme = "";

  const pollTheme = async () => {
    const colors = await invoke<Record<string, string> | null>("theme_get").catch(() => null);
    const json = JSON.stringify(colors ?? null);
    if (json === lastTheme) return;
    lastTheme = json;
    if (colors && themeListeners.length > 0) for (const cb of themeListeners) cb(colors);
  };

  const host: Host = {
    kind: "tauri",
    secrets: {
      get: (key) => invoke<string | null>("secrets_get", { key }),
      async set(key, value) {
        await invoke("secrets_set", { key, value });
      },
    },
    store: {
      get: <T>(key: string) => invoke<T | null>("store_get", { key }),
      async set(key, value) {
        await invoke("store_set", { key, value });
      },
    },
    network: {
      status: () => invoke<NetworkStatus>("network_status"),
      async setMode(m) {
        // The webview proxy is fixed at window creation, so the host recreates the window.
        await invoke("network_set_mode", { mode: m });
      },
      startPrivate: () => invoke<boolean>("network_start_private"),
    },
    fetchText: (url) => invoke<FetchTextResult>("fetch_text", { url }),
    saveFile: (name, text) => invoke<boolean>("save_file", { name, text }),
    async openExternal(url) {
      await invoke("open_external", { url });
    },
    theme: () => invoke<Record<string, string> | null>("theme_get").catch(() => null),
    onTheme(cb) {
      themeListeners.push(cb);
      // The Rust side re-reads colors.toml; we poll it so theme switches apply live (SPEC 9).
      if (themeTimer === null) {
        void pollTheme();
        themeTimer = window.setInterval(() => void pollTheme(), 2000);
      }
    },
    chain: {
      readCard: (ref) => invoke<CardInfo | null>("chain_read_card", { ref }),
      // The standalone app verifies badges but cannot mint them (SPEC 8):
      // "Mint badges from Wave Post inside Wave desktop."
      canMint: false,
      mintBadge: undefined as ((req: MintRequest) => Promise<MintResult>) | undefined,
    },
  };
  return host;
}
