// Relay access. One SimplePool per app; every relay is only ever shown by host name (SPEC 7).
import { SimplePool } from "nostr-tools/pool";
import type { Filter } from "nostr-tools/filter";
import type { Event } from "nostr-tools/pure";
import type { NostrEvent } from "../host/types";
import { relayKey } from "./relayLabel";

export interface PublishResult {
  url: string;
  ok: boolean;
  error?: string;
}

export interface FetchOptions {
  /** Resolve once this many relays have answered (plus graceMs). Default 2. */
  quorum?: number;
  graceMs?: number;
  timeoutMs?: number;
  /** After the answer, keep slower relays streaming into onEvent this long (default 25 s). */
  lingerMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: NostrEvent) => void;
  /** Ask only these relays. */
  only?: readonly string[];
}

/** Thin wrapper around nostr-tools' SimplePool with per-relay status and publish results. */
function isOnion(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(".onion");
  } catch {
    return false;
  }
}

export class RelayPool {
  private readonly pool = new SimplePool({ enablePing: true, enableReconnect: true });
  private relays: string[];
  private readonly inflight = new Set<{ close: () => void }>();

  constructor(relays: string[]) {
    this.relays = [...relays];
  }

  get urls(): readonly string[] {
    return this.relays;
  }

  /** Switch the relay list. Relays that were dropped are disconnected (and stop reconnecting). */
  setRelays(relays: string[]): void {
    const keep = new Set(relays.map(relayKey));
    const dropped = this.relays.filter((r) => !keep.has(relayKey(r)));
    if (dropped.length) {
      try {
        this.pool.close(dropped);
      } catch {
        /* not connected */
      }
    }
    this.relays = [...relays];
  }

  /** Map of relay url -> connected, keyed by url without a trailing slash. */
  status(): Map<string, boolean> {
    const live = this.pool.listConnectionStatus();
    const byKey = new Map<string, boolean>();
    for (const [url, connected] of live) byKey.set(relayKey(url), connected);
    const out = new Map<string, boolean>();
    for (const url of this.relays) out.set(url, byKey.get(relayKey(url)) ?? false);
    return out;
  }

  /** Connect once so the relay dots mean something, without subscribing. */
  async warmup(timeoutMs = 6000): Promise<void> {
    await Promise.allSettled(
      this.relays.map((url) => this.pool.ensureRelay(url, { connectionTimeout: timeoutMs })),
    );
  }

  /** Relays that failed to connect recently are skipped for a while (some refuse Tor). */
  private readonly fails = new Map<string, { n: number; until: number }>();

  /** Relays skipped right now because they keep failing to connect. */
  skipped(): Set<string> {
    const now = Date.now();
    return new Set(this.relays.filter((r) => (this.fails.get(relayKey(r))?.until ?? 0) > now));
  }

  private noteFail(url: string): void {
    const k = relayKey(url);
    const f = this.fails.get(k) ?? { n: 0, until: 0 };
    f.n += 1;
    // Two misses in a row: skip it for 10 minutes, then try again.
    if (f.n >= 2) f.until = Date.now() + 10 * 60_000;
    this.fails.set(k, f);
  }

  /**
   * Query every relay in parallel, each as soon as it connects, with all filters in one request.
   * Resolves when `quorum` relays have finished (plus a short grace for stragglers), when all are
   * done, or at the timeout. A slow or dead relay never holds up the rest.
   */
  async fetch(filters: Filter[], opts: FetchOptions = {}): Promise<NostrEvent[]> {
    const skip = this.skipped();
    const pick = opts.only ? new Set(opts.only.map(relayKey)) : null;
    const relays = this.relays.filter((r) => (pick ? pick.has(relayKey(r)) : !skip.has(r)));
    if (relays.length === 0 || filters.length === 0) return [];
    const seen = new Map<string, NostrEvent>();
    const timeoutMs = opts.timeoutMs ?? 6000;
    const quorum = Math.min(opts.quorum ?? 2, relays.length);
    const graceMs = opts.graceMs ?? 1200;
    const chunks: Filter[][] = [];
    for (let i = 0; i < filters.length; i += 8) chunks.push(filters.slice(i, i + 8));
    return new Promise<NostrEvent[]>((resolve) => {
      let finished = false;
      let closed = false;
      let done = 0;
      let graceTimer: ReturnType<typeof setTimeout> | null = null;
      const subs: Array<{ close: () => void }> = [];
      const closeAll = () => {
        if (closed) return;
        closed = true;
        for (const s of subs) {
          try {
            s.close();
          } catch {
            /* closed */
          }
          this.inflight.delete(s);
        }
      };
      // The answer comes back once enough relays have answered; slower relays (onion ones
      // especially) keep streaming into onEvent for a while longer instead of being cut off.
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(hard);
        if (graceTimer) clearTimeout(graceTimer);
        resolve([...seen.values()]);
        if (done >= relays.length || !opts.onEvent || opts.signal?.aborted) closeAll();
        else setTimeout(closeAll, opts.lingerMs ?? 25000);
      };
      const hard = setTimeout(finish, timeoutMs);
      const relayDone = () => {
        done += 1;
        if (done >= relays.length) {
          finish();
          closeAll();
        }
        else if (done >= quorum && !graceTimer) graceTimer = setTimeout(finish, graceMs);
      };
      opts.signal?.addEventListener("abort", () => {
        finish();
        closeAll();
      });
      for (const url of relays) {
        const onion = isOnion(url);
        this.pool
          .ensureRelay(url, { connectionTimeout: onion ? 20000 : Math.min(timeoutMs, 5000) })
          .then((relay) => {
            this.fails.delete(relayKey(url));
            if (closed) return;
            let left = chunks.length;
            for (const chunk of chunks) {
              const sub = relay.subscribe(chunk, {
                eoseTimeout: timeoutMs,
                onevent: (event: Event) => {
                  const ev = event as NostrEvent;
                  if (!seen.has(ev.id)) {
                    seen.set(ev.id, ev);
                    opts.onEvent?.(ev);
                  }
                },
                oneose: () => {
                  try {
                    sub.close();
                  } catch {
                    /* closed */
                  }
                  if (--left === 0) relayDone();
                },
                onclose: () => {
                  if (left > 0) {
                    left = 0;
                    relayDone();
                  }
                },
              });
              subs.push(sub);
              this.inflight.add(sub);
            }
          })
          .catch(() => {
            // Onion circuits are sometimes just slow; don't bench the Wave relay for that.
            if (!onion) this.noteFail(url);
            relayDone();
          });
      }
    });
  }

  private liveSubs: Array<{ close: () => void }> = [];

  /** Keep a subscription open on every relay so new posts arrive without reloading. */
  live(filters: Filter[], onEvent: (ev: NostrEvent) => void): void {
    this.stopLive();
    const skip = this.skipped();
    for (const url of this.relays.filter((r) => !skip.has(r))) {
      this.pool
        .ensureRelay(url, { connectionTimeout: isOnion(url) ? 20000 : 8000 })
        .then((relay) => {
          const sub = relay.subscribe(filters, { onevent: (e: Event) => onEvent(e as NostrEvent) });
          this.liveSubs.push(sub);
        })
        .catch(() => this.noteFail(url));
    }
  }

  stopLive(): void {
    for (const s of this.liveSubs) {
      try {
        s.close();
      } catch {
        /* closed */
      }
    }
    this.liveSubs = [];
  }

  /** Publish to every relay; resolves with one result per relay. */
  async publish(event: NostrEvent, only?: readonly string[]): Promise<PublishResult[]> {
    const pick = only ? new Set(only.map(relayKey)) : null;
    const urls = pick ? this.relays.filter((r) => pick.has(relayKey(r))) : this.relays;
    if (urls.length === 0) return [];
    // Every relay gets a deadline (onion relays over Tor get longer), so a publish never hangs.
    const promises = this.pool.publish(urls, event).map((p, i) =>
      Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out")), isOnion(urls[i]) ? 30000 : 12000))]),
    );
    const settled = await Promise.allSettled(promises);
    return settled.map((res, i) => ({
      url: urls[i],
      ok: res.status === "fulfilled",
      error: res.status === "rejected" ? String(res.reason) : undefined,
    }));
  }

  close(): void {
    this.stopLive();
    for (const sub of this.inflight) {
      try {
        sub.close();
      } catch {
        /* ignore */
      }
    }
    this.inflight.clear();
    this.pool.close(this.relays);
  }

  destroy(): void {
    this.close();
    this.pool.destroy();
  }
}
