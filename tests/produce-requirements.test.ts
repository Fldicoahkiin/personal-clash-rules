import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { countTargetCompatibleNodes, produceTarget } from "../src/worker/sub-store/produce";
import type { OutputTarget, SubscriptionEnv } from "../src/worker/types";

const base = { name: "Node", server: "192.0.2.10", port: 443 };
const ss = { ...base, type: "ss", cipher: "aes-128-gcm", password: "pass" };
const vless = { ...base, type: "vless", uuid: "00000000-0000-4000-8000-000000000001", tls: true, servername: "cdn.example.com" };
const trojan = { ...base, type: "trojan", password: "pass", sni: "t.example.com" };
const reality = { "reality-opts": { "public-key": "key", "short-id": "0a1b" } };
const outbound = async (node: Record<string, unknown> & { name: string }) =>
  JSON.parse(await produceTarget({} as SubscriptionEnv, [node], "sing-box")).outbounds.find((item: { tag: string }) => item.tag === node.name);

describe("nodes an output cannot carry are left out and counted", () => {
  it.each<[string, Record<string, unknown> & { name: string }, OutputTarget]>([
    ["a Shadowsocks plugin", { ...ss, plugin: "shadow-tls", "plugin-opts": { host: "cdn.example.com" } }, "surge"],
    ["Shadowsocks obfs", { ...ss, plugin: "obfs", "plugin-opts": { mode: "http" } }, "egern"],
    ["an upstream node to dial through", { ...trojan, "dialer-proxy": "Relay" }, "loon"],
    ["HTTP upgrade", { ...vless, network: "ws", "ws-opts": { path: "/", "v2ray-http-upgrade": true } }, "shadowrocket"],
    ["VLESS encryption", { ...vless, encryption: "mlkem768x25519plus.native.0rtt.key" }, "quantumult-x"],
    ["Reality on Trojan", { ...trojan, ...reality }, "surge"],
    ["a port range without a port", { ...base, type: "hysteria2", password: "pass", port: undefined, ports: "20000-30000" }, "sing-box"],
    ["TLS on SOCKS5", { ...base, type: "socks5", tls: true }, "sing-box"],
    ["an HTTP/2 transport", { ...vless, network: "h2" }, "uri"],
  ])("%s", (_, node, target) => {
    expect(countTargetCompatibleNodes([node], target)).toBe(0);
    expect(countTargetCompatibleNodes([node], "mihomo-config")).toBe(1);
  });

  it("keeps a node that dials directly", () => {
    expect(countTargetCompatibleNodes([{ ...trojan, "dialer-proxy": "DIRECT" }], "shadowrocket")).toBe(1);
  });
});

describe("sing-box node settings", () => {
  it("skips certificate checks for VLESS only when the source does", async () => {
    expect((await outbound({ ...vless, "skip-cert-verify": true })).tls.insecure).toBe(true);
    expect((await outbound(vless)).tls).not.toHaveProperty("insecure");
  });

  it("keeps the TLS name of an HTTPS proxy and the ALPN of TUIC", async () => {
    expect((await outbound({ ...base, type: "http", tls: true, sni: "p.example.com" })).tls).toEqual({ enabled: true, server_name: "p.example.com" });
    expect((await outbound({ ...base, type: "tuic", uuid: vless.uuid, password: "pass", sni: "t.example.com", alpn: ["h3"] })).tls.alpn).toEqual(["h3"]);
  });

  it("limits a node without UDP to TCP", async () => {
    expect((await outbound({ ...ss, udp: false })).network).toBe("tcp");
  });
});

describe("share links", () => {
  const link = async (node: Record<string, unknown> & { name: string }) => new URL(await produceTarget({} as SubscriptionEnv, [node], "uri"));

  it("carries Shadowsocks obfs as a SIP002 plugin", async () => {
    const url = await link({ ...ss, plugin: "obfs", "plugin-opts": { mode: "tls", host: "cdn.example.com" } });
    expect(url.searchParams.get("plugin")).toBe("obfs-local;obfs=tls;obfs-host=cdn.example.com");
    expect(atob(url.username)).toBe("aes-128-gcm:pass");
  });

  it("carries the XHTTP path, host and mode", async () => {
    const url = await link({ ...vless, network: "xhttp", "xhttp-opts": { path: "/x", host: "h.example.com", mode: "stream-one" } });
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ type: "xhttp", path: "/x", host: "h.example.com", mode: "stream-one" });
  });

  it("puts an IPv6 server in brackets", async () => {
    expect((await link({ ...trojan, server: "2001:db8::1" })).host).toBe("[2001:db8::1]:443");
  });
});

it("keeps two nodes apart when their names clean to the same text", async () => {
  const output = await produceTarget({} as SubscriptionEnv, [{ ...trojan, name: "香港,01" }, { ...trojan, name: "香港 01" }], "surge");
  expect(output.split("\n").map((line) => line.split("=")[0])).toEqual(["香港 01", "香港 01 · 2"]);
});

it("lists a self-hosted node in the fixed-IP exit under the name the client shows", async () => {
  const own = "[DigitalOcean] 美国 · 192.0.2.50";
  const output = await produceTarget({} as SubscriptionEnv, [trojan, { ...trojan, name: own }], "surge-config", "flacier", 6, "doh", undefined, undefined, false, [own]);
  expect(output).toContain("🇺🇸 美国固定 IP = select, DigitalOcean 美国 · 192.0.2.50\n");
});

it("lists the VPS usage last in the Mihomo fixed-IP exit, so the exit starts on a real node", async () => {
  const usage = JSON.stringify({ server: trojan.server, txBytes: 2 ** 30, quotaBytes: 2 ** 40, month: new Date().toISOString().slice(0, 7) });
  const env = { SUBSCRIPTIONS: { get: async () => usage } } as unknown as SubscriptionEnv;
  const groups = parse(await produceTarget(env, [trojan], "mihomo-config", "flacier", 6, "doh", undefined, undefined, true, [trojan.name]))["proxy-groups"];
  expect(groups.find(({ name }: { name: string }) => name === "🇺🇸 美国固定 IP").proxies).toEqual(["Node", "📊 VPS 本月 1.0 / 1024 GiB"]);
});
