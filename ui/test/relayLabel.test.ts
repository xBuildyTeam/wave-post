import { describe, expect, it } from "vitest";
import { isIpLiteralHost, normalizeRelayUrl, relayLabel } from "../src/lib/relayLabel";

const IPV4 = /(?:\d{1,3}\.){3}\d{1,3}/;
const IPV6 = /(?:[0-9a-f]{0,4}:){2,}/i;

describe("relay labels never show an IP (SPEC 7)", () => {
  it("shows the host name without scheme or path", () => {
    expect(relayLabel("wss://nos.lol")).toBe("nos.lol");
    expect(relayLabel("wss://relay.snort.social/sub?x=1")).toBe("relay.snort.social");
  });

  it("keeps a non-default port", () => {
    expect(relayLabel("ws://relay.example:7777")).toBe("relay.example:7777");
    expect(relayLabel("wss://relay.example:443")).toBe("relay.example");
  });

  it("hides IPv4 relays", () => {
    const label = relayLabel("wss://192.168.1.10:7777/");
    expect(label).toBe("custom relay");
    expect(IPV4.test(label)).toBe(false);
  });

  it("hides IPv6 relays", () => {
    const label = relayLabel("wss://[2001:db8::1]:7777");
    expect(label).toBe("custom relay");
    expect(IPV6.test(label)).toBe(false);
    expect(label).not.toContain("2001");
  });

  it("hides userinfo and unparseable urls", () => {
    const label = relayLabel("wss://user:pass@10.0.0.1/x");
    expect(label).toBe("custom relay");
    expect(label).not.toContain("10.0.0.1");
    expect(relayLabel("not a url")).toBe("custom relay");
  });

  it("recognises literal hosts", () => {
    expect(isIpLiteralHost("127.0.0.1")).toBe(true);
    expect(isIpLiteralHost("[::1]")).toBe(true);
    expect(isIpLiteralHost("beef.cafe")).toBe(false);
    expect(isIpLiteralHost("nos.lol")).toBe(false);
  });

  it("normalises relay urls", () => {
    expect(normalizeRelayUrl("nos.lol")).toBe("wss://nos.lol");
    expect(normalizeRelayUrl("https://nos.lol/")).toBe("wss://nos.lol");
    expect(normalizeRelayUrl("wss://nos.lol/")).toBe("wss://nos.lol");
    expect(normalizeRelayUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeRelayUrl("")).toBeNull();
  });
});
