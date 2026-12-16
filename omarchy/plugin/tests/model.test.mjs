// Run: node tests/model.test.mjs
import { readFileSync } from "node:fs"
import vm from "node:vm"
import assert from "node:assert/strict"

const src = readFileSync(new URL("../Model.js", import.meta.url), "utf8").replace(/^\.pragma library\s*/, "")
const M = {}
vm.runInNewContext(src + "\nObject.assign(M, {count, redact, parse, isStale, barCount, age, empty})", { M })

const now = 1800000000
const ok = (o) => JSON.stringify({ updated: now - 30, route: "on", ...o })

// Missing / bad / oversized files mean "not running".
for (const t of ["", "{", "[]", "null", "x".repeat(300000)]) assert.equal(M.parse(t).running, false, t.slice(0, 10))

// Missing unread_chats is 0; junk numbers are clamped.
let s = M.parse(ok({ unread_mentions: 2, new_following: "7", drafts: -3 }))
assert.equal(s.running, true); assert.equal(s.chats, 0); assert.equal(s.mentions, 2)
assert.equal(s.following, 0); assert.equal(s.drafts, 0)

// Bar count priority.
assert.deepEqual({ ...M.barCount(M.parse(ok({ unread_chats: 1, unread_mentions: 2, new_following: 5 })), now) }, { kind: "badge", value: 3 })
assert.deepEqual({ ...M.barCount(M.parse(ok({ new_following: 5 })), now) }, { kind: "following", value: 5 })
assert.deepEqual({ ...M.barCount(M.parse(ok({})), now) }, { kind: "", value: 0 })
// Stale (older than 10 minutes) shows no numbers.
assert.equal(M.barCount(M.parse(JSON.stringify({ updated: now - 601, unread_mentions: 4 })), now).kind, "")
assert.equal(M.isStale(M.parse(JSON.stringify({ unread_mentions: 4 })), now), true)

// Latest: at most 5, 100 characters, markup kept as plain text (QML renders PlainText).
const long = "a".repeat(150)
s = M.parse(ok({ latest: Array.from({ length: 8 }, (_, i) => ({ author: "u" + i, text: i ? long : '<img src="https://example.invalid/t">', at: now - 300 })) }))
assert.equal(s.latest.length, 5)
assert.equal(s.latest[1].text, "a".repeat(100) + "…")
assert.ok(!s.latest[0].text.includes("example.invalid"))
assert.ok(s.latest[0].text.startsWith("<img src="))

// Addresses are redacted.
const cases = [
  ["ping 192.168.1.20:8080 now", "ping [hidden] now"],
  ["v6 2001:db8::1 here", "v6 [hidden] here"],
  ["[fe80::1%eth0]:443", "[hidden]"],
  ["relay wss://relay.example.org/x ok", "relay [hidden] ok"],
  ["abcdefghij234567.onion:9050", "[hidden]"],
  ["node relay.example.org:4433", "node [hidden]"],
]
for (const [inp, out] of cases) assert.equal(M.redact(inp), out, inp)
// Times are not addresses.
assert.equal(M.redact("meet at 12:30 or 12:30:45"), "meet at 12:30 or 12:30:45")

// Relative ages.
assert.deepEqual([...M.age(now - 10, now)], ["now", 0])
assert.deepEqual([...M.age(now - 300, now)], ["minutes", 5])
assert.deepEqual([...M.age(now - 7200, now)], ["hours", 2])
assert.deepEqual([...M.age(now - 200000, now)], ["days", 2])
assert.deepEqual([...M.age(now + 50, now)], ["now", 0])

console.log("ok")
