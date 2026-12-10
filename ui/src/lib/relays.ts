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
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent?: (event: NostrEvent) => void;
}

/** Thin wrapper around nostr-tools' SimplePool with per-relay status and publish results. */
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

  /** Query relays and resolve on EOSE (or timeout). Events are filtered by signature later. */
  async fetch(filters: Filter[], opts: FetchOptions = {}): Promise<NostrEvent[]> {
    if (this.relays.length === 0) return [];
    const seen = new Map<string, NostrEvent>();
    const timeoutMs = opts.timeoutMs ?? 8000;
    const runs = filters.map(
      (filter) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(done, timeoutMs);
          const sub = this.pool.subscribeMany(this.relays, filter, {
            maxWait: timeoutMs,
            abort: opts.signal,
            onevent: (event: Event) => {
              const ev = event as NostrEvent;
              if (!seen.has(ev.id)) {
                seen.set(ev.id, ev);
                opts.onEvent?.(ev);
              }
            },
            oneose: () => done(),
            onclose: () => done(),
          });
          this.inflight.add(sub);
          function done() {
            clearTimeout(timer);
            try {
              sub.close();
            } catch {
              /* already closed */
            }
            resolve();
          }
        }),
    );
    await Promise.all(runs);
    return [...seen.values()];
  }

  /** Publish to every relay; resolves with one result per relay. */
  async publish(event: NostrEvent): Promise<PublishResult[]> {
    const urls = this.relays;
    if (urls.length === 0) return [];
    const promises = this.pool.publish(urls, event);
    const settled = await Promise.allSettled(promises);
    return settled.map((res, i) => ({
      url: urls[i],
      ok: res.status === "fulfilled",
      error: res.status === "rejected" ? String(res.reason) : undefined,
    }));
  }

  close(): void {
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
