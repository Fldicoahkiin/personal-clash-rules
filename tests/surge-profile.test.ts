import { describe, expect, it } from "vitest";

import {
  createSurgeProfile,
  createSurfboardProfile,
} from "../src/worker/surge-profile";
import { countTargetCompatibleNodes, produceTarget } from "../src/worker/sub-store/produce";
import type { SubscriptionEnv } from "../src/worker/types";

const nodeResource = "US-01 = ss, us.example.com, 443, encrypt-method=aes-128-gcm, password=test";

describe("Surge-compatible profiles", () => {
  it("builds a complete Surge profile around converted proxy lines", () => {
    const output = createSurgeProfile(nodeResource, 12);

    expect(output).toContain("#!MANAGED-CONFIG __FLACIER_SUBSCRIPTION_URL__ interval=43200");
    expect(output).toContain("[General]\n");
    expect(output).toContain("[Proxy]\nUS-01 = ss, us.example.com");
    expect(output).toContain("[Proxy Group]\nGLOBAL = select, AUTO");
    expect(output).not.toContain("🖐 手动选择");
    expect(output).toContain("AI = select, GLOBAL, AUTO, 🇺🇸 美国固定 IP, 🇺🇸 美国, DIRECT, include-all-proxies=true");
    expect(output).toContain(
      "RULE-SET,https://rules.flacier.com/rules/ai/openai.list,AI,update-interval=43200",
    );
    expect(output).toContain("PROCESS-NAME,codex,AI");
    expect(output.trimEnd().endsWith("FINAL,DEFAULT,dns-failed")).toBe(true);
  });

  it("builds a Surfboard profile with the same routing policies", () => {
    const output = createSurfboardProfile(nodeResource, 12);

    expect(output).toContain("#!MANAGED-CONFIG __FLACIER_SUBSCRIPTION_URL__ interval=43200");
    expect(output).toContain("[Proxy]\nUS-01 = ss, us.example.com");
    expect(output).toContain("ANIGAMER = select, GLOBAL, AUTO");
    expect(output.trimEnd().endsWith("FINAL,DEFAULT")).toBe(true);
  });

  it("sends Surge's ordinary lookups through the nodes and direct domains to AliDNS", () => {
    const output = createSurgeProfile(nodeResource);

    expect(output).toContain("encrypted-dns-server = https://1.1.1.1/dns-query, https://8.8.8.8/dns-query\nencrypted-dns-follow-outbound-mode = true");
    expect(output).toContain("[Rule]\nIP-CIDR,1.1.1.1/32,AUTO,no-resolve\nIP-CIDR,8.8.8.8/32,AUTO,no-resolve\nIP-CIDR,223.5.5.5/32,DIRECT,no-resolve");
    expect(output).toContain("RULE-SET:https://rules.flacier.com/rules/direct/china-domains.list = server:https://223.5.5.5/dns-query");
  });

  it("maps node hostnames to a plain DNS server, without which Surge would send DoH direct", () => {
    const output = createSurgeProfile(`${nodeResource}\nJP-01 = ss, 192.0.2.10, 443, encrypt-method=aes-128-gcm, password=test`);

    expect(output).toContain("[Host]\nus.example.com = server:223.5.5.5\n");
    expect(output).not.toContain("192.0.2.10 = server");
  });

  it("keeps Surfboard from looking up domains headed for a proxy", () => {
    const output = createSurfboardProfile(nodeResource);
    const addressRules = output.split("\n").filter((line) => /^(IP-CIDR6?|GEOIP),/u.test(line));

    expect(output).toContain("encrypted-dns-server = https://223.5.5.5/dns-query, https://1.12.12.12/dns-query");
    expect(addressRules).toContain("GEOIP,CN,DIRECT,no-resolve");
    expect(addressRules.filter((line) => !line.endsWith(",no-resolve"))).toEqual([]);
    expect(output).not.toContain("/private-ip.list");
  });

  it("rejects a profile fragment with sections instead of proxy lines", () => {
    expect(() => createSurgeProfile("[Proxy]\nUS-01 = direct")).toThrow(
      "Surge node resource is invalid",
    );
  });
});

describe("Surge and Surfboard lines from converted nodes", () => {
  const nodes = [
    { name: "VMESS-WS", type: "vmess", server: "192.0.2.12", port: 443, uuid: "00000000-0000-4000-8000-000000000001", alterId: 0, cipher: "auto", tls: true, servername: "cdn.example.com", network: "ws", "ws-opts": { path: "/ws", headers: { Host: "cdn.example.com" } } },
    { name: "VLESS-REALITY", type: "vless", server: "192.0.2.13", port: 443, uuid: "00000000-0000-4000-8000-000000000002", tls: true, servername: "www.microsoft.com", flow: "xtls-rprx-vision", network: "tcp", "reality-opts": { "public-key": "key", "short-id": "0a1b" } },
    { name: "HY2", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "pass", sni: "www.bing.com", fingerprint: "AB".repeat(32), obfs: "salamander", "obfs-password": "obfs" },
    { name: "TUIC", type: "tuic", server: "192.0.2.18", port: 443, uuid: "00000000-0000-4000-8000-000000000003", password: "pass", sni: "tuic.example.com" },
    { name: "ANYTLS", type: "anytls", server: "192.0.2.19", port: 443, password: "pass", sni: "anytls.example.com" },
    { name: "HTTP", type: "http", server: "192.0.2.21", port: 8080, username: "user", password: "pass" },
  ];
  const lineOf = (output: string, name: string) => output.split("\n").find((line) => line.startsWith(`${name}=`))!;

  it("writes VLESS, pinned and obfuscated Hysteria2 and AEAD VMess the way Surge documents them", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "surge");
    expect(lineOf(output, "VLESS-REALITY")).toMatch(/^VLESS-REALITY=vless,192\.0\.2\.13,443,username=00000000-0000-4000-8000-000000000002,/);
    expect(lineOf(output, "VLESS-REALITY")).toContain("reality-public-key=key,reality-short-id=0a1b");
    expect(lineOf(output, "HY2")).toContain(`server-cert-fingerprint-sha256=${"ab".repeat(32)}`);
    expect(lineOf(output, "HY2")).toContain("salamander-password=obfs");
    expect(lineOf(output, "HY2")).not.toContain("obfs=");
    expect(lineOf(output, "VMESS-WS")).toContain("ws-headers=Host:cdn.example.com");
    expect(lineOf(output, "VMESS-WS")).toContain("vmess-aead=true");
    expect(lineOf(output, "VMESS-WS")).not.toContain("encrypt-method=auto");
  });

  it("keeps the protocols Surfboard documents and its positional credentials", async () => {
    expect(countTargetCompatibleNodes(nodes, "surfboard")).toBe(nodes.length);
    const output = await produceTarget({} as SubscriptionEnv, nodes, "surfboard");
    for (const name of ["VLESS-REALITY", "HY2", "TUIC", "ANYTLS"]) expect(lineOf(output, name)).toBeDefined();
    expect(lineOf(output, "ANYTLS")).toMatch(/^ANYTLS=anytls,192\.0\.2\.19,443,pass,/);
    expect(lineOf(output, "HTTP")).toMatch(/^HTTP=http,192\.0\.2\.21,8080,user,pass/);
  });

  it("checks a pinned certificate even when the source also skips verification", async () => {
    const output = await produceTarget({} as SubscriptionEnv, [{ ...nodes[2], "skip-cert-verify": true }], "surge");
    expect(lineOf(output, "HY2")).toContain("skip-cert-verify=false");
  });

  it("carries Trojan over WebSocket and leaves out transports the client has no option for", async () => {
    const trojan = { type: "trojan", server: "192.0.2.15", port: 443, password: "pass", sni: "t.example.com" };
    const list = [{ ...trojan, name: "TROJAN-WS", network: "ws", "ws-opts": { path: "/t" } }, { ...trojan, name: "TROJAN-GRPC", network: "grpc" }, { ...nodes[0], name: "VMESS-GRPC", network: "grpc" }];
    for (const client of ["surge", "surfboard"] as const) {
      const output = await produceTarget({} as SubscriptionEnv, list, client);
      expect(output.split("\n")).toHaveLength(1);
      expect(lineOf(output, "TROJAN-WS")).toContain("ws=true,ws-path=/t");
      expect(countTargetCompatibleNodes(list, client)).toBe(1);
    }
  });

  it("states the VMess handshake for legacy servers, whose default differs between the two clients", async () => {
    const legacy = [{ ...nodes[0], alterId: 64 }];
    for (const client of ["surge", "surfboard"] as const) {
      expect(lineOf(await produceTarget({} as SubscriptionEnv, legacy, client), "VMESS-WS")).toContain("vmess-aead=false");
    }
  });

  it("quotes positional Surfboard credentials that contain an equals sign", async () => {
    const output = await produceTarget({} as SubscriptionEnv, [{ ...nodes[4], password: "cGFzcw==" }], "surfboard");
    expect(lineOf(output, "ANYTLS")).toMatch(/^ANYTLS=anytls,192\.0\.2\.19,443,"cGFzcw==",/);
  });

  it("limits VLESS lines in the Surge profile to versions that know the protocol", async () => {
    const lines = (await produceTarget({} as SubscriptionEnv, nodes, "surge-config")).split("\n");
    expect(lines.filter((line) => line.includes("=vless,"))).toEqual([expect.stringMatching(/^#!REQUIREMENT CORE_VERSION>=6012000 VLESS-REALITY=vless,/)]);
    expect(lines.some((line) => line.startsWith("HY2=hysteria2,"))).toBe(true);
  });

  it.each(["surge-config", "surfboard-config", "loon-config"] as const)("builds %s from node names that open like a section or a comment", async (target) => {
    const names = ["[DigitalOcean] 美国 San Francisco · 192.0.2.50", "#1 香港"];
    const output = await produceTarget({} as SubscriptionEnv, names.map((name) => ({ ...nodes[2], name })), target);
    expect(output).toMatch(/^DigitalOcean 美国 San Francisco · 192\.0\.2\.50=hysteria2,/im);
    expect(output).toMatch(/^1 香港=hysteria2,/im);
  });

  it("gives Surfboard http test URLs and region filters that match the whole name", async () => {
    const output = await produceTarget({} as SubscriptionEnv, [...nodes, { ...nodes[5], name: "🇺🇸 美国 01" }], "surfboard-config");
    expect(output).toContain("proxy-test-url = http://cp.cloudflare.com/generate_204");
    expect(output).toContain("internet-test-url = http://cp.cloudflare.com/generate_204");
    const usGroup = output.split("\n").find((line) => line.startsWith("🇺🇸 美国 = "))!;
    expect(usGroup).toMatch(/policy-regex-filter=\(\?i\)\.\*\(\?:.+\)\.\*(,|$)/u);
  });
});
