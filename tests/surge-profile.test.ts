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
    expect(output).toContain("AI = select, GLOBAL, AUTO, 🇺🇸 美国固定 IP, 🇺🇸 美国, 🇯🇵 日本, 🇸🇬 新加坡, 🇭🇰 香港, 🇨🇳 台湾, 🇰🇷 韩国, 🇪🇺 欧洲, DIRECT, include-all-proxies=true");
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
    expect(output).toContain("ANIGAMER = select, 🇨🇳 台湾, GLOBAL, AUTO");
    expect(output).toContain("FINAL,DEFAULT,dns-failed");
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

  it.each(["surge-config", "surfboard-config", "loon-config"] as const)("builds %s from node names that open like a section or a comment", async (target) => {
    const names = ["[DigitalOcean] 美国 San Francisco · 192.0.2.50", "#1 香港"];
    const output = await produceTarget({} as SubscriptionEnv, names.map((name) => ({ ...nodes[2], name })), target);
    expect(output).toMatch(/^DigitalOcean 美国 San Francisco · 192\.0\.2\.50=hysteria2,/im);
    expect(output).toMatch(/^1 香港=hysteria2,/im);
  });

  it("gives Surfboard http test URLs and region filters that match the whole name", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "surfboard-config");
    expect(output).toContain("proxy-test-url = http://cp.cloudflare.com/generate_204");
    expect(output).toContain("internet-test-url = http://cp.cloudflare.com/generate_204");
    const usGroup = output.split("\n").find((line) => line.startsWith("🇺🇸 美国 = "))!;
    expect(usGroup).toMatch(/policy-regex-filter=\(\?i\)\.\*\(\?:.+\)\.\*(,|$)/u);
  });
});
