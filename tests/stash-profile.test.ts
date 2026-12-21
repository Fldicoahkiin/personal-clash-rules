import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { createStashProfile } from "../src/worker/stash-profile";
import { produceTarget } from "../src/worker/sub-store/produce";
import type { SubscriptionEnv } from "../src/worker/types";

describe("createStashProfile", () => {
  it("turns a Stash node resource into a complete configuration", () => {
    const output = createStashProfile(`
proxies:
  - name: TW-01
    type: ss
    server: tw.example.com
    port: 443
    cipher: aes-128-gcm
    password: test
`, 12);
    const config = parse(output) as Record<string, unknown>;

    expect(config.mode).toBe("rule");
    expect(config["profile-update-interval"]).toBe(12);
    expect((config["rule-providers"] as Record<string, { interval: number }>)["ai-openai"].interval)
      .toBe(43_200);
    expect(config.proxies).toHaveLength(1);
    expect(config["proxy-groups"]).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "AUTO", proxies: ["TW-01"] }),
      expect.objectContaining({ name: "ANIGAMER", proxies: expect.arrayContaining(["🇨🇳 台湾", "GLOBAL", "DIRECT", "AUTO", "TW-01"]) }),
    ]));
    expect(config["rule-providers"]).toMatchObject({
      "ai-openai": {
        behavior: "classical",
        format: "text",
      },
    });
    expect(config.rules).toEqual(expect.arrayContaining([
      "RULE-SET,ai-openai,AI",
      "MATCH,DEFAULT",
    ]));
  });
});

describe("Stash configuration from converted nodes", () => {
  const nodes = [
    { name: "🇺🇸 美国 01", type: "ss", server: "192.0.2.10", port: 8388, cipher: "aes-128-gcm", password: "pass" },
    { name: "VLESS", type: "vless", server: "192.0.2.13", port: 443, uuid: "00000000-0000-4000-8000-000000000002", tls: true, servername: "cdn.example.com" },
    { name: "HY2", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "pass", sni: "www.bing.com", fingerprint: "ab".repeat(32) },
  ];

  it("writes TLS names, certificate pins and Hysteria2 auth with Stash's field names", async () => {
    const proxies: Array<Record<string, unknown>> = parse(await produceTarget({} as SubscriptionEnv, nodes, "stash-config")).proxies;
    const byName = (name: string) => proxies.find((proxy) => proxy.name === name)!;
    expect(byName("VLESS")).toMatchObject({ sni: "cdn.example.com" });
    expect(byName("HY2")).toMatchObject({ auth: "pass", "server-cert-fingerprint": "ab".repeat(32) });
    expect(byName("HY2")).not.toHaveProperty("password");
  });

  it("leaves out region groups no node matches, which Stash would treat as DIRECT", async () => {
    const groups: Array<{ name: string; proxies?: string[] }> = parse(await produceTarget({} as SubscriptionEnv, nodes, "stash-config"))["proxy-groups"];
    const names = groups.map((group) => group.name);
    expect(names).toContain("🇺🇸 美国");
    expect(names).not.toContain("🇯🇵 日本");
    for (const group of groups) expect(group.proxies ?? []).not.toContain("🇯🇵 日本");
  });

  it("sends ordinary lookups through the rules and direct domains to the domestic resolvers", async () => {
    const { dns, rules } = parse(await produceTarget({} as SubscriptionEnv, nodes, "stash-config"));
    expect(dns).toMatchObject({ "follow-rule": true, nameserver: ["https://1.1.1.1/dns-query", "https://8.8.8.8/dns-query"] });
    expect(dns["nameserver-policy"]["rule-set:china-domains"]).toEqual(["https://223.5.5.5/dns-query", "https://1.12.12.12/dns-query"]);
    expect(rules.slice(0, 2)).toEqual(["IP-CIDR,1.1.1.1/32,AUTO,no-resolve", "IP-CIDR,8.8.8.8/32,AUTO,no-resolve"]);
  });

  it("uses process-name rules in place of the regex form Stash does not list", async () => {
    const rules: string[] = parse(await produceTarget({} as SubscriptionEnv, nodes, "stash-config")).rules;
    expect(rules.some((rule) => rule.startsWith("PROCESS-NAME-REGEX,"))).toBe(false);
    for (const rule of ["PROCESS-NAME,claude,CLAUDE", "PROCESS-NAME,Claude,CLAUDE", "PROCESS-NAME,codex,AI", "PROCESS-NAME,Codex,AI"]) expect(rules).toContain(rule);
  });
});
