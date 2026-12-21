import { boolParam, commaList, decodeBase64UrlText, numberOrUndefined, stripUndefined } from "./codec";
import type { ProxyNode } from "./types";

// Adapted from realchendahuang/sub-store-cloudflare under AGPL-3.0.
export function parseProxyUri(line: string, index: number): ProxyNode | undefined {
  try {
    line = line.replace(/^[a-z][a-z0-9+.-]*:\/\//i, (scheme) => scheme.toLowerCase());
    if (line.startsWith("vless://")) return parseVless(line, index);
    if (line.startsWith("anytls://")) return parseAnytls(line, index);
    if (line.startsWith("hysteria://") || line.startsWith("hy://")) return parseHysteria(line, index);
    if (line.startsWith("hysteria2://") || line.startsWith("hy2://")) return parseHysteria2(line, index);
    if (line.startsWith("trojan://")) return parseTrojan(line, index);
    if (line.startsWith("vmess://")) return parseVmess(line, index);
    if (line.startsWith("ss://")) return parseShadowsocks(line, index);
    if (line.startsWith("ssr://")) return parseShadowsocksR(line, index);
    if (line.startsWith("socks://") || line.startsWith("socks5://") || line.startsWith("socks5+tls://")) return parseSocks(line, index);
    if (line.startsWith("tuic://")) return parseTuic(line, index);
    if (line.startsWith("wireguard://") || line.startsWith("wg://")) return parseWireGuard(line, index);
    if (line.startsWith("http://") || line.startsWith("https://")) return parseHttpProxy(line, index);
    return undefined;
  } catch {
    return undefined;
  }
}

// Some links leave a bare "%" in a name or password ("50% off"); it stands for itself.
function decodeUriText(value: string) {
  try {
    return decodeURIComponent(value.replace(/%(?![0-9a-f]{2})/gi, "%25"));
  } catch {
    return value;
  }
}

function uriName(line: string, fallback: string) {
  const start = line.indexOf("#");
  return decodeUriText(start === -1 ? "" : line.slice(start + 1)) || fallback;
}

type LinkTransport = { type?: string; headerType?: string; path?: string; host?: string; serviceName?: string; mode?: string };

// Links use Xray's transport names: "raw" is plain TCP and "http" is HTTP/2. Mihomo reaches HTTP upgrade through ws.
function mihomoTransport({ type, headerType, path, host, serviceName, mode }: LinkTransport) {
  const network = !type || type === "raw" ? "tcp" : type;
  if (network === "ws" || network === "httpupgrade") {
    return { network: "ws", "ws-opts": stripUndefined({
      path: path || "/", headers: host === undefined ? {} : { Host: host }, "v2ray-http-upgrade": network === "httpupgrade" || undefined,
    }) };
  }
  if (network === "grpc") return { network, "grpc-opts": { "grpc-service-name": serviceName || "" } };
  if (network === "http" || network === "h2") return { network: "h2", "h2-opts": stripUndefined({ path: path || "/", host: commaList(host || null) }) };
  if (network === "tcp" && headerType === "http") return { network: "http", "http-opts": { path: [path || "/"], headers: host ? { Host: [host] } : {} } };
  if (network === "xhttp") return { network, "xhttp-opts": stripUndefined({ path, host, mode }) };
  return { network };
}

function parseUriTransport(params: URLSearchParams) {
  const read = (key: string) => params.get(key) || undefined;
  const { network, ...options } = mihomoTransport({
    type: read("type"), headerType: read("headerType"), path: read("path"), host: read("host"), serviceName: read("serviceName"), mode: read("mode"),
  });
  return stripUndefined({
    network,
    alpn: commaList(params.get("alpn")),
    "skip-cert-verify": boolParam(params.get("insecure") || params.get("allowInsecure")),
    ...options,
  });
}

function parseVless(line: string, index: number): ProxyNode {
  const url = new URL(line);
  const params = url.searchParams;
  const publicKey = params.get("pbk") || params.get("public-key");
  const shortId = params.get("sid") || params.get("short-id");
  const security = params.get("security") || (publicKey ? "reality" : "none");

  return stripUndefined({
    name: uriName(line, `vless-${index + 1}`),
    type: "vless",
    server: url.hostname,
    port: Number(url.port || 443),
    uuid: decodeUriText(url.username),
    udp: true,
    flow: params.get("flow") || undefined,
    tls: security !== "none",
    servername: params.get("sni") || undefined,
    encryption: params.get("encryption") || "none",
    "client-fingerprint": params.get("fp") || "chrome",
    "reality-opts": publicKey ? stripUndefined({ "public-key": publicKey, "short-id": shortId, "spider-x": params.get("spx") || "/" }) : undefined,
    ...parseUriTransport(params),
  });
}

function parseAnytls(line: string, index: number): ProxyNode {
  const url = new URL(line);
  const params = url.searchParams;
  return stripUndefined({
    name: uriName(line, `anytls-${index + 1}`),
    type: "anytls",
    server: url.hostname,
    port: Number(url.port || 443),
    password: decodeUriText(url.username),
    sni: params.get("sni") || params.get("peer") || undefined,
    "skip-cert-verify": boolParam(params.get("insecure") || params.get("allowInsecure")),
    "client-fingerprint": params.get("fp") || "chrome",
  });
}

function parseHysteria2(line: string, index: number): ProxyNode {
  // The port may be a list with ranges to hop over, which URL does not accept.
  const hopping = line.match(/^([^/]+:\/\/[^/?#]*:)(\d+[-,][\d,-]*)(?=[/?#]|$)/);
  const single = hopping ? `${hopping[1]}${parseInt(hopping[2], 10)}${line.slice(hopping[0].length)}` : line;
  const url = new URL(single.replace(/^hy2:\/\//, "hysteria2://"));
  const params = url.searchParams;
  return stripUndefined({
    name: uriName(line, `hysteria2-${index + 1}`),
    type: "hysteria2",
    server: url.hostname,
    port: Number(url.port || 443),
    password: decodeUriText(url.password ? `${url.username}:${url.password}` : url.username),
    sni: params.get("sni") || params.get("peer") || undefined,
    "skip-cert-verify": boolParam(params.get("insecure") || params.get("allowInsecure")),
    obfs: params.get("obfs") || undefined,
    "obfs-password": params.get("obfs-password") || params.get("salamander-password") || undefined,
    ports: hopping?.[2] || params.get("mport") || undefined,
    fingerprint: params.get("pinSHA256") || undefined,
    "hop-interval": numberOrUndefined(params.get("hop-interval")),
    alpn: commaList(params.get("alpn")),
  });
}

function parseHysteria(line: string, index: number): ProxyNode {
  const url = new URL(line.replace(/^hy:\/\//, "hysteria://"));
  const params = url.searchParams;
  return stripUndefined({
    name: uriName(line, `hysteria-${index + 1}`),
    type: "hysteria",
    server: url.hostname,
    port: Number(url.port || 443),
    auth_str: decodeUriText(url.username || params.get("auth") || params.get("auth_str") || ""),
    protocol: params.get("protocol") || undefined,
    up: params.get("up") || params.get("upmbps") || undefined,
    down: params.get("down") || params.get("downmbps") || undefined,
    sni: params.get("sni") || params.get("peer") || undefined,
    alpn: commaList(params.get("alpn")),
    obfs: params.get("obfs") || undefined,
    "obfs-password": params.get("obfs-password") || undefined,
    "skip-cert-verify": boolParam(params.get("insecure") || params.get("allowInsecure")),
  });
}

function parseTrojan(line: string, index: number): ProxyNode {
  const url = new URL(line);
  return stripUndefined({
    name: uriName(line, `trojan-${index + 1}`),
    type: "trojan",
    server: url.hostname,
    port: Number(url.port || 443),
    password: decodeUriText(url.username),
    sni: url.searchParams.get("sni") || url.searchParams.get("peer") || undefined,
    udp: true,
    ...parseUriTransport(url.searchParams),
  });
}

function parseVmess(line: string, index: number): ProxyNode | undefined {
  try {
    const payload = JSON.parse(decodeBase64UrlText(line.slice("vmess://".length).split("#")[0]));
    const { network, ...options } = mihomoTransport({ type: payload.net, headerType: payload.type, path: payload.path, host: payload.host, serviceName: payload.path });
    return stripUndefined({
      name: payload.ps || `vmess-${index + 1}`,
      type: "vmess",
      server: payload.add,
      port: Number(payload.port),
      uuid: payload.id,
      alterId: Number(payload.aid || 0),
      cipher: payload.scy || "auto",
      tls: payload.tls === "tls",
      servername: payload.sni || payload.host || undefined,
      network,
      ...options,
      alpn: commaList(payload.alpn ? String(payload.alpn) : null),
      udp: true,
    });
  } catch {
    return undefined;
  }
}

function parseShadowsocks(line: string, index: number): ProxyNode | undefined {
  try {
    const [main, query = ""] = line.slice("ss://".length).split("#")[0].split("?");
    // The older form encodes method:password@host:port as a whole and does not percent-encode it.
    const separate = main.includes("@");
    const address = separate ? main.replace(/\/$/, "") : decodeBase64UrlText(main);
    const at = address.lastIndexOf("@");
    const userInfo = separate ? decodeUriText(address.slice(0, at)) : address.slice(0, at);
    const credentials = userInfo.includes(":") ? userInfo : decodeBase64UrlText(userInfo);
    // Shadowsocks 2022 passwords contain colons themselves.
    const colon = credentials.indexOf(":");
    const lastColon = address.lastIndexOf(":");
    const plugin = new URLSearchParams(query).get("plugin");
    return stripUndefined({
      name: uriName(line, `ss-${index + 1}`),
      type: "ss",
      server: address.slice(at + 1, lastColon),
      port: Number(address.slice(lastColon + 1)),
      cipher: credentials.slice(0, colon),
      password: credentials.slice(colon + 1),
      udp: true,
      ...(plugin ? shadowsocksPlugin(plugin) : {}),
    });
  } catch {
    return undefined;
  }
}

// SIP003 options: `name;key=value;flag`, with separators inside a value escaped by a backslash.
function shadowsocksPlugin(value: string) {
  const [name, ...rest] = value.split(/(?<!\\);/).map((part) => part.replace(/\\(.)/g, "$1"));
  const options = new Map(rest.map((part): [string, string] => {
    const equals = part.indexOf("=");
    return equals === -1 ? [part, "true"] : [part.slice(0, equals), part.slice(equals + 1)];
  }));
  if (name === "obfs-local" || name === "simple-obfs" || name === "obfs") {
    return { plugin: "obfs", "plugin-opts": stripUndefined({ mode: options.get("obfs"), host: options.get("obfs-host"), path: options.get("obfs-uri") }) };
  }
  if (name === "v2ray-plugin") {
    return { plugin: "v2ray-plugin", "plugin-opts": stripUndefined({
      mode: options.get("mode") || options.get("obfs") || "websocket", host: options.get("host") || options.get("obfs-host"), path: options.get("path"),
      tls: options.has("tls") || undefined, mux: options.get("mux") === "0" ? false : undefined,
    }) };
  }
  throw new Error("Unknown Shadowsocks plugin");
}

function parseShadowsocksR(line: string, index: number): ProxyNode | undefined {
  try {
    const decoded = decodeBase64UrlText(line.slice("ssr://".length));
    const [main, rawQuery = ""] = decoded.split("/?");
    const [server, port, protocol, method, obfs, encodedPassword] = main.split(":");
    const query = new URLSearchParams(rawQuery);
    const remarks = query.get("remarks");
    return stripUndefined({
      name: remarks ? decodeBase64UrlText(remarks) : `ssr-${index + 1}`,
      type: "ssr",
      server,
      port: Number(port),
      cipher: method,
      password: decodeBase64UrlText(encodedPassword || ""),
      protocol,
      "protocol-param": query.get("protoparam") ? decodeBase64UrlText(query.get("protoparam") || "") : undefined,
      obfs,
      "obfs-param": query.get("obfsparam") ? decodeBase64UrlText(query.get("obfsparam") || "") : undefined,
      udp: true,
    });
  } catch {
    return undefined;
  }
}

function parseSocks(line: string, index: number): ProxyNode | undefined {
  const normalizedLine = line.replace(/^socks:\/\//, "socks5://").replace(/^socks5\+tls:\/\//, "socks5://");
  const url = new URL(normalizedLine);
  if (!url.port) return undefined;
  return stripUndefined({
    name: uriName(line, `socks5-${index + 1}`),
    type: "socks5",
    server: url.hostname,
    port: Number(url.port),
    username: decodeUriText(url.username),
    password: decodeUriText(url.password),
    tls: line.startsWith("socks5+tls://") || boolParam(url.searchParams.get("tls")),
    udp: true,
  });
}

function parseHttpProxy(line: string, index: number): ProxyNode | undefined {
  const url = new URL(line);
  // A web address in a notice is not a node: a proxy has no path, and names its port or its account.
  if (url.pathname !== "/" || url.search || !(url.username || url.password || /^https?:\/\/[^/?#]*:\d+(?:[/#]|$)/.test(line))) return undefined;
  return stripUndefined({
    name: uriName(line, `${url.protocol === "https:" ? "https" : "http"}-${index + 1}`),
    type: "http",
    server: url.hostname,
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
    username: decodeUriText(url.username),
    password: decodeUriText(url.password),
    tls: url.protocol === "https:",
  });
}

function parseTuic(line: string, index: number): ProxyNode {
  const url = new URL(line);
  const params = url.searchParams;
  return stripUndefined({
    name: uriName(line, `tuic-${index + 1}`),
    type: "tuic",
    server: url.hostname,
    port: Number(url.port || 443),
    uuid: decodeUriText(url.username),
    password: decodeUriText(url.password),
    sni: params.get("sni") || undefined,
    alpn: commaList(params.get("alpn")),
    "skip-cert-verify": boolParam(params.get("allow_insecure") || params.get("insecure")),
    "disable-sni": boolParam(params.get("disable_sni") || params.get("disable-sni")),
    "reduce-rtt": boolParam(params.get("reduce_rtt") || params.get("reduce-rtt")),
    "udp-relay-mode": params.get("udp_relay_mode") || params.get("udp-relay-mode") || undefined,
    "congestion-controller": params.get("congestion_control") || params.get("congestion-controller") || undefined,
  });
}

function parseWireGuard(line: string, index: number): ProxyNode {
  const url = new URL(line.replace(/^wg:\/\//, "wireguard://"));
  const params = url.searchParams;
  const addresses = commaList(params.get("ip") || params.get("address")) ?? [];
  return stripUndefined({
    name: uriName(line, `wireguard-${index + 1}`),
    type: "wireguard",
    server: url.hostname,
    port: Number(url.port || 51820),
    ip: addresses.find((address) => !address.includes(":")),
    ipv6: params.get("ipv6") || addresses.find((address) => address.includes(":")),
    "private-key": decodeUriText(url.username || params.get("private-key") || params.get("privatekey") || ""),
    "public-key": params.get("public-key") || params.get("publickey") || params.get("peer-public-key") || undefined,
    "pre-shared-key": params.get("pre-shared-key") || params.get("presharedkey") || params.get("psk") || undefined,
    reserved: params.get("reserved") || undefined,
    udp: true,
  });
}
