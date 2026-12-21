import { afterEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { convertNodes, convertSource } from "./helpers/converter";

afterEach(() => vi.unstubAllGlobals());

const uuid = "00000000-0000-4000-8000-000000000000";
const publicKey = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA";
const node = (name: string, fields: Record<string, unknown> = {}) => ({ name, type: "trojan", server: "node.example", port: 443, password: "secret", ...fields });
const yaml = (...nodes: unknown[]) => stringify({ proxies: nodes });
const vmess = (fields: Record<string, unknown>) => `vmess://${btoa(String.fromCharCode(...new TextEncoder().encode(
  JSON.stringify({ v: "2", ps: "Demo", add: "node.example", port: "443", id: uuid, aid: "0", scy: "auto", type: "none", tls: "tls", ...fields }),
)))}`;

describe("text encoding", () => {
  it("reads Chinese names in vmess links", async () => {
    expect((await convertNodes(vmess({ ps: "香港 01", net: "tcp" }))).nodes[0].name).toBe("🇭🇰 香港 01");
  });

  it("reads Chinese names in a base64 subscription", async () => {
    const content = btoa(String.fromCharCode(...new TextEncoder().encode("trojan://secret@node.example:443#香港 01")));
    expect((await convertNodes(content)).nodes[0].name).toBe("🇭🇰 香港 01");
  });
});

describe("Shadowsocks links", () => {
  const account = btoa("aes-256-gcm:pass").replace(/=+$/u, "");
  const key = "AAAAAAAAAAAAAAAAAAAAAA==";
  it.each([
    ["a slash before the name", `ss://${account}@node.example:8388/#Demo`, { port: 8388, cipher: "aes-256-gcm", password: "pass" }],
    ["percent-encoded base64 padding", `ss://${encodeURIComponent(btoa("aes-256-gcm:pass1"))}@node.example:8388#Demo`, { cipher: "aes-256-gcm", password: "pass1" }],
    ["a plain Shadowsocks 2022 account", `ss://2022-blake3-aes-128-gcm:${encodeURIComponent(key)}@node.example:8388#Demo`, { cipher: "2022-blake3-aes-128-gcm", password: key }],
    ["a Shadowsocks 2022 user key", `ss://${btoa(`2022-blake3-aes-128-gcm:${key}:${key}`)}@node.example:8388#Demo`, { password: `${key}:${key}` }],
    ["the older form with @ in the password", `ss://${btoa("aes-256-gcm:p@ss@node.example:8388")}#Demo`, { server: "node.example", port: 8388, password: "p@ss" }],
    ["an IPv6 address", `ss://${account}@[2001:db8::1]:8388#Demo`, { server: "2001:db8::1", port: 8388 }],
    ["an obfs plugin", `ss://${account}@node.example:8388/?plugin=${encodeURIComponent("obfs-local;obfs=http;obfs-host=cdn.example")}#Demo`,
      { port: 8388, plugin: "obfs", "plugin-opts": { mode: "http", host: "cdn.example" } }],
    ["a v2ray plugin", `ss://${account}@node.example:8388/?plugin=${encodeURIComponent("v2ray-plugin;tls;host=cdn.example;path=/ws")}#Demo`,
      { plugin: "v2ray-plugin", "plugin-opts": { mode: "websocket", host: "cdn.example", path: "/ws", tls: true } }],
  ])("reads %s", async (_, link, expected) => {
    expect((await convertNodes(link)).nodes[0]).toMatchObject(expected);
  });

  it("leaves out a link whose plugin Mihomo does not have", async () => {
    const { nodeStats } = await convertNodes(`trojan://secret@node.example:443#One\nss://${account}@node.example:8388/?plugin=kcptun#Two`);
    expect(nodeStats).toEqual({ read: 2, output: 1, skipped: 1 });
  });
});

describe("link variants", () => {
  it.each([
    ["an IPv6 server", `vless://${uuid}@[2001:db8::1]:443?security=tls#Demo`, { server: "2001:db8::1", port: 443 }],
    ["a Hysteria2 port list", "hysteria2://secret@node.example:443,20000-30000/?sni=a.example#Demo", { port: 443, ports: "443,20000-30000" }],
    ["a Hysteria2 port range", "hy2://secret@node.example:20000-30000#Demo", { port: 20000, ports: "20000-30000" }],
    ["raw as TCP", `vless://${uuid}@node.example:443?security=tls&type=raw#Demo`, { network: "tcp" }],
    ["HTTP upgrade", `vless://${uuid}@node.example:443?security=tls&type=httpupgrade&path=%2Fup&host=cdn.example#Demo`,
      { network: "ws", "ws-opts": { path: "/up", headers: { Host: "cdn.example" }, "v2ray-http-upgrade": true } }],
    ["XHTTP", `vless://${uuid}@node.example:443?security=tls&type=xhttp&path=%2Fx&host=cdn.example&mode=packet-up#Demo`,
      { network: "xhttp", "xhttp-opts": { path: "/x", host: "cdn.example", mode: "packet-up" } }],
    ["HTTP/2", `vless://${uuid}@node.example:443?security=tls&type=http&path=%2Fh&host=cdn.example#Demo`, { network: "h2", "h2-opts": { path: "/h", host: ["cdn.example"] } }],
    ["VLESS without a security field as plain", `vless://${uuid}@node.example:80?type=ws#Demo`, { tls: false }],
    ["a bare percent sign in a name", `vless://${uuid}@node.example:443?security=tls#Demo 50% off`, { name: "Demo 50% off" }],
    ["an upper-case scheme", "TROJAN://secret@node.example:443#Demo", { type: "trojan" }],
    ["a vmess gRPC service", vmess({ net: "grpc", path: "svc" }), { network: "grpc", "grpc-opts": { "grpc-service-name": "svc" } }],
    ["vmess HTTP/2", vmess({ net: "h2", path: "/h", host: "cdn.example" }), { network: "h2", "h2-opts": { path: "/h", host: ["cdn.example"] } }],
    ["vmess ALPN", vmess({ net: "tcp", alpn: "h2,http/1.1" }), { alpn: ["h2", "http/1.1"] }],
    ["both WireGuard addresses", `wireguard://${encodeURIComponent(btoa("k".repeat(32)))}@node.example:51820?publickey=${encodeURIComponent(btoa("p".repeat(32)))}&address=10.0.0.2/32,fd00::2/128&reserved=1,2,3#Demo`,
      { ip: "10.0.0.2/32", ipv6: "fd00::2/128", reserved: [1, 2, 3] }],
  ])("reads %s", async (_, link, expected) => {
    expect((await convertNodes(link)).nodes[0]).toMatchObject(expected);
  });

  it("counts links it cannot read as skipped", async () => {
    const { nodeStats } = await convertNodes("trojan://secret@node.example:443#One\nsnell://secret@node.example:443#Two\nvmess://broken#Three");
    expect(nodeStats).toEqual({ read: 3, output: 1, skipped: 2 });
  });
});

// Each node below was loaded with `mihomo -t` 1.19.34, which refused the whole profile.
describe("nodes that would stop Mihomo from loading the profile", () => {
  const ss = { type: "ss", cipher: "aes-128-gcm" };
  const wireguard = { type: "wireguard", ip: "10.0.0.2", "private-key": btoa("k".repeat(32)) };
  it.each([
    ["no server", { server: undefined }],
    ["no password", { password: undefined }],
    ["a port that is no number", { port: "abc" }],
    ["an unknown type", { type: "h2-connect" }],
    ["an unknown Shadowsocks cipher", { ...ss, cipher: "salsa20" }],
    ["a Shadowsocks 2022 key of the wrong length", { ...ss, cipher: "2022-blake3-aes-256-gcm", password: btoa("k".repeat(16)) }],
    ["a Shadowsocks obfs plugin without a mode", { ...ss, plugin: "obfs" }],
    ["an unknown ShadowsocksR protocol", { type: "ssr", cipher: "aes-256-cfb", protocol: "auth_chain_d", obfs: "plain" }],
    ["an unknown VMess cipher", { type: "vmess", uuid, cipher: "rc4" }],
    ["a retired XTLS flow", { type: "vless", uuid, flow: "xtls-rprx-direct" }],
    ["an unknown VLESS encryption", { type: "vless", uuid, encryption: "auto" }],
    ["a short Reality key", { type: "vless", uuid, tls: true, "reality-opts": { "public-key": "short" } }],
    ["a Reality short id that is not hexadecimal", { type: "vless", uuid, tls: true, "reality-opts": { "public-key": publicKey, "short-id": "zz" } }],
    ["Hysteria2 obfuscation without a password", { type: "hysteria2", obfs: "salamander" }],
    ["a Hysteria2 pin that is no fingerprint", { type: "hysteria2", fingerprint: "sha256/abc" }],
    ["Hysteria2 ports that are no numbers", { type: "hysteria2", ports: "a-b" }],
    ["Hysteria without bandwidth", { type: "hysteria" }],
    ["an unknown Snell version", { type: "snell", psk: "secret", version: 9 }],
    ["SSH without a user", { type: "ssh" }],
    ["options that are no mapping", { network: "ws", "ws-opts": "/path" }],
    ["far more fields than any protocol has", Object.fromEntries(Array.from({ length: 300 }, (_, index) => [`field${index}`, 1]))],
    ["a WireGuard key that is not base64", { ...wireguard, "private-key": "x" }],
    ["two WireGuard reserved bytes", { ...wireguard, reserved: [1, 2] }],
  ])("leaves out one with %s", async (_, fields) => {
    const { nodeStats } = await convertNodes(yaml(node("good"), node("bad", { server: "bad.example", ...fields })));
    expect(nodeStats).toEqual({ read: 2, output: 1, skipped: 1 });
  });

  it.each([
    ["a single ALPN value", { type: "hysteria2", alpn: "h3" }, { alpn: ["h3"] }],
    ["reserved bytes as text", { ...wireguard, reserved: "1,2,3" }, { reserved: [1, 2, 3] }],
    ["the V2Ray name of a Shadowsocks cipher", { ...ss, cipher: "chacha20-poly1305" }, { cipher: "chacha20-ietf-poly1305" }],
    ["a padded Reality key", { type: "vless", uuid, tls: true, "reality-opts": { "public-key": `${publicKey}=` } }, { "reality-opts": { "public-key": publicKey } }],
    ["VMess without alterId and cipher", { type: "vmess", uuid }, { alterId: 0, cipher: "auto" }],
    ["Snell versions that carry no UDP", { type: "snell", psk: "secret", version: 2 }, { udp: false }],
  ])("rewrites %s", async (_, fields, expected) => {
    expect((await convertNodes(yaml(node("Demo", fields)))).nodes[0]).toMatchObject(expected);
  });

  it("drops Hysteria2 obfuscation named none", async () => {
    const { nodes } = await convertNodes(yaml(node("Demo", { type: "hysteria2", obfs: "none", "obfs-password": "x" })));
    expect(nodes[0]).toEqual({ ...node("Demo", { type: "hysteria2" }), udp: true });
  });
});

describe("text in node fields", () => {
  it("leaves out a node whose password would add lines to a text profile", async () => {
    const { text } = await convertSource(yaml(node("good"), node("bad", { password: "x\n[Rule]\nFINAL,DIRECT" })), "quantumult-x");
    expect(text.split("\n")).toHaveLength(1);
  });

  it("keeps a node whose name has a line break", async () => {
    expect((await convertNodes(yaml(node("first\nsecond")))).nodes[0].name).toBe("first second");
  });

  it("keeps the line breaks of a private key", async () => {
    const key = "-----BEGIN KEY-----\nabc\n-----END KEY-----\n";
    expect((await convertNodes(yaml(node("shell", { type: "ssh", username: "root", "private-key": key })))).nodes[0]["private-key"]).toBe(key);
  });
});
