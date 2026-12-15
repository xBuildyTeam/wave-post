// RelayPool for the Wave dApp build: the same shape as lib/relays.ts, but Wave holds the connections (over
// Tor in Wave desktop) and checks every event's signature before it arrives here. Swapped in by vite's
// dapp mode, so nostr-tools' pool and crypto stay out of the minted code.
import type { NostrEvent } from "../host/types";
import { wave } from "./wave";
import { relayKey } from "../lib/relayLabel";

export interface PublishResult { url: string; ok: boolean; error?: string }
/** Filter keys Wave allows a dApp to use (WDP 0.4 checkFilters). */
const WDP_FILTER_KEYS = new Set(["ids", "authors", "kinds", "since", "until", "limit", "#e", "#p", "#t", "#d", "#client", "#m"]);

export interface FetchOptions { quorum?: number; graceMs?: number; timeoutMs?: number; lingerMs?: number; signal?: AbortSignal; onEvent?: (event: NostrEvent) => void }
type Filter = Record<string, unknown>;
type Handler = { onEvent: (e: NostrEvent) => void; onEose: (relays: number, of: number) => void };

const handlers = new Map<string, Handler>();
let wired = false, seq = 0, answered = false;
function wire(): void {
  if (wired) return; wired = true;
  wave().on("nostr.event", (d: { id: string; event: NostrEvent }) => handlers.get(d?.id)?.onEvent(d.event));
  wave().on("nostr.eose", (d: { id: string; relays: number; of: number }) => { answered = true; handlers.get(d?.id)?.onEose(d.relays, d.of); });
}
const MAX_OPEN = 14; // the host allows 16; leave room for live updates

export class RelayPool {
  private relays: string[];
  private lingering: string[] = [];
  private liveId: string | null = null;
  private synced = false;
  // Wave keeps its own relay list per dApp (empty the first time), so hand it ours right away;
  // otherwise Wave connects to nothing and every relay stays down.
  constructor(relays: string[]) { this.relays = [...relays]; wire(); void wave().nostr.setRelays(this.relays).catch(() => undefined); }
  get urls(): readonly string[] { return this.relays; }
  setRelays(relays: string[]): void {
    const same = relays.length === this.relays.length && relays.every((r, i) => r === this.relays[i]);
    this.relays = [...relays];
    if (!same || !this.synced) { this.synced = true; void wave().nostr.setRelays(relays).catch(() => undefined); }
  }
  /** Wave reports relay counts, not each relay; a relay counts as up once any answered. */
  status(): Map<string, boolean> { return new Map(this.relays.map((r) => [relayKey(r), answered])); }
  async warmup(): Promise<void> { /* Wave connects on the first request */ }
  skipped(): Set<string> { return new Set(); }

  private async open(filters: Filter[], h: Handler): Promise<string> {
    // Wave refuses a whole request when one filter uses a key it doesn't allow (WDP 0.4), so drop those filters.
    filters = filters.filter((f) => Object.keys(f).every((k) => WDP_FILTER_KEYS.has(k)));
    if (!filters.length) throw new Error("no filters Wave allows");
    while (handlers.size >= MAX_OPEN && this.lingering.length) this.drop(this.lingering.shift()!);
    const id = `f${++seq}`;
    handlers.set(id, h);
    try { await wave().nostr.req(id, filters); } catch (e) { handlers.delete(id); throw e; }
    return id;
  }
  private drop(id: string): void {
    if (!handlers.delete(id)) return;
    this.lingering = this.lingering.filter((x) => x !== id);
    void wave().nostr.close(id).catch(() => undefined);
  }

  async fetch(filters: Filter[], opts: FetchOptions = {}): Promise<NostrEvent[]> {
    const seen = new Map<string, NostrEvent>();
    const timeoutMs = opts.timeoutMs ?? 7000, graceMs = opts.graceMs ?? 1200;
    return new Promise<NostrEvent[]>((resolve) => {
      let id = "", finished = false, grace: ReturnType<typeof setTimeout> | null = null, all = false;
      const finish = () => {
        if (finished) return; finished = true;
        clearTimeout(hard); if (grace) clearTimeout(grace);
        resolve([...seen.values()]);
        if (all || !opts.onEvent || opts.signal?.aborted) this.drop(id);
        else { this.lingering.push(id); const mine = id; setTimeout(() => this.drop(mine), Math.min(opts.lingerMs ?? 25000, 10000)); }
      };
      const hard = setTimeout(finish, timeoutMs);
      opts.signal?.addEventListener("abort", () => { finish(); this.drop(id); });
      this.open(filters.slice(0, 12), {
        onEvent: (e) => { if (seen.has(e.id)) return; seen.set(e.id, e); opts.onEvent?.(e); },
        onEose: (n, of) => {
          if (n >= of) { all = true; finish(); return; }
          if (n >= Math.min(opts.quorum ?? 2, of) && !grace) grace = setTimeout(finish, graceMs);
        },
      }).then((x) => { id = x; if (finished) this.drop(x); }).catch(() => finish());
    });
  }

  live(filters: Filter[], onEvent: (ev: NostrEvent) => void): void {
    this.stopLive();
    void this.open(filters.slice(0, 12), { onEvent, onEose: () => undefined }).then((id) => (this.liveId = id)).catch(() => undefined);
  }
  stopLive(): void { if (this.liveId) this.drop(this.liveId); this.liveId = null; }

  async publish(event: NostrEvent, only?: readonly string[]): Promise<PublishResult[]> {
    const pick = only ? new Set(only.map(relayKey)) : null;
    const urls = pick ? this.relays.filter((r) => pick.has(relayKey(r))) : this.relays;
    if (!urls.length) return [];
    const r = await wave().nostr.publish(event, urls).catch(() => ({ ok: 0, failed: urls.length }));
    // Wave reports how many relays took it; spread that over the list for the app's count.
    return urls.map((url, i) => ({ url, ok: i < r.ok }));
  }
  close(): void { this.stopLive(); for (const id of [...handlers.keys()]) this.drop(id); }
  destroy(): void { this.close(); }
}
