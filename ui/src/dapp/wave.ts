// window.wave inside a Wave dApp (WDP 0.5, xBuildyTeam/wave-dapps runtime/wdp.js clientShim).
import type { NostrEvent } from "../host/types";
export interface WaveAccount { pubkey: string; name: string }
export interface WaveBridge {
  info(): { label: string; version: string; permissions: string[]; theme: string; host: string };
  cards: { read(ref: string): Promise<{ ref: string; creator: string; tags: string[]; text: string; sha256_ok: boolean }> };
  storage: { get<T>(key: string): Promise<T | null>; set(key: string, value: unknown): Promise<boolean>; remove(key: string): Promise<boolean> };
  files: { save(name: string, text: string, type?: string): Promise<boolean> };
  ui: { toast(text: string): Promise<boolean> };
  nostr: {
    account(): Promise<WaveAccount | null>;
    accounts(): Promise<WaveAccount[]>;
    manage(action: "create" | "import" | "backup" | "switch" | "remove"): Promise<WaveAccount[] | null>;
    sign(event: { kind: number; content: string; tags: string[][]; created_at?: number }, pow?: number): Promise<NostrEvent>;
    publish(event: NostrEvent, relays?: string[]): Promise<{ ok: number; failed: number }>;
    req(id: string, filters: object[]): Promise<boolean>;
    close(id: string): Promise<boolean>;
    relays(): Promise<{ url: string; read: boolean; write: boolean }[]>;
    setRelays(relays: (string | { url: string; read?: boolean; write?: boolean })[]): Promise<boolean>;
    route(): Promise<{ private: boolean; ready?: boolean; label: string }>;
    /** WDP 0.5 "chat": the 112-byte chat seed derived from the account key (base64), after the person allows it. */
    chatSeed(): Promise<string>;
    /** WDP 0.5 "chat": a signature with the account key over the chat text the host builds from these fields. */
    chatSign(what: "msg" | "meta", data: Record<string, unknown>): Promise<{ pubkey: string; sig: string }>;
  };
  /** WDP 0.5 "agent": offer a few tools to Wave's assistant and answer its calls ("agent.call" events). */
  agent: {
    offer(tools: Array<{ name: string; description: string; params?: object; write?: boolean }>): Promise<string[]>;
    result(call: string, ok: boolean, data: unknown): Promise<boolean>;
  };
  on(event: string, f: (data: any) => void): void;
}
export const wave = (): WaveBridge => (window as unknown as { wave: WaveBridge }).wave;
