// Shared test helpers: real signed events from nostr-tools, never a network call.
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import type { EventTemplate } from "nostr-tools/pure";
import type { NostrEvent } from "../src/host/types";

export function keys(): { secret: Uint8Array; pubkey: string } {
  const secret = generateSecretKey();
  return { secret, pubkey: getPublicKey(secret) };
}

export function sign(secret: Uint8Array, template: Partial<EventTemplate> = {}): NostrEvent {
  const event = finalizeEvent(
    {
      kind: template.kind ?? 1,
      created_at: template.created_at ?? Math.floor(Date.now() / 1000),
      tags: template.tags ?? [],
      content: template.content ?? "hello wave",
    },
    secret,
  );
  return event as NostrEvent;
}

/** A post-shaped object for spam tests (no signature needed there). */
export function fakePost(over: Partial<NostrEvent> & { id?: string } = {}) {
  return {
    id: over.id ?? Math.random().toString(36).slice(2).padEnd(64, "0"),
    pubkey: over.pubkey ?? "a".repeat(64),
    created_at: over.created_at ?? 1_700_000_000,
    content: over.content ?? "hello",
    tags: over.tags ?? [],
  };
}
