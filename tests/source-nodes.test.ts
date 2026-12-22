import { afterEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { convertNodes, convertSource, createConverter } from "./helpers/converter";

afterEach(() => vi.unstubAllGlobals());

const uuid = "00000000-0000-4000-8000-000000000000";
const publicKey = "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA";
const node = (name: string, fields: Record<string, unknown> = {}) => ({ name, type: "trojan", server: "node.example", port: 443, password: "secret", ...fields });
const yaml = (...nodes: unknown[]) => stringify({ proxies: nodes });
const keepNames = { nodeSettings: { addCountryFlag: false } };
const vmess = (fields: Record<string, unknown>) => `vmess://${btoa(String.fromCharCode(...new TextEncoder().encode(
  JSON.stringify({ v: "2", ps: "Demo", add: "node.example", port: "443", id: uuid, aid: "0", scy: "auto", type: "none", tls: "tls", ...fields }),
)))}`;

describe("airport notices", () => {
  it("keeps the real node that quota notices were copied from", async () => {
    const { nodes } = await convertNodes(yaml(node("剩余流量：100 GB"), node("套餐到期：2027-01-01"), node("香港 01")), keepNames);
    expect(nodes.map(({ name }) => name)).toEqual(["剩余流量：100 GB", "套餐到期：2027-01-01", "香港 01"]);
  });

  it("still merges real nodes that differ only in name", async () => {
    const { nodeStats } = await convertNodes(yaml(node("香港 01"), node("香港 02")));
    expect(nodeStats).toEqual({ read: 2, output: 1, skipped: 0, deduplicated: 1 });
  });
});

describe("dialer-proxy", () => {
  it("follows the name its target gets in the output", async () => {
    const { nodes } = await convertNodes(yaml(node("香港 01"), node("美国落地", { server: "exit.example", "dialer-proxy": "香港 01" })));
    expect(nodes[1]).toMatchObject({ name: "🇺🇸 美国落地", "dialer-proxy": "🇭🇰 香港 01" });
  });

  it("stays within its own airport when two airports use the same names", async () => {
    const converter = createConverter();
    const addresses = ["https://one.example/sub", "https://two.example/sub"];
    for (const [index, address] of addresses.entries()) {
      converter.answer(yaml(node("relay", { server: `relay${index}.example` }), node("exit", { server: `exit${index}.example`, "dialer-proxy": "relay" })),
        { headers: { "Content-Disposition": `attachment; filename=Air${index}` } }, address);
    }
    const created = await converter.create("json", { sources: addresses.map(value => ({ type: "subscription", value })) });
    const { url } = await created.json() as { url: string };
    const { proxies } = await (await converter.send(new URL(url).pathname)).json() as { proxies: Array<Record<string, unknown>> };
    expect(proxies.filter(({ name }) => String(name).endsWith("exit")).map(proxy => proxy["dialer-proxy"])).toEqual(["[Air0] relay", "[Air1] relay"]);
  });

  it("may name a policy group of the finished profile", async () => {
    const { nodes } = await convertNodes(yaml(node("landing", { "dialer-proxy": "🇭🇰 香港" })));
    expect(nodes[0]["dialer-proxy"]).toBe("🇭🇰 香港");
  });

  it("leaves out and counts nodes that dial through something the output lacks", async () => {
    const { nodes, nodeStats } = await convertNodes(yaml(node("one"), node("two", { server: "exit.example", "dialer-proxy": "🚀 节点选择" })));
    expect(nodes.map(({ name }) => name)).toEqual(["one"]);
    expect(nodeStats).toEqual({ read: 2, output: 1, skipped: 1 });
  });

  it("leaves out nodes that dial through each other", async () => {
    const { nodes } = await convertNodes(yaml(node("one"), node("a", { server: "a.example", "dialer-proxy": "b" }), node("b", { server: "b.example", "dialer-proxy": "a" })));
    expect(nodes.map(({ name }) => name)).toEqual(["one"]);
  });
});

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

  it("refuses a list of short links that no output could deliver", async () => {
    const converter = createConverter();
    converter.answer(Array.from({ length: 30_000 }, (_, index) => `trojan://p@n${index}#a`).join("\n"));
    await expect((await converter.create("mihomo-config")).json()).resolves.toMatchObject({ error: "source_response_too_large" });
  });

  it("counts links it cannot read as skipped", async () => {
    const { nodeStats } = await convertNodes("trojan://secret@node.example:443#One\nsnell://secret@node.example:443#Two\nvmess://broken#Three");
    expect(nodeStats).toEqual({ read: 3, output: 1, skipped: 2 });
  });
});

describe("YAML sources", () => {
  it("applies merge keys", async () => {
    const { nodes } = await convertNodes(`base: &base {type: trojan, port: 443, password: secret}\nproxies:\n  - {<<: *base, name: Demo, server: node.example}\n`);
    expect(nodes[0]).toEqual({ name: "Demo", server: "node.example", type: "trojan", port: 443, password: "secret", udp: true });
  });

  it("reads an airport whose nodes all share one anchor", async () => {
    const list = Array.from({ length: 150 }, (_, index) => `  - {name: Node ${index}, type: vless, server: n${index}.example, port: 443, uuid: ${uuid}, network: ws, ws-opts: *ws}`);
    const { nodeStats } = await convertNodes(`ws: &ws {path: /ws}\nproxies:\n${list.join("\n")}\n`);
    expect(nodeStats).toEqual({ read: 150, output: 150, skipped: 0 });
  });

  it("refuses long text that every node repeats through an anchor", async () => {
    const list = Array.from({ length: 30 }, (_, index) => `  - {name: Node ${index}, type: trojan, server: n${index}.example, port: 443, password: *long}`);
    const converter = createConverter();
    converter.answer(`long: &long ${"x".repeat(100_000)}\nproxies:\n${list.join("\n")}\n`);
    await expect((await converter.create("mihomo-config")).json()).resolves.toMatchObject({ error: "source_response_too_large" });
  });

  it("refuses long text that inherited hosts repeat through an anchor", async () => {
    const converter = createConverter();
    converter.answer(`long: &long ${"x".repeat(100_000)}\nhosts: {a.example: [${Array<string>(30).fill("*long").join(", ")}]}\n`
      + `dns: {enable: true, nameserver: [1.1.1.1]}\nproxies:\n  - {name: Demo, type: trojan, server: node.example, port: 443, password: secret}\n`);
    await expect((await converter.create("mihomo-config", { dnsMode: "upstream" })).json()).resolves.toMatchObject({ error: "source_response_too_large" });
  });

  it("does not inherit DNS settings that nest deeper than any client reads", async () => {
    const converter = createConverter();
    converter.answer(`hosts: ${"[".repeat(20)}${"]".repeat(20)}\ndns: {enable: true}\nproxies:\n  - {name: Demo, type: trojan, server: node.example, port: 443, password: secret}\n`);
    await expect((await converter.create("mihomo-config", { dnsMode: "upstream" })).json()).resolves.toMatchObject({ error: "upstream_dns_unavailable" });
  });

  it("merges one anchor into every node of a large airport", async () => {
    const list = Array.from({ length: 500 }, (_, index) => `  - {<<: *base, name: Node ${index}, server: n${index}.example}`);
    const { nodes } = await convertNodes(`base: &base {type: trojan, port: 443, password: secret, sni: a.example}\nproxies:\n${list.join("\n")}\n`);
    expect(nodes).toHaveLength(500);
    expect(nodes[499]).toMatchObject({ name: "Node 499", type: "trojan", sni: "a.example" });
  });

  it("keeps a node's own value over a merged one wherever the merge stands", async () => {
    const { nodes } = await convertNodes("base: &base {type: trojan, port: 443, password: shared}\nproxies:\n  - {password: own, <<: *base, name: Demo, server: node.example}\n");
    expect(nodes[0].password).toBe("own");
  });

  // Each source goes just past the limit, so a reader without one still finishes within seconds.
  const keys = (count: number) => Array.from({ length: count }, (_, index) => `k${index}: 1`).join(", ");
  const repeated = (count: number, text: string) => Array<string>(count).fill(text).join(", ");
  const levels = (count: number, line: (level: number) => string) => Array.from({ length: count }, (_, level) => line(level)).join("\n");
  it.each([
    ["a wide anchor merged into many nodes", `base: &base {${keys(200)}}\nnodes: [${repeated(2500, "{<<: *base}")}]`],
    ["one merge that names an anchor thousands of times", `base: &base {${keys(100)}}\nnode: {<<: [${repeated(6000, "*base")}]}`],
    ["merges of merges", levels(6, level => `m${level}: &m${level} ${level ? `{<<: [${repeated(6, `*m${level - 1}`)}]}` : `{${keys(80)}}`}`)],
    ["anchors inside anchors", levels(7, level => `l${level}: &l${level} [${repeated(9, level ? `*l${level - 1}` : "x")}]`)],
  ])("refuses %s", async (_, text) => {
    const converter = createConverter();
    converter.answer(`${text}\nproxies:\n  - {name: Demo, type: trojan, server: node.example, port: 443, password: secret}\n`);
    await expect((await converter.create("mihomo-config")).json()).resolves.toMatchObject({ error: "source_response_too_large" });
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
    ["options nested deeper than any client reads", { extra: JSON.parse("[".repeat(20) + "]".repeat(20)) }],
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

describe("node names", () => {
  it.each(["♻️ 自动选择", "DNS-PROXY", "PASS"])("do not take the name of the policy %s", async (name) => {
    expect((await convertNodes(yaml(node(name)))).nodes[0].name).toBe(`${name} · 2`);
  });

  it("may contain INI separators in a paired Shadowrocket configuration", async () => {
    const { text } = await convertSource(yaml(node("香港 #1")), "shadowrocket-config");
    expect(text).toContain("FINAL,PROXY");
  });

  it("converts an airport whose long title ends in an emoji", async () => {
    const converter = createConverter();
    converter.answer(yaml(node("Demo")), { headers: { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${"机".repeat(63)}🚀`)}` } });
    await expect((await converter.create("json")).json()).resolves.toMatchObject({ profileName: "机".repeat(63) });
  });
});

describe("node addresses", () => {
  it.each(["*", "*.example.com", "RULE-SET:https://list.example/x.list", "node.example,443,skip-cert-verify=true"])("leaves out a node whose address is %s", async (server) => {
    const { nodeStats, text } = await convertSource(yaml(node("香港 01"), node("香港 02", { server })), "surge-config");
    expect(nodeStats).toMatchObject({ output: 1, skipped: 1 });
    expect(text).toContain("[Host]\nnode.example = server:223.5.5.5\n*.localhost = server:system\n");
  });

  it.each(["节点.example.com", "my_node.example.com", "192.0.2.10", "2001:db8::1"])("keeps a node at %s", async (server) => {
    const { nodes } = await convertNodes(yaml(node("香港 01", { server })));
    expect(nodes[0].server).toBe(server);
  });
});
