// Mining worker. Bundled inline by Vite (`?worker&inline`), so the app stays
// index.html + one JS + one CSS and the CSP only needs `worker-src 'self' blob:`.
import { minePow } from "nostr-tools/nip13";
import type { EventTemplate } from "nostr-tools/pure";

interface MineRequest {
  event: EventTemplate & { pubkey: string };
  difficulty: number;
}

declare const self: {
  onmessage: ((ev: MessageEvent<MineRequest>) => void) | null;
  postMessage(message: { ok: boolean; event?: EventTemplate }): void;
};

self.onmessage = (ev: MessageEvent<MineRequest>) => {
  const { event, difficulty } = ev.data;
  try {
    const mined = minePow(event as Parameters<typeof minePow>[0], difficulty, { keepCreatedAt: true });
    self.postMessage({ ok: true, event: mined as EventTemplate });
  } catch {
    self.postMessage({ ok: false });
  }
};
