import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { waveChatSigner, whileWaveIsBusy } from "../src/dapp/chat-signer";

// Wave's bridge errors carry a code (wave.dappapi/1): 4001 refused, 4200 an older Wave, 4290 rate limited.
const err = (code: number, message = "no") => Object.assign(new Error(message), { code });

/** A window.wave whose chatSeed answers from a list of results (an Error is thrown, a string is returned). */
function fakeWave(seeds: Array<string | Error>, signs: Array<{ pubkey: string; sig: string } | Error> = []) {
  const calls = { seed: 0, sign: 0 };
  const w = {
    nostr: {
      chatSeed: async () => {
        const next = seeds[Math.min(calls.seed++, seeds.length - 1)];
        if (next instanceof Error) throw next;
        return next;
      },
      chatSign: async () => {
        const next = signs[Math.min(calls.sign++, signs.length - 1)];
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
  (window as unknown as { wave: unknown }).wave = w;
  return calls;
}

// 112 zero bytes in base64: a valid chat seed as the host hands it over.
const SEED_B64 = btoa(String.fromCharCode(...new Array(112).fill(0)));

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  delete (window as unknown as { wave?: unknown }).wave;
});

describe("the dApp's chat keys through Wave", () => {
  it("asks again while Wave is busy, so the burst after the consent screen doesn't look like a refusal", async () => {
    const calls = fakeWave([err(4290, "Too many calls. Slow down."), err(4290, "Too many calls. Slow down."), SEED_B64]);
    const p = waveChatSigner().seed();
    await vi.advanceTimersByTimeAsync(10000);
    const seed = await p;
    expect(seed!.length).toBe(112);
    expect(seed!.every((b) => b === 0)).toBe(true);
    expect(calls.seed).toBe(3);
  });

  it("a person saying no is final and says so (no retries)", async () => {
    const calls = fakeWave([err(4001, "You didn't allow this dApp to use your private chats.")]);
    const p = waveChatSigner().seed();
    const failed = expect(p).rejects.toThrow(/chats need permission in Wave/);
    await vi.advanceTimersByTimeAsync(10000);
    await failed;
    expect(calls.seed).toBe(1);
  });

  it("an older Wave says so, and a Wave that stays busy says it is busy rather than refused", async () => {
    fakeWave([err(4200, "This Wave doesn't keep chat keys for dApps yet.")]);
    const old = waveChatSigner().seed();
    const oldFailed = expect(old).rejects.toThrow(/doesn't keep chat keys/);
    await vi.advanceTimersByTimeAsync(10000);
    await oldFailed;

    const calls = fakeWave([err(4290, "Too many calls. Slow down.")]);
    const busy = waveChatSigner().seed();
    const busyFailed = expect(busy).rejects.toThrow(/busy right now/);
    await vi.advanceTimersByTimeAsync(20000);
    await busyFailed;
    expect(calls.seed).toBe(5);
  });

  it("a chat signature is retried when Wave is busy and is the host's signature as given", async () => {
    const calls = fakeWave([SEED_B64], [err(4290, "Too many calls. Slow down."), { pubkey: "ab".repeat(32), sig: "cd".repeat(64) }]);
    const p = waveChatSigner().msg({ chat: "ef".repeat(16), from: "ab".repeat(32), at: 1765800000, prev: [], t: "msg", body: "hi" }, "00".repeat(32));
    await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBe("cd".repeat(64));
    expect(calls.sign).toBe(2);
  });

  it("whileWaveIsBusy gives up after its tries and passes the last error on", async () => {
    let n = 0;
    const p = whileWaveIsBusy(async () => {
      n++;
      throw err(4290);
    }, 3, 100);
    const failed = expect(p).rejects.toMatchObject({ code: 4290 });
    await vi.advanceTimersByTimeAsync(5000);
    await failed;
    expect(n).toBe(3);
  });
});
