import { isIP } from "node:net";

import { ApiError } from "../api-error";
import { commaList } from "./codec";
import type { ProxyNode } from "./types";

// Characters in all keys and values written out in full, as every output does. Outputs end at 1.8 MB, so a source that
// describes more could not be delivered. A 1 MiB YAML source without anchors stays below; 500 nodes, the most Rola
// accepts, could take 4,000 characters each.
const maximumExpandedLength = 2 * 1024 * 1024;
// No protocol has nearly this many options, and later steps compare the keys of a mapping with each other.
const maximumFields = 256;
const controlCharacters = /[\p{Cc}\u2028\u2029]/u;
// PEM blocks span lines, and no line-based output writes them.
const multilineFields = new Set(["certificate", "private-key", "ca", "cert", "key", "tls-auth", "tls-crypt", "tls-crypt-v2"]);

// Mihomo refuses the whole profile over one node it cannot load. The values below are what version 1.19.34 loads.
const nodeTypes = new Set(["ss", "ssr", "socks5", "http", "vmess", "vless", "snell", "trojan", "hysteria", "hysteria2", "wireguard", "tuic", "anytls",
  "shadowquic", "gost-relay", "direct", "dns", "reject", "rematch", "ssh", "mieru", "sudoku", "masque", "trusttunnel", "openvpn", "tailscale", "zerotier", "easytier"]);
const requiredFields: Record<string, string[]> = {
  ss: ["server", "port", "cipher", "password"],
  ssr: ["server", "port", "cipher", "password", "protocol", "obfs"],
  vmess: ["server", "port", "uuid"],
  vless: ["server", "port", "uuid"],
  trojan: ["server", "port", "password"],
  anytls: ["server", "port", "password"],
  snell: ["server", "port", "psk"],
  tuic: ["server", "port"],
  socks5: ["server", "port"],
  http: ["server", "port"],
  hysteria: ["server", "up", "down"],
  hysteria2: ["server"],
  wireguard: ["private-key"],
  ssh: ["server", "port", "username"],
};
const streamCiphers = ["none", "aes-128-cfb", "aes-192-cfb", "aes-256-cfb", "aes-128-ctr", "aes-192-ctr", "aes-256-ctr", "rc4-md5", "chacha20", "chacha20-ietf", "xchacha20"];
const ssrCiphers = new Set([...streamCiphers, "dummy"]);
const ssCiphers = new Set([...streamCiphers, "aes-128-gcm", "aes-192-gcm", "aes-256-gcm", "aes-128-ccm", "aes-192-ccm", "aes-256-ccm", "aes-128-gcm-siv", "aes-256-gcm-siv",
  "chacha20-ietf-poly1305", "xchacha20-ietf-poly1305", "chacha8-ietf-poly1305", "xchacha8-ietf-poly1305", "aegis-128l", "aegis-256", "aez-384", "deoxys-ii-256-128",
  "rabbit128-poly1305", "ascon128", "ascon128a", "lea-128-gcm", "lea-192-gcm", "lea-256-gcm"]);
const ss2022KeyLengths: Record<string, number> = {
  "2022-blake3-aes-128-gcm": 16, "2022-blake3-aes-256-gcm": 32, "2022-blake3-aes-128-ccm": 16, "2022-blake3-aes-256-ccm": 32,
  "2022-blake3-chacha20-poly1305": 32, "2022-blake3-chacha8-poly1305": 32,
};
// V2Ray and Xray write these names for the same ciphers.
const cipherAliases: Record<string, string> = { plain: "none", "chacha20-poly1305": "chacha20-ietf-poly1305", "xchacha20-poly1305": "xchacha20-ietf-poly1305" };
const vmessCiphers = new Set(["auto", "none", "zero", "aes-128-gcm", "chacha20-poly1305", "aes-128-cfb"]);
const ssrProtocols = new Set(["origin", "auth_sha1_v4", "auth_aes128_md5", "auth_aes128_sha1", "auth_chain_a", "auth_chain_b"]);
const ssrObfuscations = new Set(["plain", "http_simple", "http_post", "random_head", "tls1.2_ticket_auth", "tls1.2_ticket_fastauth"]);

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

/** Adds up what a source describes and returns the total so far; refuses a source that passes the limit. */
export function lengthCounter(): (characters: number) => number {
  let total = 0;
  return (characters) => {
    total += characters;
    if (total > maximumExpandedLength) throw new ApiError(413, "source_response_too_large", "Subscription source expands to too much data");
    return total;
  };
}

export function textLength(value: unknown): number {
  return Math.max(1, String(value ?? "").length);
}

/** Outputs indent every line by its depth, so deep values grow far past their source. No client option goes near 16 levels. */
export function nestsTooDeep(value: unknown, levels = 16): boolean {
  return value !== null && typeof value === "object" && (levels === 0 || Object.values(value).some((inner) => nestsTooDeep(inner, levels - 1)));
}

function base64Bytes(value: unknown): number {
  const text = String(value ?? "");
  return text.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/u.test(text) ? atob(text).length : 0;
}

/** Rewrites a node to the form Mihomo loads, or answers undefined for one it cannot load. `count` adds up its source. */
export function readNode(input: ProxyNode, count: (characters: number) => number): ProxyNode | undefined {
  if (nestsTooDeep(input)) return undefined;
  let acceptable = true;
  // Copying also separates nodes that share an anchor, so outputs carry no aliases.
  const node = JSON.parse(JSON.stringify(input, function (this: unknown, key, value: unknown) {
    count((Array.isArray(this) ? 0 : key.length) + (value && typeof value === "object" ? 1 : textLength(value)));
    if (controlCharacters.test(key) || (typeof value === "string" && !multilineFields.has(key) && controlCharacters.test(value))) acceptable = false;
    if (value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > maximumFields) acceptable = false;
    return value;
  })) as ProxyNode;
  return acceptable && nodeTypes.has(node.type) ? loadable(rewritten(node)) : undefined;
}

// Equivalent spellings from other clients and links.
function rewritten(node: ProxyNode): ProxyNode {
  const result: ProxyNode = { ...node };
  if (typeof result.server === "string") result.server = result.server.replace(/^\[(.*)\]$/u, "$1");
  if (typeof result.alpn === "string") result.alpn = commaList(result.alpn);
  const reality = fields(result["reality-opts"]);
  if (reality["public-key"]) {
    result["reality-opts"] = { ...reality, "public-key": String(reality["public-key"]).replaceAll("+", "-").replaceAll("/", "_").replace(/={1,2}$/u, "") };
    if (result.type === "vless" || result.type === "vmess") result.tls = true;
  }
  if (result.type === "ss") {
    const cipher = String(result.cipher ?? "").toLowerCase();
    if (cipher) result.cipher = cipherAliases[cipher] ?? cipher;
  }
  if (result.type === "vmess") {
    result.alterId ??= 0;
    result.cipher = result.cipher === "chacha20-ietf-poly1305" ? "chacha20-poly1305" : result.cipher ?? "auto";
  }
  // Snell carries UDP from version 3, and Mihomo takes a missing version as 1.
  if (result.type === "snell" && Number(result.version || 1) < 3) result.udp = false;
  if (result.type === "hysteria2" && result.obfs === "none") {
    delete result.obfs;
    delete result["obfs-password"];
  }
  if (result.type === "wireguard" && typeof result.reserved === "string" && /^\d+(?:,\d+){2}$/u.test(result.reserved)) result.reserved = result.reserved.split(",").map(Number);
  return result;
}

// Several clients write the address into a line of its own, where a wildcard, comma or prefix would mean something else.
const hostname = /^[\p{L}\p{M}\p{N}._-]+$/u;

function loadable(node: ProxyNode): ProxyNode | undefined {
  if (node.server !== undefined && !isIP(String(node.server)) && !hostname.test(String(node.server))) return undefined;
  if (requiredFields[node.type]?.some((field) => node[field] === undefined || node[field] === null)) return undefined;
  if (Object.entries(node).some(([key, value]) => key.endsWith("-opts") && value !== null && (typeof value !== "object" || Array.isArray(value)))) return undefined;
  if (node.type === "hysteria2" && (node.ports ? !/^[\d\s,/-]+$/u.test(String(node.ports)) : !node.port)) return undefined;
  const reality = fields(node["reality-opts"]);
  if (["vless", "vmess", "trojan"].includes(node.type) && reality["public-key"]
    && (!/^[\w-]{43}$/u.test(String(reality["public-key"])) || !/^(?:[0-9a-f]{2}){0,8}$/iu.test(String(reality["short-id"] ?? "")))) return undefined;
  if (["hysteria", "hysteria2", "tuic"].includes(node.type) && node.fingerprint && !/^[0-9a-f]{64}$/iu.test(String(node.fingerprint).replaceAll(":", "").trim())) return undefined;
  return protocolLoads(node) ? node : undefined;
}

function protocolLoads(node: ProxyNode): boolean {
  const cipher = String(node.cipher);
  if (node.type === "ss") {
    const keyLength = ss2022KeyLengths[cipher];
    const keys = String(node.password).split(":");
    // Only the AES variants take a server key followed by user keys.
    if (keyLength && (keys.some((key) => base64Bytes(key) !== keyLength) || (keys.length > 1 && !cipher.includes("-aes-")))) return false;
    const mode = fields(node["plugin-opts"]).mode;
    if (node.plugin === "obfs" && mode !== "http" && mode !== "tls") return false;
    if ((node.plugin === "v2ray-plugin" || node.plugin === "gost-plugin") && mode !== "websocket") return false;
    return keyLength !== undefined || ssCiphers.has(cipher);
  }
  if (node.type === "ssr") return ssrCiphers.has(cipher) && ssrProtocols.has(String(node.protocol)) && ssrObfuscations.has(String(node.obfs));
  if (node.type === "snell") return Number(node.version || 1) <= 5 || (Number(node.version) === 6 && String(node.psk).length >= 12);
  if (node.type === "vmess") return vmessCiphers.has(cipher.toLowerCase());
  if (node.type === "vless") {
    const flow = String(node.flow ?? "");
    return (flow.length < 16 || flow.startsWith("xtls-rprx-vision")) && /^(?:none)?$|^mlkem768x25519plus\./u.test(String(node.encryption ?? ""))
      && (node.network !== "xhttp" || /^(?:auto|stream-up|stream-one|packet-up)?$/u.test(String(fields(node["xhttp-opts"]).mode ?? "")));
  }
  if (node.type === "hysteria2") return !node.obfs || (["salamander", "gecko"].includes(String(node.obfs)) && Boolean(node["obfs-password"]));
  if (node.type === "wireguard") {
    return [node["private-key"], node["public-key"], node["pre-shared-key"]].every((key) => !key || base64Bytes(key) > 0)
      && Boolean(node.ip || node.ipv6) && [node.ip, node.ipv6].every((address) => !address || /^[\da-f.:]+(?:\/\d+)?$/iu.test(String(address)))
      && (!node.reserved || (Array.isArray(node.reserved) ? node.reserved.length : base64Bytes(node.reserved)) === 3);
  }
  return true;
}
