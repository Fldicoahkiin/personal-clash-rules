import { stringify as stringifyYaml } from "yaml";

import { mihomoProxyGroups } from "../../config/mihomo-policy";
import { ApiError } from "../api-error";
import { hostPort, stringSetting, stripUndefined } from "./codec";
import type { ProxyNode } from "./types";

// Adapted from realchendahuang/sub-store-cloudflare under AGPL-3.0.
export function renderSurgeProxies(proxies: ProxyNode[]) {
  return renderTextProxyList(proxies, "surge", (proxy) => toSurgeProxyLine(proxy, "surge"));
}

export function renderSurfboardProxies(proxies: ProxyNode[]) {
  return renderTextProxyList(proxies, "surfboard", toSurfboardProxyLine);
}

export function renderLoonProxies(proxies: ProxyNode[]) {
  return renderTextProxyList(proxies, "loon", toLoonProxyLine);
}

export function renderQxProxies(proxies: ProxyNode[]) {
  return renderTextProxyList(proxies, "qx", toQxProxyLine);
}

function renderTextProxyList(proxies: ProxyNode[], target: string, producer: (proxy: ProxyNode) => string | undefined) {
  const lines = proxies.map(producer).filter((line): line is string => Boolean(line));
  if (lines.length === 0) throw new ApiError(422, "target_unsupported", `${target} could not represent the normalized nodes`);
  return lines.join("\n");
}

export function renderEgernYaml(proxies: ProxyNode[]) {
  const list = proxies.map(toEgernProxy).filter((proxy) => Boolean(proxy));
  if (list.length === 0) throw new ApiError(422, "target_unsupported", "egern could not represent the normalized nodes");
  return stringifyYaml({ proxies: list });
}

function toSurgeProxyLine(proxy: ProxyNode, client: "surge" | "surfboard") {
  const base = `${proxy.name}=${surgeType(proxy)},${proxy.server},${proxy.port}`;
  const pin = certFingerprint(proxy);
  // Surge checks nothing while skip-cert-verify is on, a pin included.
  const entries = commonTextOptions(client === "surge" && pin ? { ...proxy, "skip-cert-verify": false } : proxy);
  entries.push(["server-cert-fingerprint-sha256", pin]);

  if (proxy.type === "ss") {
    entries.unshift(["encrypt-method", proxy.cipher || "none"], ["password", proxy.password]);
    appendPluginOptions(entries, proxy, "surge");
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "vmess") {
    // alterId 0 is the AEAD handshake; vmess-aead defaults to false in Surge and true in Surfboard.
    entries.unshift(
      ["username", proxy.uuid], ["encrypt-method", surgeVmessCipher(proxy.cipher)], ["tls", proxy.tls], ["sni", proxy.servername],
      ["vmess-aead", !isLegacyVmess(proxy)],
    );
    appendSurgeWebSocket(entries, proxy);
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "vless") {
    const realityOpts = proxy["reality-opts"] as Record<string, unknown> | undefined;
    const grpcOpts = proxy["grpc-opts"] as { "grpc-service-name"?: unknown } | undefined;
    entries.unshift(
      ["username", proxy.uuid], ["flow", proxy.flow], ["sni", proxy.servername], ["tls", realityOpts ? undefined : proxy.tls],
      ["reality-public-key", realityOpts?.["public-key"]], ["reality-short-id", realityOpts?.["short-id"]],
    );
    appendSurgeWebSocket(entries, proxy);
    if (proxy.network === "grpc") entries.push(["grpc", true], ["grpc-service-name", grpcOpts?.["grpc-service-name"]]);
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "trojan") {
    entries.unshift(["password", proxy.password], ["sni", proxy.sni || proxy.servername]);
    appendSurgeWebSocket(entries, proxy);
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "http" || proxy.type === "socks5") {
    // Surfboard documents credentials only as positional fields.
    if (client === "surfboard") {
      entries.unshift(["sni", proxy.sni || proxy.servername]);
      const credentials = proxy.username ? `,${positionalValue(proxy.username)},${positionalValue(proxy.password)}` : "";
      return joinTextProxy(`${base}${credentials}`, entries);
    }
    entries.unshift(["username", proxy.username], ["password", proxy.password], ["tls", proxy.tls], ["sni", proxy.sni || proxy.servername]);
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "hysteria2") {
    entries.unshift(["password", proxy.password], ["sni", proxy.sni]);
    if (proxy.obfs === "salamander") entries.push(["salamander-password", proxy["obfs-password"]]);
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "tuic") {
    entries.unshift(["uuid", proxy.uuid], ["password", proxy.password], ["sni", proxy.sni]);
    return joinTextProxy(`${proxy.name}=tuic-v5,${proxy.server},${proxy.port}`, entries);
  }
  if (proxy.type === "anytls") {
    entries.unshift(["sni", proxy.sni || proxy.servername]);
    if (client === "surfboard") return joinTextProxy(`${base},${positionalValue(proxy.password)}`, entries);
    entries.unshift(["password", proxy.password]);
    return joinTextProxy(base, entries);
  }
  if (proxy.type === "snell") {
    entries.unshift(["psk", proxy.psk || proxy.password], ["version", proxy.version || 3]);
    return joinTextProxy(`${proxy.name}=snell,${proxy.server},${proxy.port}`, entries);
  }
  return undefined;
}

function toSurfboardProxyLine(proxy: ProxyNode) {
  return ["ss", "vmess", "vless", "trojan", "http", "socks5", "hysteria2", "tuic", "anytls"].includes(proxy.type)
    ? toSurgeProxyLine(proxy, "surfboard")
    : undefined;
}

// Transports each client documents besides plain TCP and TLS. A node on another one cannot connect, so it is left out.
const textTransports: Record<"surge" | "loon" | "qx", Record<string, string[]>> = {
  surge: { vmess: ["ws"], vless: ["ws", "grpc"], trojan: ["ws"] }, // Surfboard documents the same set.
  loon: { vmess: ["ws", "grpc"], vless: ["ws", "grpc"], trojan: ["ws", "grpc"] },
  qx: { vmess: ["ws"], vless: ["ws"], trojan: ["ws"] },
};

export function canCarryTransport(proxy: ProxyNode, client: keyof typeof textTransports): boolean {
  const transports = textTransports[client][proxy.type];
  return !transports || !proxy.network || proxy.network === "tcp" || transports.includes(String(proxy.network));
}

// Surge lists aes-128-gcm and chacha20-ietf-poly1305; other VMess ciphers fall back to its default.
function surgeVmessCipher(cipher: unknown) {
  if (cipher === "aes-128-gcm") return cipher;
  return cipher === "chacha20-poly1305" || cipher === "chacha20-ietf-poly1305" ? "chacha20-ietf-poly1305" : undefined;
}

function surgeType(proxy: ProxyNode) {
  if (proxy.type === "socks5") return proxy.tls ? "socks5-tls" : "socks5";
  if (proxy.type === "http") return proxy.tls ? "https" : "http";
  return proxy.type;
}

function toLoonProxyLine(proxy: ProxyNode) {
  const { name } = proxy;
  // Loon calls the UDP switch `udp` and pins the server certificate with tls-cert-sha256.
  const entries = commonTextOptions(proxy).map(([key, value]): [string, unknown] => [key === "udp-relay" ? "udp" : key, value]);
  entries.push(["tls-cert-sha256", certFingerprint(proxy)]);

  if (proxy.type === "ss") {
    appendPluginOptions(entries, proxy, "loon");
    return joinTextProxy(`${name}=Shadowsocks,${proxy.server},${proxy.port},${proxy.cipher || "none"},${quoteTextValue(proxy.password)}`, entries);
  }
  if (proxy.type === "ssr") {
    return joinTextProxy(
      `${name}=shadowsocksr,${proxy.server},${proxy.port},${proxy.cipher || "aes-256-cfb"},${quoteTextValue(proxy.password)},${proxy.protocol || "origin"},${proxy.obfs || "plain"}`,
      entries,
    );
  }
  if (proxy.type === "vmess" || proxy.type === "vless") {
    entries.unshift(["transport", proxy.network || "tcp"], ["over-tls", proxy.tls], ["sni", proxy.servername], ["flow", proxy.flow]);
    if (proxy.type === "vmess") entries.push(["alterId", Number(proxy.alterId ?? 0)]);
    appendLoonTransport(entries, proxy);
    appendRealityOptions(entries, proxy);
    const head = proxy.type === "vmess"
      ? `${name}=VMess,${proxy.server},${proxy.port},${proxy.cipher === "chacha20-poly1305" ? "chacha20-ietf-poly1305" : proxy.cipher || "auto"}`
      : `${name}=VLESS,${proxy.server},${proxy.port}`;
    return joinTextProxy(`${head},${quoteTextValue(proxy.uuid)}`, entries);
  }
  if (proxy.type === "trojan" || proxy.type === "anytls") {
    entries.unshift(["transport", proxy.type === "trojan" ? proxy.network : undefined], ["sni", proxy.sni || proxy.servername]);
    if (proxy.type === "trojan") appendLoonTransport(entries, proxy);
    appendRealityOptions(entries, proxy);
    return joinTextProxy(`${name}=${proxy.type === "trojan" ? "Trojan" : "AnyTLS"},${proxy.server},${proxy.port},${quoteTextValue(proxy.password)}`, entries);
  }
  if (proxy.type === "http" || proxy.type === "socks5") {
    const type = proxy.type === "socks5" ? "socks5" : proxy.tls ? "https" : "http";
    const credentials = proxy.username ? `,${positionalValue(proxy.username)},${quoteTextValue(proxy.password)}` : "";
    entries.unshift(["over-tls", proxy.type === "socks5" ? proxy.tls : undefined], ["sni", proxy.sni || proxy.servername]);
    return joinTextProxy(`${name}=${type},${proxy.server},${proxy.port}${credentials}`, entries);
  }
  if (proxy.type === "hysteria2") {
    entries.unshift(["sni", proxy.sni], ["salamander-password", proxy.obfs === "salamander" ? proxy["obfs-password"] : undefined]);
    return joinTextProxy(`${name}=Hysteria2,${proxy.server},${proxy.port},${quoteTextValue(proxy.password)}`, entries);
  }
  return undefined;
}

// Quantumult X has no skip flag or plain ALPN list: a TLS node states tls-verification, which a certificate pin also needs.
function toQxProxyLine(proxy: ProxyNode) {
  const entries = commonTextOptions(proxy).filter(([key]) => key !== "skip-cert-verify" && key !== "alpn");
  const reality = Boolean((proxy["reality-opts"] as Record<string, unknown> | undefined)?.["public-key"]);
  const pin = certFingerprint(proxy);
  const verification: Array<[string, unknown]> = reality ? [] : [["tls-verification", Boolean(pin) || !proxy["skip-cert-verify"]], ["tls-cert-sha256", pin]];
  const tag: [string, unknown] = ["tag", sanitizeQxTag(proxy.name)];

  if (proxy.type === "ss") {
    entries.unshift(["method", proxy.cipher || "none"], ["password", proxy.password]);
    appendQxObfs(entries, proxy);
    return joinTextProxy(`shadowsocks=${hostPort(proxy)}`, [...entries, tag]);
  }
  if (proxy.type === "ssr") {
    entries.unshift(["method", proxy.cipher || "aes-256-cfb"], ["password", proxy.password], ["ssr-protocol", proxy.protocol || "origin"], ["obfs", proxy.obfs || "plain"]);
    return joinTextProxy(`shadowsocks=${hostPort(proxy)}`, [...entries, tag]);
  }
  if (proxy.type === "vmess" || proxy.type === "vless") {
    entries.unshift(["method", proxy.type === "vmess" ? qxVmessCipher(proxy.cipher) : "none"], ["password", proxy.uuid]);
    appendQxTransport(entries, proxy);
    if (proxy.type === "vless") entries.push(["vless-flow", proxy.flow]);
    else if (isLegacyVmess(proxy)) entries.push(["aead", false]);
    appendQxRealityOptions(entries, proxy);
    return joinTextProxy(`${proxy.type}=${hostPort(proxy)}`, [...entries, ...(proxy.tls ? verification : []), tag]);
  }
  if (proxy.type === "trojan" || proxy.type === "anytls") {
    const host = proxy.sni || proxy.servername;
    if (proxy.type === "trojan" && proxy.network === "ws") appendQxTransport(entries, { ...proxy, tls: true, servername: host });
    else entries.unshift(["over-tls", true], ["tls-host", host]);
    entries.unshift(["password", proxy.password]);
    appendQxRealityOptions(entries, proxy);
    return joinTextProxy(`${proxy.type}=${hostPort(proxy)}`, [...entries, ...verification, tag]);
  }
  if (proxy.type === "http" || proxy.type === "socks5") {
    entries.unshift(["username", proxy.username], ["password", proxy.password], ["over-tls", proxy.tls]);
    return joinTextProxy(`${proxy.type === "socks5" ? "socks5" : "http"}=${hostPort(proxy)}`, [...entries, ...(proxy.tls ? verification : []), tag]);
  }
  if (proxy.type === "hysteria2") {
    entries.unshift(["password", proxy.password], ["tls-host", proxy.sni]);
    if (proxy.obfs === "salamander") entries.push(["salamander-password", proxy["obfs-password"]]);
    return joinTextProxy(`hysteria2=${hostPort(proxy)}`, [...entries, ...verification, tag]);
  }
  return undefined;
}

// The sample configuration lists these three; the client picks the cipher, so `auto` becomes a listed one.
function qxVmessCipher(cipher: unknown) {
  return cipher === "none" || cipher === "chacha20-poly1305" ? cipher : "aes-128-gcm";
}

// Egern keys each node by its protocol and keeps TLS for VMess and VLESS inside `transport`.
export function egernCanRepresent(proxy: ProxyNode): boolean {
  if (proxy.type === "vmess" || proxy.type === "vless") return egernTransport(proxy) !== null;
  if (proxy.type === "trojan") return !proxy.network || proxy.network === "tcp" || proxy.network === "ws";
  return true;
}

function toEgernProxy(proxy: ProxyNode) {
  const base = { name: proxy.name, server: proxy.server, port: proxy.port };
  const relay = { tfo: proxy.tfo, udp_relay: proxy.udp };
  const tls = { sni: proxy.sni || proxy.servername, skip_tls_verify: proxy["skip-cert-verify"], fingerprint_sha256: proxy.fingerprint };

  if (proxy.type === "ss") {
    return { shadowsocks: stripUndefined({ ...base, method: proxy.cipher, password: proxy.password, ...relay }) };
  }
  if (proxy.type === "vmess") {
    return { vmess: stripUndefined({
      ...base, user_id: proxy.uuid, security: proxy.cipher || "auto", legacy: isLegacyVmess(proxy) || undefined,
      ...relay, transport: egernTransport(proxy) ?? undefined,
    }) };
  }
  if (proxy.type === "vless") {
    return { vless: stripUndefined({ ...base, user_id: proxy.uuid, flow: proxy.flow, ...relay, transport: egernTransport(proxy) ?? undefined }) };
  }
  if (proxy.type === "trojan") {
    const wsOpts = proxy["ws-opts"] as { path?: unknown; headers?: Record<string, unknown> } | undefined;
    return { trojan: stripUndefined({
      ...base, password: proxy.password, ...tls, reality: egernRealityOptions(proxy), ...relay,
      websocket: proxy.network === "ws" ? stripUndefined({ path: wsOpts?.path || "/", host: wsHeaderHost(wsOpts) }) : undefined,
    }) };
  }
  if (proxy.type === "anytls") {
    // Egern skips verification for AnyTLS when the field is absent, unlike its other protocols.
    return { anytls: stripUndefined({
      ...base, password: proxy.password, ...tls, skip_tls_verify: Boolean(proxy["skip-cert-verify"]), reality: egernRealityOptions(proxy), ...relay,
    }) };
  }
  if (proxy.type === "hysteria2") {
    return { hysteria2: stripUndefined({ ...base, auth: proxy.password, ...tls, obfs: proxy.obfs, obfs_password: proxy["obfs-password"] }) };
  }
  if (proxy.type === "tuic") {
    return { tuic: stripUndefined({
      ...base, uuid: proxy.uuid, password: proxy.password, ...tls,
      alpn: Array.isArray(proxy.alpn) ? proxy.alpn : undefined, udp_relay_mode: proxy["udp-relay-mode"],
    }) };
  }
  if (proxy.type === "http") {
    return proxy.tls
      ? { https: stripUndefined({ ...base, username: proxy.username, password: proxy.password, ...tls, tfo: proxy.tfo }) }
      : { http: stripUndefined({ ...base, username: proxy.username, password: proxy.password, tfo: proxy.tfo }) };
  }
  if (proxy.type === "socks5") {
    return proxy.tls
      ? { socks5_tls: stripUndefined({ ...base, username: proxy.username, password: proxy.password, ...tls, ...relay }) }
      : { socks5: stripUndefined({ ...base, username: proxy.username, password: proxy.password, ...relay }) };
  }
  if (proxy.type === "wireguard") {
    return { wireguard: stripUndefined({
      ...base, private_key: proxy["private-key"], peer_public_key: proxy["public-key"], preshared_key: proxy["pre-shared-key"],
      reserved: Array.isArray(proxy.reserved) ? proxy.reserved : undefined, local_ipv4: proxy.ip, local_ipv6: proxy.ipv6, mtu: proxy.mtu,
    }) };
  }
  return undefined;
}

function egernTransport(proxy: ProxyNode): Record<string, unknown> | undefined | null {
  const wsOpts = proxy["ws-opts"] as { path?: unknown; headers?: Record<string, unknown> } | undefined;
  const grpcOpts = proxy["grpc-opts"] as { "grpc-service-name"?: unknown } | undefined;
  const tls = stripUndefined({ sni: proxy.servername, skip_tls_verify: proxy["skip-cert-verify"], fingerprint_sha256: proxy.fingerprint });
  if (!proxy.network || proxy.network === "tcp") {
    return proxy.tls ? { tls: stripUndefined({ ...tls, reality: egernRealityOptions(proxy) }) } : undefined;
  }
  if (proxy.network === "ws") {
    const ws = stripUndefined({ path: wsOpts?.path || "/", headers: wsOpts?.headers });
    return proxy.tls ? { wss: { ...ws, ...tls } } : { ws };
  }
  if (proxy.network === "grpc" && proxy.tls) {
    return { grpc: stripUndefined({ service_name: grpcOpts?.["grpc-service-name"] || undefined, ...tls, reality: egernRealityOptions(proxy) }) };
  }
  return null;
}

function egernRealityOptions(proxy: ProxyNode) {
  const realityOpts = proxy["reality-opts"] as Record<string, unknown> | undefined;
  return realityOpts?.["public-key"] ? stripUndefined({ public_key: realityOpts["public-key"], short_id: realityOpts["short-id"] }) : undefined;
}

function commonTextOptions(proxy: ProxyNode): Array<[string, unknown]> {
  return [
    ["skip-cert-verify", proxy["skip-cert-verify"]],
    ["udp-relay", proxy.udp],
    ["fast-open", proxy.tfo || proxy["fast-open"]],
    ["alpn", formatAlpn(proxy.alpn)],
  ];
}

function appendSurgeWebSocket(entries: Array<[string, unknown]>, proxy: ProxyNode) {
  const wsOpts = proxy["ws-opts"] as { path?: unknown; headers?: Record<string, unknown> } | undefined;
  if (proxy.network !== "ws") return;
  const host = wsHeaderHost(wsOpts);
  entries.push(["ws", true], ["ws-path", wsOpts?.path || "/"], ["ws-headers", host ? `Host:${host}` : undefined]);
}

function appendLoonTransport(entries: Array<[string, unknown]>, proxy: ProxyNode) {
  const wsOpts = proxy["ws-opts"] as { path?: unknown; headers?: Record<string, unknown> } | undefined;
  const grpcOpts = proxy["grpc-opts"] as { "grpc-service-name"?: unknown } | undefined;
  if (proxy.network === "ws") entries.push(["path", wsOpts?.path || "/"], ["host", wsHeaderHost(wsOpts)]);
  if (proxy.network === "grpc") entries.push(["grpc-service-name", grpcOpts?.["grpc-service-name"]]);
}

function appendPluginOptions(entries: Array<[string, unknown]>, proxy: ProxyNode, target: "surge" | "loon") {
  const pluginOpts = proxy["plugin-opts"] as Record<string, unknown> | undefined;
  if (proxy.plugin !== "obfs" || !pluginOpts) return;
  if (target === "surge") {
    entries.push(["obfs", pluginOpts.mode], ["obfs-host", pluginOpts.host], ["obfs-uri", pluginOpts.path]);
  } else {
    entries.push(["obfs-name", pluginOpts.mode], ["obfs-host", pluginOpts.host], ["obfs-uri", pluginOpts.path]);
  }
}

function appendRealityOptions(entries: Array<[string, unknown]>, proxy: ProxyNode) {
  const realityOpts = proxy["reality-opts"] as Record<string, unknown> | undefined;
  entries.push(["public-key", realityOpts?.["public-key"]], ["short-id", realityOpts?.["short-id"]]);
}

function appendQxRealityOptions(entries: Array<[string, unknown]>, proxy: ProxyNode) {
  const realityOpts = proxy["reality-opts"] as Record<string, unknown> | undefined;
  entries.push(["reality-base64-pubkey", realityOpts?.["public-key"]], ["reality-hex-shortid", realityOpts?.["short-id"]]);
}

function appendQxObfs(entries: Array<[string, unknown]>, proxy: ProxyNode) {
  const pluginOpts = proxy["plugin-opts"] as Record<string, unknown> | undefined;
  if (proxy.plugin === "obfs" && pluginOpts) entries.push(["obfs", pluginOpts.mode], ["obfs-host", pluginOpts.host], ["obfs-uri", pluginOpts.path]);
}

function appendQxTransport(entries: Array<[string, unknown]>, proxy: ProxyNode) {
  if (proxy.network !== "ws") {
    if (proxy.tls) entries.push(["obfs", "over-tls"], ["obfs-host", proxy.servername]);
    return;
  }
  const wsOpts = proxy["ws-opts"] as { path?: unknown; headers?: Record<string, unknown> } | undefined;
  entries.push(["obfs", proxy.tls ? "wss" : "ws"], ["obfs-uri", wsOpts?.path || "/"], ["obfs-host", wsHeaderHost(wsOpts) || proxy.servername]);
}

function joinTextProxy(base: string, entries: Array<[string, unknown]>) {
  const suffix = entries
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([key, value]) => `${key}=${formatTextOptionValue(value)}`)
    .join(",");
  return suffix ? `${base},${suffix}` : base;
}

function formatTextOptionValue(value: unknown) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return quoteTextValue(value.join(","));
  const text = String(value);
  return /[,\s"]/.test(text) ? quoteTextValue(text) : text;
}

function quoteTextValue(value: unknown) {
  return `"${String(value || "").replace(/"/g, '\\"')}"`;
}

// Inside a comma-separated line an unquoted `=` would read as an option name.
function positionalValue(value: unknown) {
  const text = String(value ?? "");
  return text.includes("=") ? quoteTextValue(text) : formatTextOptionValue(text);
}

// A non-zero alterId means the server still uses the handshake from before AEAD.
function isLegacyVmess(proxy: ProxyNode) {
  return Number(proxy.alterId) > 0;
}

function certFingerprint(proxy: ProxyNode) {
  return typeof proxy.fingerprint === "string" && proxy.fingerprint ? proxy.fingerprint.replace(/:/g, "").toLowerCase() : undefined;
}

// A line opening with `[`, `#`, `;` or `//` reads as a section or a comment, so names lose those openings.
function sanitizeTextProxyName(name: string) {
  return name.replace(/[=,\r\n]/g, " ").replace(/^\s*\[([^\]]*)\]/u, "$1").replace(/^[\s[#;/]+/u, "").trim() || "proxy";
}

/** Nodes named the way Surge, Surfboard and Loon can write them. Two names may clean to one, or to a group's name. */
export function withTextNames(proxies: ProxyNode[]): ProxyNode[] {
  const taken = new Set(["DIRECT", "REJECT", ...mihomoProxyGroups.map((group) => group.name)]);
  return proxies.map((proxy) => {
    const base = sanitizeTextProxyName(proxy.name);
    let name = base;
    for (let suffix = 2; taken.has(name); suffix += 1) name = `${base} · ${suffix}`;
    taken.add(name);
    return { ...proxy, name };
  });
}

function sanitizeQxTag(name: string) {
  return name.replace(/[,\r\n]/g, " ").trim() || "proxy";
}

function wsHeaderHost(wsOpts: { headers?: Record<string, unknown> } | undefined) {
  return wsOpts?.headers?.Host || wsOpts?.headers?.host;
}

function formatAlpn(value: unknown) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean).join(",");
  return stringSetting(value);
}
