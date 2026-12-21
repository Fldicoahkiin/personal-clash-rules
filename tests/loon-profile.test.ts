import { describe, expect, it } from "vitest";

import { createLoonProfile } from "../src/worker/loon-profile";
import { countTargetCompatibleNodes, produceTarget } from "../src/worker/sub-store/produce";
import type { SubscriptionEnv } from "../src/worker/types";

const nodes = [
  "US-01=shadowsocks,us.example.com,8388,aes-128-gcm,\"test\",udp=true",
  "TW-01=shadowsocks,tw.example.com,8388,aes-128-gcm,\"test\",udp=true",
].join("\n");

describe("createLoonProfile", () => {
  it("hides unavailable countries and quota notices instead of creating direct fallback exits", () => {
    const quota = "日本剩余流量=shadowsocks,example.com,443,aes-128-gcm,\"test\",udp=true";
    const output = createLoonProfile(`${nodes}\n${quota}`);
    const groups = output.split("[Proxy Group]\n")[1].split("\n[Rule]")[0];
    expect(groups).not.toContain("日本剩余流量");
    expect(groups).not.toContain("🇯🇵 日本");
    expect(groups).not.toContain("🇭🇰 香港");
    expect(groups).toContain("🇨🇳 台湾 = select, TW-01");
    expect(() => createLoonProfile(quota)).toThrow("no selectable nodes");
  });

  it("builds a remote configuration with explicit node groups and rules", () => {
    const output = createLoonProfile(nodes, 12);

    expect(output).toContain("[Proxy]\nUS-01=shadowsocks");
    expect(output).toContain("🇺🇸 美国 = select, US-01");
    expect(output).toContain("🇨🇳 台湾 = select, TW-01");
    expect(output).toContain("AI = select, GLOBAL, AUTO, 🇺🇸 美国固定 IP, 🇺🇸 美国, 🇨🇳 台湾, DIRECT, US-01, TW-01");
    expect(output).toContain("[Remote Rule]");
    expect(output).toContain(
      "https://rules.flacier.com/rules/ai/openai.list, policy=AI, tag=ai-openai, enabled=true, update-interval=43200",
    );
    expect(output).toContain("FINAL,DEFAULT");
  });

  it("rejects text without Loon proxy lines", () => {
    expect(() => createLoonProfile("not a node")).toThrow(
      "Loon node resource is invalid",
    );
  });
});

describe("Loon node output", () => {
  it("counts and renders only node types the Loon renderer supports", async () => {
    const nodes = [
      { name: "SS", type: "ss", server: "ss.example.com", port: 8388, cipher: "aes-128-gcm", password: "test" },
      { name: "TUIC", type: "tuic", server: "tuic.example.com", port: 443, uuid: "00000000-0000-4000-8000-000000000001", password: "test" },
      { name: "WG", type: "wireguard", server: "wg.example.com", port: 51820, "private-key": "test", "public-key": "test" },
    ];
    expect(countTargetCompatibleNodes(nodes, "loon")).toBe(1);
    const output = await produceTarget({} as SubscriptionEnv, nodes, "loon");
    expect(output.split("\n")).toHaveLength(1);
    expect(output).toContain("SS=Shadowsocks");
    await expect(produceTarget({} as SubscriptionEnv, nodes.slice(1), "loon")).rejects.toMatchObject({ code: "target_unsupported" });
  });
});

describe("full client configurations", () => {
  it.each(["loon-config", "surge-config", "sing-box-config"] as const)("rejects presets the %s renderer cannot express", async (target) => {
    const nodes = [{ name: "US-01", type: "ss", server: "ss.example.com", port: 8388, cipher: "aes-128-gcm", password: "test" }];
    await expect(produceTarget({} as SubscriptionEnv, nodes, target, "global")).rejects.toMatchObject({ code: "rule_preset_requires_mihomo" });
    await expect(produceTarget({} as SubscriptionEnv, nodes, target, "flacier")).resolves.toContain("US-01");
  });
});

describe("Loon lines from converted nodes", () => {
  const nodes = [
    { name: "SS", type: "ss", server: "192.0.2.10", port: 8388, cipher: "aes-128-gcm", password: "pass", udp: true },
    { name: "VLESS-REALITY", type: "vless", server: "192.0.2.13", port: 443, uuid: "00000000-0000-4000-8000-000000000002", tls: true, servername: "www.microsoft.com", flow: "xtls-rprx-vision", network: "tcp", udp: true, "reality-opts": { "public-key": "key", "short-id": "0a1b" } },
    { name: "HY2", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "pass", sni: "www.bing.com", fingerprint: "AB".repeat(32), obfs: "salamander", "obfs-password": "obfs" },
    { name: "SOCKS", type: "socks5", server: "192.0.2.20", port: 1080, username: "user", password: "pass" },
    { name: "HTTPS", type: "http", server: "192.0.2.21", port: 443, username: "user", password: "pass", tls: true },
  ];
  const lineOf = (output: string, name: string) => output.split("\n").find((line) => line.startsWith(`${name}=`))!;

  it("writes the documented node syntax", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "loon");
    expect(lineOf(output, "SS")).toMatch(/^SS=Shadowsocks,192\.0\.2\.10,8388,aes-128-gcm,"pass",/);
    expect(lineOf(output, "VLESS-REALITY")).toMatch(/^VLESS-REALITY=VLESS,192\.0\.2\.13,443,"00000000-0000-4000-8000-000000000002",transport=tcp,/);
    expect(lineOf(output, "HY2")).toMatch(/^HY2=Hysteria2,192\.0\.2\.16,2087,"pass",sni=www\.bing\.com,/);
    expect(lineOf(output, "HY2")).toContain(`tls-cert-sha256=${"ab".repeat(32)}`);
    expect(lineOf(output, "HY2")).toContain("salamander-password=obfs");
    expect(lineOf(output, "SOCKS")).toMatch(/^SOCKS=socks5,192\.0\.2\.20,1080,user,"pass"/);
    expect(lineOf(output, "HTTPS")).toMatch(/^HTTPS=https,192\.0\.2\.21,443,user,"pass"/);
    expect(output).toContain("udp=true");
    for (const legacy of ["udp-relay", "tls-name", "obfs-password", ",none,"]) expect(output).not.toContain(legacy);
  });

  it("writes transports, the VMess handshake and cipher names Loon documents", async () => {
    const base = { server: "192.0.2.30", port: 443, uuid: "00000000-0000-4000-8000-000000000006", tls: true, servername: "cdn.example.com" };
    const list = [
      { ...base, name: "GRPC", type: "vless", network: "grpc", "grpc-opts": { "grpc-service-name": "svc" } },
      { ...base, name: "LEGACY", type: "vmess", alterId: 64, cipher: "chacha20-poly1305" },
      { name: "TROJAN-WS", type: "trojan", server: "192.0.2.31", port: 443, password: "pass", sni: "t.example.com", network: "ws", "ws-opts": { path: "/t", headers: { Host: "h.example.com" } } },
      { ...base, name: "H2", type: "vless", network: "h2" },
    ];
    const output = await produceTarget({} as SubscriptionEnv, list, "loon");
    expect(lineOf(output, "GRPC")).toContain("transport=grpc");
    expect(lineOf(output, "GRPC")).toContain("grpc-service-name=svc");
    expect(lineOf(output, "LEGACY")).toMatch(/^LEGACY=VMess,192\.0\.2\.30,443,chacha20-ietf-poly1305,/);
    expect(lineOf(output, "LEGACY")).toContain("alterId=64");
    expect(lineOf(output, "TROJAN-WS")).toContain("transport=ws,");
    expect(lineOf(output, "TROJAN-WS")).toContain("path=/t,host=h.example.com");
    expect(countTargetCompatibleNodes(list, "loon")).toBe(3);
  });

  it("keeps the shared allowlist, ICBC ranges and domestic IPs direct in local rules", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "loon-config");
    const local = output.split("[Rule]\n")[1].split("\n\n")[0].split("\n");
    expect(local).toContain("DOMAIN-SUFFIX,alipay.com,DIRECT");
    expect(local).toContain("IP-CIDR,117.131.49.0/24,DIRECT,no-resolve");
    expect(local).toContain("GEOIP,CN,DIRECT,no-resolve");
    expect(local.at(-1)).toBe("FINAL,DEFAULT");
  });

  it("writes address lists into the local rules, where they keep no-resolve", async () => {
    const [local, remote] = (await produceTarget({} as SubscriptionEnv, nodes, "loon-config")).split("[Rule]\n")[1].split("[Remote Rule]\n");
    expect(local).toContain("IP-CIDR,192.168.0.0/16,DIRECT,no-resolve");
    expect(local).toContain("IP-CIDR,160.79.104.0/23,CLAUDE,no-resolve");
    expect(remote).not.toMatch(/private-ip|ai-anthropic-ip/u);
  });
});
