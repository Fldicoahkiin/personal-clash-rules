import JSON5 from "json5";

import { ApiError } from "../api-error";
import { metadataNamePattern } from "../policy-filters";
import { lengthCounter, readNode } from "./check-node";
import { decodeBase64UrlText, stripUndefined } from "./codec";
import { parseClientProxyLine } from "./parse-client-lines";
import { parseProxyUri } from "./parse-uri";
import { readYaml } from "./source-yaml";
import type { ProxyNode } from "./types";

/** `rejected` counts entries that are meant to be nodes but cannot be read or loaded. */
export type ParsedProxies = { nodes: ProxyNode[]; rejected: number };

// A proxy link in any scheme. A web address is a node only when it parses as one, so notices do not count as lost nodes.
const nodeLink = /^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i;

// Adapted from realchendahuang/sub-store-cloudflare under AGPL-3.0.
function decodeMaybeBase64(raw: string) {
  const text = raw.trim();
  if (looksLikeStructuredSubscription(text)) return raw;

  const decoded = decodeBase64UrlText(text.replace(/\s+/g, ""));
  return looksLikeStructuredSubscription(decoded.trim()) ? decoded : raw;
}

export function parseSourceYaml(content: string): unknown {
  return readYaml(decodeMaybeBase64(content));
}

export function parseSource(content: string): ParsedProxies {
  const parsed = parseProxies(decodeMaybeBase64(content));
  if (parsed.nodes.length === 0) throw noNodes();
  return parsed;
}

/** An airport whose plan ended often answers with notice entries only; those are no nodes to publish. */
export function parseRemoteSource(content: string): ParsedProxies {
  const parsed = parseSource(content);
  if (parsed.nodes.every((node) => metadataNamePattern.test(node.name))) throw noNodes();
  return parsed;
}

function noNodes() {
  return new ApiError(422, "no_nodes_found", "A source returned no supported nodes; the combined profile was not replaced");
}

// `^` tries every line, so the patterns stay within one: `\s` would run over blank lines again from each of them.
function looksLikeStructuredSubscription(text: string) {
  return (
    /^[a-z][a-z0-9+.-]*:\/\//im.test(text)
    || /^[ \t]*(proxies|proxy-groups|rules)[ \t]*:/m.test(text)
    || /^\s*[\[{]/.test(text)
    || /^[ \t]*(shadowsocks|vmess|vless|trojan|http|socks5|anytls)[ \t]*=/im.test(text)
    || /^[^=\n]{1,200}=[ \t]*(ss|shadowsocks|ssr|vmess|vless|trojan|http|https|socks5|socks5-tls|hysteria2|hysteria|anytls|tuic|tuic-v5)[ \t]*,/im.test(text)
  );
}

function parseProxies(raw: string): ParsedProxies {
  const text = raw.trim();
  if (/^\s*[\[{]/.test(text)) return readNodes(jsonProxies(text));
  if (/^[ \t]*proxies[ \t]*:/m.test(text)) return readNodes(yamlProxies(text));
  return readNodes(lineProxies(text));
}

function readNodes(candidates: unknown[]): ParsedProxies {
  const count = lengthCounter();
  const nodes = candidates.flatMap((candidate) => {
    const proxy = normalizeProxy(candidate);
    const node = proxy?.name.trim() ? readNode(proxy, count) : undefined;
    return node ? [node] : [];
  });
  return { nodes, rejected: candidates.length - nodes.length };
}

function jsonProxies(raw: string): unknown[] {
  try {
    const payload = JSON5.parse(raw);
    return Array.isArray(payload) ? payload : Array.isArray(payload.proxies) ? payload.proxies : [];
  } catch {
    return [];
  }
}

function yamlProxies(raw: string): unknown[] {
  try {
    const payload = readYaml(raw) as { proxies?: unknown } | null;
    return Array.isArray(payload?.proxies) ? payload.proxies : [];
  } catch (error) {
    if (error instanceof ApiError) throw error;
    return [];
  }
}

function lineProxies(raw: string): unknown[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith(";") && !/^\[[^\]]+\]$/.test(line))
    .map((line, index) => ({ line, node: parseProxyUri(line, index) || parseClientProxyLine(line, index) }))
    .filter(({ line, node }) => node || nodeLink.test(line))
    .map(({ node }) => node);
}

function normalizeProxy(input: unknown): ProxyNode | undefined {
  if (!input || typeof input !== "object") return undefined;
  const proxy = input as Record<string, unknown>;
  return stripUndefined({
    ...proxy,
    // Broken emoji and line breaks in a name would stop link encoding or split a line.
    name: String(proxy.name || "").replace(/[\p{Cc}\p{Cs}\u2028\u2029]+/gu, " "),
    type: String(proxy.type || ""),
    port: proxy.port === undefined ? undefined : Number(proxy.port),
  });
}
