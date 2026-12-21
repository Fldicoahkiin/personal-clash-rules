import { describe, expect, it } from "vitest";

import { createSingBoxProfile } from "../src/worker/sing-box-profile";
import { countTargetCompatibleNodes, produceTarget } from "../src/worker/sub-store/produce";
import type { SubscriptionEnv } from "../src/worker/types";

describe("createSingBoxProfile", () => {
  it("hides unavailable countries and quota notices instead of creating direct fallback exits", () => {
    const output = JSON.parse(createSingBoxProfile(JSON.stringify({ outbounds: [
      { type: "shadowsocks", tag: "US-01" }, { type: "shadowsocks", tag: "日本剩余流量" },
    ] })));
    const groups: Array<{ tag: string; outbounds: string[] }> = output.outbounds.filter((group: { outbounds?: string[] }) => group.outbounds);
    for (const group of groups) {
      expect(group.outbounds).not.toContain("日本剩余流量");
      expect(group.outbounds).not.toContain("🇯🇵 日本");
      expect(group.outbounds).not.toContain("🇭🇰 香港");
      expect(group.outbounds.length).toBeGreaterThan(0);
    }
    expect(groups.map(group => group.tag)).not.toContain("🇯🇵 日本");
    expect(groups.map(group => group.tag)).not.toContain("🇭🇰 香港");
    expect(groups.find(group => group.tag === "ANIGAMER")?.outbounds[0]).toBe("GLOBAL");
    expect(() => createSingBoxProfile(JSON.stringify({ outbounds: [{ type: "shadowsocks", tag: "日本剩余流量" }] }))).toThrow("no selectable nodes");
  });

  it("builds a sing-box configuration with selectors and remote rule sets", () => {
    const output = createSingBoxProfile(JSON.stringify({
      outbounds: [
        {
          type: "shadowsocks",
          tag: "US-01",
          server: "us.example.com",
          server_port: 8388,
          method: "aes-128-gcm",
          password: "test",
        },
        {
          type: "vless",
          tag: "JP-01",
          server: "jp.example.com",
          server_port: 443,
          uuid: "00000000-0000-4000-8000-000000000000",
        },
      ],
      endpoints: [{ type: "wireguard", tag: "private-endpoint" }],
    }), 12);
    const config = JSON.parse(output) as Record<string, unknown>;

    expect(config.inbounds).toEqual([
      expect.objectContaining({
        type: "tun",
        tag: "tun-in",
        auto_route: true,
        strict_route: true,
        route_exclude_address: ["100.64.0.0/10", "fd7a:115c:a1e0::/48"],
      }),
    ]);
    expect((config.inbounds as unknown[])[0]).not.toHaveProperty("stack");
    expect(config.endpoints).toEqual([
      { type: "wireguard", tag: "private-endpoint" },
    ]);
    expect(config.outbounds).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "shadowsocks", tag: "US-01" }),
      expect.objectContaining({ type: "urltest", tag: "AUTO", outbounds: ["US-01", "JP-01"] }),
      expect.objectContaining({ type: "selector", tag: "🇺🇸 美国", outbounds: ["US-01"] }),
      expect.objectContaining({ type: "selector", tag: "🇯🇵 日本", outbounds: ["JP-01"] }),
      expect.objectContaining({
        type: "selector",
        tag: "AI",
        outbounds: expect.arrayContaining(["GLOBAL", "AUTO", "🇺🇸 美国", "🇯🇵 日本", "DIRECT", "US-01", "JP-01"]),
      }),
      expect.objectContaining({
        type: "selector",
        tag: "APPLE",
        outbounds: expect.arrayContaining(["GLOBAL", "AUTO", "🇺🇸 美国", "🇯🇵 日本", "DIRECT", "US-01", "JP-01"]),
      }),
    ]));
    expect(config.http_clients).toEqual([
      { tag: "rule-download" },
    ]);
    expect(config.route).toEqual(expect.objectContaining({
      final: "DEFAULT",
      auto_detect_interface: true,
      default_http_client: "rule-download",
      default_domain_resolver: "domestic",
      rules: expect.arrayContaining([
        { rule_set: ["ai-openai"], action: "route", outbound: "AI" },
      ]),
      rule_set: expect.arrayContaining([
        {
          type: "remote",
          tag: "ai-openai",
          format: "source",
          url: "https://rules.flacier.com/rules/sing-box/ai-openai.json",
          update_interval: "12h",
        },
      ]),
    }));
  });

  it("resolves in routing order, so services that are proxied never reach the domestic resolver", () => {
    const { dns } = JSON.parse(createSingBoxProfile(JSON.stringify({ outbounds: [{ type: "shadowsocks", tag: "US-01" }] })));
    const servers = Object.fromEntries(dns.rules.flatMap(({ rule_set: names = [], server }: { rule_set?: string[]; server: string }) => names.map((name) => [name, server])));
    const order = dns.rules.flatMap(({ rule_set: names = [] }: { rule_set?: string[] }) => names);

    expect(dns.final).toBe("proxied");
    expect(dns.servers).toContainEqual({ type: "https", tag: "proxied", server: "1.1.1.1", detour: "AUTO" });
    expect(servers).toMatchObject({ "china-domains": "domestic", "china-exceptions": "proxied", "private-domain": "local" });
    expect(order.indexOf("china-exceptions")).toBeLessThan(order.indexOf("china-domains"));
  });

  it("refuses IPv6 connections instead of letting them leave around the TUN", () => {
    const { inbounds, route } = JSON.parse(createSingBoxProfile(JSON.stringify({ outbounds: [{ type: "shadowsocks", tag: "US-01" }] })));
    expect(inbounds[0].address).toContain("fdfe:dcba:9876::1/126");
    expect(route.rules).toContainEqual({ ip_version: 6, action: "reject" });
  });

  it("rejects a node resource without usable outbounds", () => {
    expect(() => createSingBoxProfile('{"outbounds":[]}')).toThrow(
      "sing-box node resource is invalid",
    );
  });
});

describe("sing-box complete configuration", () => {
  const vless = { type: "vless", server: "192.0.2.13", port: 443, uuid: "00000000-0000-4000-8000-000000000001", tls: true, servername: "cdn.example.com" };

  it("carries VLESS transports in transport and leaves network to its tcp/udp meaning", async () => {
    const nodes = [
      { ...vless, name: "VLESS-WS", network: "ws", "ws-opts": { path: "/vless", headers: { Host: "cdn.example.com" } } },
      { ...vless, name: "VLESS-gRPC", network: "grpc", "grpc-opts": { "grpc-service-name": "svc" } },
      { ...vless, name: "VLESS-Reality", network: "tcp", flow: "xtls-rprx-vision", "reality-opts": { "public-key": "key", "short-id": "0a1b" } },
    ];
    const outbounds: Array<Record<string, unknown>> = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box-config")).outbounds;
    const byTag = (tag: string) => outbounds.find((outbound) => outbound.tag === tag)!;
    expect(byTag("VLESS-WS")).toMatchObject({ transport: { type: "ws", path: "/vless", headers: { Host: "cdn.example.com" } } });
    expect(byTag("VLESS-gRPC")).toMatchObject({ transport: { type: "grpc", service_name: "svc" } });
    for (const tag of ["VLESS-WS", "VLESS-gRPC", "VLESS-Reality"]) expect(byTag(tag)).not.toHaveProperty("network");
    expect(byTag("VLESS-Reality")).not.toHaveProperty("transport");
  });

  it("skips nodes sing-box 1.14 cannot carry: unknown transports, pinned certificates and WireGuard outbounds", async () => {
    const nodes = [
      { name: "KEEP", type: "ss", server: "192.0.2.10", port: 8388, cipher: "aes-128-gcm", password: "test" },
      { ...vless, name: "VLESS-H2", network: "h2" },
      { name: "HY2-PINNED", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "test", fingerprint: "ab".repeat(32) },
      { name: "WG", type: "wireguard", server: "192.0.2.20", port: 51820, "private-key": "key", "public-key": "peer", ip: "172.16.0.2" },
    ];
    expect(countTargetCompatibleNodes(nodes, "sing-box-config")).toBe(1);
    const tags = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box-config")).outbounds.map((outbound: { tag: string }) => outbound.tag);
    expect(tags).toContain("KEEP");
    for (const tag of ["VLESS-H2", "HY2-PINNED", "WG"]) expect(tags).not.toContain(tag);
  });

  it("keeps a pinned node whose source allows skipping verification", async () => {
    const node = { name: "HY2", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "test", fingerprint: "ab".repeat(32), "skip-cert-verify": true };
    const outbounds = JSON.parse(await produceTarget({} as SubscriptionEnv, [node], "sing-box-config")).outbounds;
    expect(outbounds).toContainEqual(expect.objectContaining({ tag: "HY2", tls: expect.objectContaining({ insecure: true }) }));
  });

  it("reads Hysteria bandwidth written with a unit", async () => {
    const nodes = [{ name: "HY1", type: "hysteria", server: "192.0.2.17", port: 443, auth_str: "test", up: "30 Mbps", down: "100 Mbps" }];
    const outbound = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box-config")).outbounds.find((item: { tag: string }) => item.tag === "HY1");
    expect(outbound).toMatchObject({ up_mbps: 30, down_mbps: 100 });
  });

  it("sniffs before routing and keeps the direct allowlist and app rules of the shared policy", async () => {
    const nodes = [{ name: "US-01", type: "ss", server: "us.example.com", port: 8388, cipher: "aes-128-gcm", password: "test" }];
    const rules: Array<Record<string, unknown>> = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box-config")).route.rules;
    expect(rules[0]).toEqual({ action: "sniff" });
    const position = (match: (rule: Record<string, unknown>) => boolean) => rules.findIndex(match);
    const alipay = position((rule) => (rule.domain_suffix as string[] | undefined)?.includes("alipay.com") ?? false);
    const icbcNet = position((rule) => (rule.ip_cidr as string[] | undefined)?.includes("117.131.49.0/24") ?? false);
    const chinaDomains = position((rule) => (rule.rule_set as string[] | undefined)?.includes("china-domains") ?? false);
    expect(rules[alipay]).toMatchObject({ action: "route", outbound: "DIRECT" });
    expect(rules[icbcNet]).toMatchObject({ action: "route", outbound: "DIRECT" });
    expect(alipay).toBeLessThan(chinaDomains);
    expect(rules).toContainEqual({ process_path_regex: ["(?i)(^|[/\\\\])claude(\\.exe)?$"], action: "route", outbound: "CLAUDE" });
    expect(rules).toContainEqual({ process_path_regex: ["(?i)(^|[/\\\\])codex(\\.exe)?$"], action: "route", outbound: "AI" });
  });

  it("sends domestic IPs direct after every domain rule, from a published rule set", async () => {
    const nodes = [{ name: "US-01", type: "ss", server: "us.example.com", port: 8388, cipher: "aes-128-gcm", password: "test" }];
    const { route } = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box-config"));
    expect(route.rules.at(-1)).toEqual({ rule_set: ["china-ip"], action: "route", outbound: "DIRECT" });
    expect(route.rule_set).toContainEqual(expect.objectContaining({ tag: "china-ip", url: "https://rules.flacier.com/rules/sing-box/china-ip.json" }));
  });

  it("sniffs in the node resource through a route action instead of the removed inbound field", async () => {
    const nodes = [{ name: "US-01", type: "ss", server: "us.example.com", port: 8388, cipher: "aes-128-gcm", password: "test" }];
    const config = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box"));
    expect(config.inbounds[0]).not.toHaveProperty("sniff");
    expect(config.route.rules[0]).toEqual({ action: "sniff" });
  });

  it("builds from converted nodes without colliding with its own selectors", async () => {
    const nodes = [{ name: "US-01", type: "ss", server: "us.example.com", port: 8388, cipher: "aes-128-gcm", password: "test" }];
    const output = JSON.parse(await produceTarget({} as SubscriptionEnv, nodes, "sing-box-config"));
    const tags = output.outbounds.map((outbound: { tag: string }) => outbound.tag);
    expect(tags).toContain("US-01");
    expect(tags.filter((tag: string) => tag === "DIRECT")).toHaveLength(1);
  });
});
