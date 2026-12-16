.pragma library

// Pure parsing for Wave | Post's cache-status.json. Everything here treats
// the file as untrusted: sizes are capped, numbers clamped, and anything that
// looks like a network address is redacted before it can reach the screen.

var MAX_FILE_CHARS = 262144
var MAX_POSTS = 5
var MAX_TEXT_CHARS = 100
var MAX_AUTHOR_CHARS = 40
var MAX_COUNT = 99999
var STALE_SECONDS = 600

function count(value) {
  var n = Number(value)
  if (typeof value !== "number" || !isFinite(n) || n < 0) return 0
  return Math.min(MAX_COUNT, Math.floor(n))
}

function seconds(value) {
  var n = Number(value)
  return typeof value === "number" && isFinite(n) && n > 0 ? Math.floor(n) : 0
}

// IPv4 (with optional port), IPv6 (three or more colons, or "::"), relay-style
// URLs, onion/i2p hosts, and any host:port pair.
function redact(text, placeholder) {
  var mark = placeholder || "[hidden]"
  var s = String(text)
  s = s.replace(/\b(?:wss?|tcp|udp|quic|relay|tor|i2p|https?):\/\/\S+/gi, mark)
  s = s.replace(/\b[\w.-]+\.(?:onion|i2p)\b(?::\d+)?/gi, mark)
  s = s.replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g, mark)
  s = s.replace(/\[?[0-9A-Fa-f]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(?:%\w+)?\]?(?::\d{1,5})?/g, function(m) {
    var colons = (m.match(/:/g) || []).length
    if ((colons >= 3 || m.indexOf("::") !== -1) && /[0-9A-Fa-f]/.test(m)) return mark
    return m
  })
  s = s.replace(/\b(?:[a-z0-9-]+\.)+[a-z]{2,}:\d{2,5}\b/gi, mark)
  return s
}

function clip(text, max) {
  var chars = Array.from(text)
  return chars.length > max ? chars.slice(0, max).join("").replace(/\s+$/, "") + "…" : text
}

function clean(value, max, placeholder) {
  if (typeof value !== "string") return ""
  // Control characters and newlines become spaces; the card shows one paragraph.
  var flat = value.slice(0, 4096).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim()
  return clip(redact(flat, placeholder), max)
}

function empty() {
  return { running: false, route: "", chats: 0, mentions: 0, following: 0, drafts: 0, updated: 0, latest: [] }
}

function parse(text, placeholder) {
  var raw = String(text || "")
  if (raw === "" || raw.length > MAX_FILE_CHARS) return empty()
  var data
  try { data = JSON.parse(raw) } catch (e) { return empty() }
  if (!data || typeof data !== "object" || Array.isArray(data)) return empty()

  var posts = []
  var latest = Array.isArray(data.latest) ? data.latest : []
  for (var i = 0; i < latest.length && posts.length < MAX_POSTS; i++) {
    var p = latest[i]
    if (!p || typeof p !== "object") continue
    posts.push({
      author: clean(p.author, MAX_AUTHOR_CHARS, placeholder),
      text: clean(p.text, MAX_TEXT_CHARS, placeholder),
      at: seconds(p.at)
    })
  }

  var route = data.route === "on" || data.route === "off" || data.route === "direct" ? data.route : ""
  return {
    running: true,
    route: route,
    chats: count(data.unread_chats),
    mentions: count(data.unread_mentions),
    following: count(data.new_following),
    drafts: count(data.drafts),
    updated: seconds(data.updated),
    latest: posts
  }
}

function isStale(status, now) {
  return !status.running || status.updated <= 0 || now - status.updated > STALE_SECONDS
}

// What the bar shows beside the label: "badge" (chats + mentions),
// "following" (dimmer), or "" for nothing.
function barCount(status, now) {
  if (isStale(status, now)) return { kind: "", value: 0 }
  var urgent = status.chats + status.mentions
  if (urgent > 0) return { kind: "badge", value: urgent }
  if (status.following > 0) return { kind: "following", value: status.following }
  return { kind: "", value: 0 }
}

// Unit and amount for a relative age: ["now", 0], ["minutes", 5], ...
function age(at, now) {
  var d = Math.max(0, now - at)
  if (d < 60) return ["now", 0]
  if (d < 3600) return ["minutes", Math.floor(d / 60)]
  if (d < 86400) return ["hours", Math.floor(d / 3600)]
  return ["days", Math.floor(d / 86400)]
}
