// Reads a BrainVault v3 card from Theta, ported from wave-desktop src/shared/chain.ts
// (CardReader.read + decodeCardLog). Used only to verify Wave badges (SPEC sec 8); the
// standalone app never mints. Goes through the same route as everything else.
use serde::Serialize;
use serde_json::{json, Value};
use sha3::{Digest, Keccak256};

use crate::fetch;
use crate::net::Route;

pub const RPC_URL: &str = "https://eth-rpc-api.thetatoken.org/rpc";
pub const BRAINVAULT_V3: &str = "0xdb8230f5a2859fca29e0ae6c8521784c1a34dc90";
const EVENT_SIG: &str = "CardMinted(uint256,address,bytes32,bytes32,uint256,bool,bytes32,string[],bytes)";

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CardInfo {
    pub r#ref: String,
    pub creator: String,
    pub text: String,
    pub tags: Vec<String>,
    pub sha_ok: bool,
}

pub fn keccak(data: &[u8]) -> [u8; 32] {
    Keccak256::digest(data).into()
}

fn hex0x(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn from_hex(s: &str) -> Result<Vec<u8>, String> {
    hex::decode(s.trim_start_matches("0x")).map_err(|_| "bad hex from rpc".to_string())
}

fn u256(n: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&n.to_be_bytes());
    w
}

fn word(d: &[u8], i: usize) -> Result<&[u8], String> {
    d.get(32 * i..32 * i + 32).ok_or_else(|| "short abi data".to_string())
}

fn uint(b: &[u8]) -> Result<usize, String> {
    if b.len() != 32 || b[..24].iter().any(|x| *x != 0) {
        return Err("number too large".into());
    }
    let mut n = [0u8; 8];
    n.copy_from_slice(&b[24..]);
    usize::try_from(u64::from_be_bytes(n)).map_err(|_| "number too large".to_string())
}

fn slice(d: &[u8], start: usize, len: usize) -> Result<&[u8], String> {
    d.get(start..start.checked_add(len).ok_or("overflow")?)
        .ok_or_else(|| "short abi data".to_string())
}

pub struct DecodedLog {
    pub id: u64,
    pub creator: String,
    pub content_hash: [u8; 32],
    pub tags: Vec<String>,
    pub content: Vec<u8>,
}

/// Decodes a CardMinted log: topics [sig, id, creator], data
/// (contentHash, supersedes, isPrivate, recipientId, tags offset, content offset, ...).
pub fn decode_card_log(topics: &[String], data_hex: &str) -> Result<DecodedLog, String> {
    if topics.len() < 3 {
        return Err("log has too few topics".into());
    }
    let data = from_hex(data_hex)?;
    let mut content_hash = [0u8; 32];
    content_hash.copy_from_slice(word(&data, 0)?);
    let tags_off = uint(word(&data, 4)?)?;
    let content_off = uint(word(&data, 5)?)?;
    let n_tags = uint(slice(&data, tags_off, 32)?)?;
    if n_tags > 64 {
        return Err("too many tags".into());
    }
    let mut tags = Vec::with_capacity(n_tags);
    for i in 0..n_tags {
        let so = uint(slice(&data, tags_off + 32 + 32 * i, 32)?)?;
        let base = tags_off + 32 + so;
        let ln = uint(slice(&data, base, 32)?)?;
        tags.push(String::from_utf8_lossy(slice(&data, base + 32, ln)?).into_owned());
    }
    let cl = uint(slice(&data, content_off, 32)?)?;
    let content = slice(&data, content_off + 32, cl)?.to_vec();
    let id_bytes = from_hex(&topics[1])?;
    let id = uint(&id_bytes)? as u64;
    let creator_hex = topics[2].trim_start_matches("0x");
    let creator = format!("0x{}", &creator_hex[creator_hex.len().saturating_sub(40)..]).to_lowercase();
    Ok(DecodedLog {
        id,
        creator,
        content_hash,
        tags,
        content,
    })
}

async fn rpc(client: &reqwest::Client, method: &str, params: Value) -> Result<Value, String> {
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
    let res: Value = client
        .post(RPC_URL)
        .json(&body)
        .send()
        .await
        .map_err(|_| "theta rpc unreachable".to_string())?
        .json()
        .await
        .map_err(|_| "bad rpc reply".to_string())?;
    if let Some(e) = res.get("error") {
        return Err(format!("rpc error: {e}"));
    }
    Ok(res.get("result").cloned().unwrap_or(Value::Null))
}

pub fn parse_ref(r: &str) -> Option<u64> {
    let n = r.strip_prefix("v3:")?;
    if n.is_empty() || n.len() > 9 || !n.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    n.parse().ok()
}

pub async fn read_card(r: &str, route: Route) -> Result<CardInfo, String> {
    let id = parse_ref(r).ok_or("not a v3 card ref")?;
    let client = fetch::client(route)?;
    let sel = &keccak(b"cards(uint256)")[..4];
    let mut call = sel.to_vec();
    call.extend_from_slice(&u256(id));
    let res = rpc(
        &client,
        "eth_call",
        json!([{ "to": BRAINVAULT_V3, "data": hex0x(&call) }, "latest"]),
    )
    .await?;
    let d = from_hex(res.as_str().unwrap_or(""))?;
    if d.len() < 160 || word(&d, 0)?.iter().all(|b| *b == 0) {
        return Err(format!("{r} doesn't exist"));
    }
    let mint_block = uint(word(&d, 2)?)? as u64;
    let stored_hash = word(&d, 4)?.to_vec();
    let block = format!("0x{mint_block:x}");
    let topic0 = hex0x(&keccak(EVENT_SIG.as_bytes()));
    let logs = rpc(
        &client,
        "eth_getLogs",
        json!([{ "address": BRAINVAULT_V3, "fromBlock": block, "toBlock": block, "topics": [topic0, hex0x(&u256(id))] }]),
    )
    .await?;
    let log = logs
        .as_array()
        .and_then(|a| a.first())
        .ok_or_else(|| format!("no mint log for {r}"))?;
    let topics: Vec<String> = log["topics"]
        .as_array()
        .map(|a| a.iter().filter_map(|t| t.as_str().map(String::from)).collect())
        .unwrap_or_default();
    let dec = decode_card_log(&topics, log["data"].as_str().unwrap_or(""))?;
    let sha_ok = keccak(&dec.content) == dec.content_hash
        && dec.content_hash.as_slice() == stored_hash.as_slice()
        && dec.id == id;
    Ok(CardInfo {
        r#ref: format!("v3:{id}"),
        creator: dec.creator,
        text: String::from_utf8_lossy(&dec.content).into_owned(),
        tags: dec.tags,
        sha_ok,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pad(b: &[u8]) -> Vec<u8> {
        let mut v = b.to_vec();
        while !v.len().is_multiple_of(32) {
            v.push(0);
        }
        v
    }

    /// ABI-encodes (bytes32 contentHash, uint supersedes, bool isPrivate, bytes32 recipient,
    /// string[] tags, bytes content) the way the contract emits it.
    fn encode(tags: &[&str], content: &[u8]) -> Vec<u8> {
        let head_words = 6;
        let mut tags_enc = u256(tags.len() as u64).to_vec();
        let mut tails: Vec<u8> = Vec::new();
        let mut off = 32 * tags.len();
        for t in tags {
            tags_enc.extend_from_slice(&u256(off as u64));
            let mut s = u256(t.len() as u64).to_vec();
            s.extend(pad(t.as_bytes()));
            off += s.len();
            tails.extend(s);
        }
        tags_enc.extend(tails);
        let tags_off = 32 * head_words;
        let content_off = tags_off + tags_enc.len();
        let mut d = keccak(content).to_vec();
        d.extend_from_slice(&u256(0));
        d.extend_from_slice(&u256(0));
        d.extend_from_slice(&[0u8; 32]);
        d.extend_from_slice(&u256(tags_off as u64));
        d.extend_from_slice(&u256(content_off as u64));
        d.extend(tags_enc);
        d.extend_from_slice(&u256(content.len() as u64));
        d.extend(pad(content));
        d
    }

    #[test]
    fn decodes_a_card_minted_log() {
        let content = br#"{"schema":"wave.post.pin/1","event":{}}"#;
        let data = encode(
            &[
                "wavepost",
                "wavepost:pin",
                "wp:0123456789abcdef0123456789abcdef01234567",
            ],
            content,
        );
        let topics = vec![
            hex0x(&keccak(EVENT_SIG.as_bytes())),
            hex0x(&u256(412)),
            "0x000000000000000000000000AbCdEf0123456789abcdef0123456789ABCDEF01".to_string(),
        ];
        let d = decode_card_log(&topics, &hex0x(&data)).unwrap();
        assert_eq!(d.id, 412);
        assert_eq!(d.creator, "0xabcdef0123456789abcdef0123456789abcdef01");
        assert_eq!(
            d.tags,
            vec![
                "wavepost",
                "wavepost:pin",
                "wp:0123456789abcdef0123456789abcdef01234567"
            ]
        );
        assert_eq!(d.content, content.to_vec());
        assert_eq!(keccak(&d.content), d.content_hash);
    }

    #[test]
    fn rejects_truncated_data_and_bad_refs() {
        let topics = vec!["0x00".to_string(), hex0x(&u256(1)), hex0x(&u256(1))];
        assert!(decode_card_log(&topics, "0x1234").is_err());
        assert_eq!(parse_ref("v3:356"), Some(356));
        assert_eq!(parse_ref("v3:"), None);
        assert_eq!(parse_ref("v2:12"), None);
        assert_eq!(parse_ref("v3:12a"), None);
        assert_eq!(parse_ref("v3:1234567890"), None);
    }
}
