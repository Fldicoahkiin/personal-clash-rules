import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { createEgernProfile } from "../src/worker/egern-profile";
import { produceTarget } from "../src/worker/sub-store/produce";
import type { SubscriptionEnv } from "../src/worker/types";

describe("createEgernProfile", () => {
  it("hides unavailable countries and quota notices instead of creating direct fallback exits", () => {
    const source = "proxies: [{shadowsocks: {name: US-01}}, {shadowsocks: {name: 日本剩余流量}}]";
    const config = parse(createEgernProfile(source));
    const groups: Array<{ name: string; policies: string[] }> = config.policy_groups.map((group: Record<string, { name: string; policies: string[] }>) => Object.values(group)[0]);
    for (const group of groups) {
      expect(group.policies).not.toContain("日本剩余流量");
      expect(group.policies).not.toContain("🇯🇵 日本");
      expect(group.policies).not.toContain("🇭🇰 香港");
      expect(group.policies.length).toBeGreaterThan(0);
    }
    expect(groups.map(group => group.name)).not.toContain("🇯🇵 日本");
    expect(groups.map(group => group.name)).not.toContain("🇭🇰 香港");
    expect(groups.find(group => group.name === "ANIGAMER")?.policies[0]).toBe("GLOBAL");
    expect(() => createEgernProfile("proxies: [{shadowsocks: {name: 日本剩余流量}}]")).toThrow("no selectable nodes");
  });

  it("builds an Egern profile with policies and remote rule sets", () => {
    const output = createEgernProfile(`
proxies:
  - shadowsocks:
      name: US-01
      method: aes-128-gcm
      server: us.example.com
      port: 8388
      password: test
      udp_relay: true
`, 12);
    const config = parse(output) as Record<string, unknown>;

    expect(config.proxies).toHaveLength(1);
    expect(config.policy_groups).toEqual(expect.arrayContaining([
      { auto_test: expect.objectContaining({ name: "AUTO", policies: ["US-01"] }) },
      { select: expect.objectContaining({ name: "🇺🇸 美国", policies: ["US-01"] }) },
      { select: expect.objectContaining({ name: "AI", policies: expect.arrayContaining(["GLOBAL", "AUTO", "🇺🇸 美国", "DIRECT", "US-01"]) }) },
      { select: expect.objectContaining({ name: "APPLE", policies: expect.arrayContaining(["GLOBAL", "AUTO", "🇺🇸 美国", "DIRECT", "US-01"]) }) },
    ]));
    expect(config.rules).toEqual(expect.arrayContaining([
      {
        rule_set: expect.objectContaining({
          match: "https://rules.flacier.com/rules/egern/ai-openai.yaml",
          policy: "AI",
          update_interval: 43_200,
        }),
      },
      { default: { policy: "DEFAULT" } },
    ]));
  });
});

describe("Egern DNS", () => {
  const { dns, rules } = parse(createEgernProfile("proxies: [{shadowsocks: {name: US-01}}]"));

  it("answers direct domains from the domestic resolvers and everything unmatched through a proxy", () => {
    expect(dns.forward).toContainEqual({ proxy_rule_set: { match: "https://rules.flacier.com/rules/direct/china-domains.list", value: "domestic", update_interval: 21_600 } });
    expect(dns.forward.at(-1)).toEqual({ domain_wildcard: { match: "*", value: "proxied" } });
    expect(rules[0]).toEqual({ ip_cidr: { match: "1.1.1.1/32", policy: "AUTO", no_resolve: true } });
  });
});

describe("Egern configuration from converted nodes", () => {
  const nodes = [
    { name: "SS", type: "ss", server: "192.0.2.10", port: 8388, cipher: "aes-128-gcm", password: "pass", udp: true },
    { name: "VMESS-WSS", type: "vmess", server: "192.0.2.12", port: 443, uuid: "00000000-0000-4000-8000-000000000001", alterId: 0, cipher: "auto", tls: true, servername: "cdn.example.com", network: "ws", "ws-opts": { path: "/ws", headers: { Host: "cdn.example.com" } } },
    { name: "VLESS-REALITY", type: "vless", server: "192.0.2.13", port: 443, uuid: "00000000-0000-4000-8000-000000000002", tls: true, servername: "www.microsoft.com", flow: "xtls-rprx-vision", network: "tcp", "reality-opts": { "public-key": "key", "short-id": "0a1b" } },
    { name: "HY2", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "pass", sni: "www.bing.com", fingerprint: "ab".repeat(32), obfs: "salamander", "obfs-password": "obfs" },
    { name: "TROJAN", type: "trojan", server: "192.0.2.15", port: 443, password: "pass", sni: "trojan.example.com" },
    { name: "SOCKS", type: "socks5", server: "192.0.2.20", port: 1080, username: "user", password: "pass" },
  ];

  it("writes each node under its protocol key with Egern's field names, so the full profile can read it", async () => {
    const config = parse(await produceTarget({} as SubscriptionEnv, nodes, "egern-config"));
    expect(config.proxies).toEqual([
      { shadowsocks: { name: "SS", server: "192.0.2.10", port: 8388, method: "aes-128-gcm", password: "pass", udp_relay: true } },
      { vmess: { name: "VMESS-WSS", server: "192.0.2.12", port: 443, user_id: "00000000-0000-4000-8000-000000000001", security: "auto", transport: { wss: { path: "/ws", headers: { Host: "cdn.example.com" }, sni: "cdn.example.com" } } } },
      { vless: { name: "VLESS-REALITY", server: "192.0.2.13", port: 443, user_id: "00000000-0000-4000-8000-000000000002", flow: "xtls-rprx-vision", transport: { tls: { sni: "www.microsoft.com", reality: { public_key: "key", short_id: "0a1b" } } } } },
      { hysteria2: { name: "HY2", server: "192.0.2.16", port: 2087, auth: "pass", sni: "www.bing.com", fingerprint_sha256: "ab".repeat(32), obfs: "salamander", obfs_password: "obfs" } },
      { trojan: { name: "TROJAN", server: "192.0.2.15", port: 443, password: "pass", sni: "trojan.example.com" } },
      { socks5: { name: "SOCKS", server: "192.0.2.20", port: 1080, username: "user", password: "pass" } },
    ]);
    expect(parse(await produceTarget({} as SubscriptionEnv, nodes, "egern")).proxies).toEqual(config.proxies);
  });

  it("verifies AnyTLS certificates unless the source skips it, because Egern skips by default", async () => {
    const anytls = { type: "anytls", server: "192.0.2.19", port: 443, password: "pass", sni: "anytls.example.com" };
    const { proxies } = parse(await produceTarget({} as SubscriptionEnv, [{ ...anytls, name: "VERIFY" }, { ...anytls, name: "SKIP", "skip-cert-verify": true }], "egern"));
    expect(proxies.map((proxy: { anytls: { skip_tls_verify: boolean } }) => proxy.anytls.skip_tls_verify)).toEqual([false, true]);
  });

  it("keeps the shared allowlist, ICBC ranges and domestic IPs direct", async () => {
    const rules: Array<Record<string, { match: string; policy: string; no_resolve?: boolean }>> = parse(await produceTarget({} as SubscriptionEnv, nodes, "egern-config")).rules;
    expect(rules).toContainEqual({ domain_suffix: { match: "alipay.com", policy: "DIRECT" } });
    expect(rules).toContainEqual({ ip_cidr: { match: "117.131.49.0/24", policy: "DIRECT", no_resolve: true } });
    expect(rules).toContainEqual({ geoip: { match: "CN", policy: "DIRECT" } });
    const geoip = rules.findIndex((rule) => "geoip" in rule);
    const chinaDomains = rules.findIndex((rule) => rule.rule_set?.match.endsWith("/china-domains.yaml"));
    expect(chinaDomains).toBeLessThan(geoip);
  });
});
