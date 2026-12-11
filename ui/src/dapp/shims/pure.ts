// dApp build: Wave holds the keys and checks every event's signature before the app gets it (WDP 0.4), so
// the app carries no signing or verifying code. Anything that would need a secret key fails loudly.
import type { NostrEvent } from "../../host/types";
export type Event = NostrEvent;
export type EventTemplate = { kind: number; content: string; tags: string[][]; created_at: number };
const managed = (): never => { throw new Error("keys are managed by Wave in the dApp"); };
export const generateSecretKey = (): Uint8Array => managed();
export const getPublicKey = (_k: Uint8Array): string => managed();
export const finalizeEvent = (_t: EventTemplate, _k: Uint8Array): NostrEvent => managed();
/** Events reach the dApp already checked by Wave; the id is the one Wave verified. */
export const getEventHash = (e: { id?: string }): string => String(e.id ?? "");
export const verifyEvent = (e: { sig?: string }): boolean => /^[0-9a-f]{128}$/.test(String(e.sig ?? ""));
