// `wave-post mcp`: a local agent connection (MCP over stdio) for agents on this computer, such as
// Claude Code or opencode. No network, no open ports, no keys: it reads the feed Wave | Post saved
// on this computer and leaves drafts that the user posts (or discards) in the app.
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;

pub fn config_dir() -> PathBuf {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".config"));
    base.join("io.oswave.post")
}

fn read_json(name: &str) -> Value {
    std::fs::read_to_string(config_dir().join(name))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

struct Feed {
    posts: Vec<Value>,
    names: HashMap<String, String>,
    follows: Vec<String>,
    me: Option<String>,
}

fn load_feed() -> Feed {
    let cache = read_json("cache-v1.json");
    let store = read_json("store.json");
    let me = store["settings"]["pubkey"].as_str().map(String::from);
    let mut posts = Vec::new();
    let mut names = HashMap::new();
    let mut follows = Vec::new();
    let mut follow_at = 0;
    for ev in cache["events"].as_array().cloned().unwrap_or_default() {
        match ev["kind"].as_u64() {
            Some(1) => posts.push(ev),
            Some(0) => {
                if let Some(meta) = ev["content"]
                    .as_str()
                    .and_then(|c| serde_json::from_str::<Value>(c).ok())
                {
                    let n = meta["name"]
                        .as_str()
                        .or(meta["display_name"].as_str())
                        .unwrap_or("")
                        .to_string();
                    if !n.is_empty() {
                        names.insert(ev["pubkey"].as_str().unwrap_or("").to_string(), n);
                    }
                }
            }
            Some(3) if ev["pubkey"].as_str() == me.as_deref() => {
                let at = ev["created_at"].as_u64().unwrap_or(0);
                if at >= follow_at {
                    follow_at = at;
                    follows = ev["tags"]
                        .as_array()
                        .cloned()
                        .unwrap_or_default()
                        .iter()
                        .filter(|t| t[0] == "p")
                        .filter_map(|t| t[1].as_str().map(String::from))
                        .collect();
                }
            }
            _ => {}
        }
    }
    posts.sort_by_key(|p| std::cmp::Reverse(p["created_at"].as_u64().unwrap_or(0)));
    Feed {
        posts,
        names,
        follows,
        me,
    }
}

fn reply_to(p: &Value) -> Option<String> {
    let tags = p["tags"].as_array()?;
    let es: Vec<&Value> = tags.iter().filter(|t| t[0] == "e").collect();
    let t = es.iter().find(|t| t[3] == "reply").or(es.first())?;
    t[1].as_str().map(String::from)
}

fn show(f: &Feed, p: &Value) -> Value {
    let pk = p["pubkey"].as_str().unwrap_or("");
    let name = f
        .names
        .get(pk)
        .cloned()
        .unwrap_or_else(|| format!("{}…", &pk[..pk.len().min(8)]));
    json!({ "id": p["id"], "author": name, "created_at": p["created_at"], "text": p["content"], "reply_to": reply_to(p) })
}

fn text(v: Value) -> Value {
    json!({ "content": [{ "type": "text", "text": serde_json::to_string_pretty(&v).unwrap_or_default() }] })
}

fn err(msg: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": msg }], "isError": true })
}

fn tools() -> Value {
    json!([
      { "name": "wave_post_feed", "description": "Recent public posts Wave | Post has on this computer. view: global (everything), following (people the user follows) or mine (the user's own posts).",
        "inputSchema": { "type": "object", "properties": { "view": { "type": "string", "enum": ["global", "following", "mine"] }, "limit": { "type": "integer", "minimum": 1, "maximum": 100 } } } },
      { "name": "wave_post_search", "description": "Search the saved posts by words in the text or author name.",
        "inputSchema": { "type": "object", "properties": { "query": { "type": "string" }, "limit": { "type": "integer", "minimum": 1, "maximum": 100 } }, "required": ["query"] } },
      { "name": "wave_post_thread", "description": "A post with the posts it replies to and the replies under it.",
        "inputSchema": { "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] } },
      { "name": "wave_post_draft", "description": "Leave a draft post (or a reply when reply_to is a post id) for the user. Nothing is posted: the user reviews it in Wave | Post and posts or discards it. Max 280 characters.",
        "inputSchema": { "type": "object", "properties": { "text": { "type": "string" }, "reply_to": { "type": "string" } }, "required": ["text"] } },
      { "name": "wave_post_status", "description": "Unread mentions and new posts from people the user follows, as of the app's last update.",
        "inputSchema": { "type": "object", "properties": {} } }
    ])
}

fn limit(args: &Value, d: usize) -> usize {
    args["limit"].as_u64().map(|n| n.clamp(1, 100) as usize).unwrap_or(d)
}

pub fn call(name: &str, args: &Value) -> Value {
    match name {
        "wave_post_feed" => {
            let f = load_feed();
            let view = args["view"].as_str().unwrap_or("global");
            let list: Vec<Value> = f
                .posts
                .iter()
                .filter(|p| {
                    let pk = p["pubkey"].as_str().unwrap_or("");
                    match view {
                        "following" => f.follows.iter().any(|k| k == pk),
                        "mine" => Some(pk) == f.me.as_deref(),
                        _ => true,
                    }
                })
                .take(limit(args, 30))
                .map(|p| show(&f, p))
                .collect();
            if f.posts.is_empty() {
                return err("no saved feed yet. open Wave | Post once so it can load and save the feed.");
            }
            text(json!(list))
        }
        "wave_post_search" => {
            let f = load_feed();
            let q = args["query"].as_str().unwrap_or("").to_lowercase();
            if q.trim().is_empty() {
                return err("query is empty");
            }
            let list: Vec<Value> = f
                .posts
                .iter()
                .filter(|p| {
                    let name = f
                        .names
                        .get(p["pubkey"].as_str().unwrap_or(""))
                        .map(|s| s.to_lowercase())
                        .unwrap_or_default();
                    p["content"].as_str().unwrap_or("").to_lowercase().contains(&q) || name.contains(&q)
                })
                .take(limit(args, 20))
                .map(|p| show(&f, p))
                .collect();
            text(json!(list))
        }
        "wave_post_thread" => {
            let f = load_feed();
            let id = args["id"].as_str().unwrap_or("");
            let by_id: HashMap<&str, &Value> = f.posts.iter().map(|p| (p["id"].as_str().unwrap_or(""), p)).collect();
            let Some(focus) = by_id.get(id) else {
                return err("that post isn't in the saved feed");
            };
            let mut up = Vec::new();
            let mut cur = reply_to(focus);
            while let Some(pid) = cur {
                let Some(p) = by_id.get(pid.as_str()) else { break };
                up.insert(0, show(&f, p));
                cur = reply_to(p);
                if up.len() > 30 {
                    break;
                }
            }
            let mut replies: Vec<&Value> = f.posts.iter().filter(|p| reply_to(p).as_deref() == Some(id)).collect();
            replies.sort_by_key(|p| p["created_at"].as_u64().unwrap_or(0));
            text(
                json!({ "above": up, "post": show(&f, focus), "replies": replies.iter().map(|p| show(&f, p)).collect::<Vec<_>>() }),
            )
        }
        "wave_post_draft" => {
            let t = args["text"].as_str().unwrap_or("").trim().to_string();
            if t.is_empty() {
                return err("text is empty");
            }
            if t.chars().count() > 280 {
                return err("drafts are limited to 280 characters");
            }
            let path = config_dir().join("cache-agent-drafts.json");
            let mut list: Vec<Value> = std::fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            if list.len() >= 20 {
                return err("there are already 20 drafts waiting for the user");
            }
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            let reply = args["reply_to"]
                .as_str()
                .filter(|s| s.len() == 64 && s.chars().all(|c| c.is_ascii_hexdigit()));
            list.push(json!({ "id": format!("d{now}{}", list.len()), "text": t, "reply_to": reply, "at": now }));
            let _ = std::fs::create_dir_all(config_dir());
            let tmp = path.with_extension("json.tmp");
            if std::fs::write(&tmp, serde_json::to_vec(&list).unwrap_or_default())
                .and_then(|_| std::fs::rename(&tmp, &path))
                .is_err()
            {
                return err("couldn't save the draft");
            }
            text(
                json!({ "saved": true, "note": "the user will see it under drafts in Wave | Post and decide whether to post it" }),
            )
        }
        "wave_post_status" => {
            let s = read_json("cache-status.json");
            if s.is_null() {
                return err("no status yet. open Wave | Post once.");
            }
            text(s)
        }
        _ => err("unknown tool"),
    }
}

fn handle(msg: &Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg["method"].as_str().unwrap_or("");
    let result = match method {
        "initialize" => {
            let v = msg["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18");
            json!({ "protocolVersion": v, "capabilities": { "tools": {} }, "serverInfo": { "name": "wave-post", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "Read the user's Wave | Post feeds and leave drafts. You can't post: every draft waits for the user's OK in the app." })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": tools() }),
        "tools/call" => {
            let name = msg["params"]["name"].as_str().unwrap_or("");
            let args = msg["params"]
                .get("arguments")
                .cloned()
                .unwrap_or(Value::Object(Map::new()));
            call(name, &args)
        }
        _ => {
            id.as_ref()?;
            return Some(
                json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "method not found" } }),
            );
        }
    };
    id.map(|id| json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

pub fn run() {
    let stdin = std::io::stdin();
    let mut out = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => handle(&msg),
            Err(_) => {
                Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "parse error" } }))
            }
        };
        if let Some(r) = reply {
            let _ = writeln!(out, "{r}");
            let _ = out.flush();
        }
    }
}
