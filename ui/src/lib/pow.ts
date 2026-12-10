// NIP-13 proof of work (SPEC 6.1). Our own posts are mined to POW_DIFFICULTY (16) by default.
// Mining runs in a Web Worker when one can be created (inline blob, allowed by the CSP
// `worker-src 'self' blob:`), and falls back to a chunked main-thread loop otherwise.

import { getPublicKey, finalizeEvent, getEventHash, type Event, type EventTemplate } from "nostr-tools/pure";
import { minePow } from "nostr-tools/nip13";
import PowWorker from "./pow.worker?worker&inline";

/** Count leading zero bits of a hex string (the NIP-13 difficulty of an id). */
export function leadingZeroBits(hex: string): number {
  let bits = 0;
  for (const ch of hex) {
    const v = parseInt(ch, 16);
    if (Number.isNaN(v)) return 0;
    if (v === 0) {
      bits += 4;
      continue;
    }
    return bits + (Math.clz32(v) - 28);
  }
  return bits;
}

/** Difficulty of a signed event, i.e. of its id. */
export function difficultyOf(event: { id: string }): number {
  return leadingZeroBits(event.id);
}

/** Replace (or add) the NIP-13 nonce tag. */
export function withNonceTag(tags: string[][], nonce: number, target: number): string[][] {
  const rest = tags.filter((t) => t[0] !== "nonce");
  return [...rest, ["nonce", String(nonce), String(target)]];
}

export interface StampOptions {
  signal?: AbortSignal;
  /** Called once mining starts, so the UI can show "stamping…". */
  onStart?: () => void;
  /** Force the synchronous path (tests, or hosts without Worker). */
  forceSync?: boolean;
}

/** Mine `template` to `difficulty` and sign it. Resolves to null when aborted. */
export async function stamp(
  template: EventTemplate,
  secretKey: Uint8Array,
  difficulty: number,
  opts: StampOptions = {},
): Promise<Event | null> {
  if (opts.signal?.aborted) return null;
  if (difficulty <= 0) return finalizeEvent(template, secretKey);

  const pubkey = getPublicKey(secretKey);
  const mined = opts.forceSync || typeof Worker === "undefined"
    ? mineSync(template, difficulty, opts, pubkey)
    : await mineInWorker(template, difficulty, opts, pubkey);
  if (!mined) return null;
  return finalizeEvent(mined, secretKey);
}

/** Synchronous mining (also the fallback path). Mutates nothing. */
export function mineSync(
  template: EventTemplate,
  difficulty: number,
  opts: { signal?: AbortSignal } = {},
  pubkey = "",
): EventTemplate | null {
  // minePow writes exactly one nonce tag; pre-adding one would leave a duplicate.
  const mined = minePow({ ...template, pubkey, tags: template.tags.filter((t) => t[0] !== "nonce") }, difficulty, {
    keepCreatedAt: true,
  });
  if (opts.signal?.aborted) return null;
  return mined as EventTemplate;
}

async function mineInWorker(
  template: EventTemplate,
  difficulty: number,
  opts: StampOptions,
  pubkey = "",
): Promise<EventTemplate | null> {
  let worker: Worker;
  try {
    worker = new PowWorker();
  } catch {
    return mineSync(template, difficulty, opts, pubkey);
  }
  opts.onStart?.();
  try {
    const result = await new Promise<EventTemplate | null>((resolve) => {
      const abort = () => {
        worker.terminate();
        resolve(null);
      };
      opts.signal?.addEventListener("abort", abort, { once: true });
      worker.onmessage = (ev: MessageEvent<{ ok: boolean; event?: EventTemplate }>) => {
        opts.signal?.removeEventListener("abort", abort);
        worker.terminate();
        resolve(ev.data.ok && ev.data.event ? ev.data.event : null);
      };
      worker.onerror = () => {
        opts.signal?.removeEventListener("abort", abort);
        worker.terminate();
        resolve(null);
      };
      worker.postMessage({ event: { ...template, pubkey }, difficulty });
    });
    if (result === null && !opts.signal?.aborted) return mineSync(template, difficulty, opts, pubkey);
    return result;
  } catch {
    return mineSync(template, difficulty, opts, pubkey);
  }
}

/** Test/helper: the id an unsigned event would have, with a given nonce. */
export function idWithNonce(template: EventTemplate, pubkey: string, nonce: number, target: number): string {
  return getEventHash({ ...template, pubkey, tags: withNonceTag(template.tags, nonce, target) });
}
