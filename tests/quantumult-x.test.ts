import { describe, expect, it } from "vitest";

import { countTargetCompatibleNodes, produceTarget } from "../src/worker/sub-store/produce";
import type { SubscriptionEnv } from "../src/worker/types";

describe("Quantumult X lines from converted nodes", () => {
  const nodes = [
    { name: "VLESS-REALITY", type: "vless", server: "192.0.2.13", port: 443, uuid: "00000000-0000-4000-8000-000000000002", tls: true, servername: "www.microsoft.com", flow: "xtls-rprx-vision", network: "tcp", "reality-opts": { "public-key": "key", "short-id": "0a1b" } },
    { name: "VLESS-WSS", type: "vless", server: "192.0.2.14", port: 443, uuid: "00000000-0000-4000-8000-000000000003", tls: true, servername: "cdn.example.com", network: "ws", "ws-opts": { path: "/vless" } },
    { name: "HY2", type: "hysteria2", server: "192.0.2.16", port: 2087, password: "pass", sni: "www.bing.com", fingerprint: "AB".repeat(32), obfs: "salamander", "obfs-password": "obfs", alpn: ["h3"], udp: true },
    { name: "TROJAN", type: "trojan", server: "192.0.2.15", port: 443, password: "pass", sni: "trojan.example.com", "skip-cert-verify": true },
    { name: "TUIC", type: "tuic", server: "192.0.2.18", port: 443, uuid: "00000000-0000-4000-8000-000000000004", password: "pass" },
  ];
  const lineOf = (output: string, tag: string) => output.split("\n").find((line) => line.endsWith(`tag=${tag}`))!;

  it("enables TLS for VLESS through obfs, the way the sample configuration does", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "quantumult-x");
    expect(lineOf(output, "VLESS-REALITY")).toContain("obfs=over-tls,obfs-host=www.microsoft.com");
    expect(lineOf(output, "VLESS-REALITY")).toContain("vless-flow=xtls-rprx-vision");
    expect(lineOf(output, "VLESS-WSS")).toContain("obfs=wss,obfs-uri=/vless,obfs-host=cdn.example.com");
    for (const legacy of ["over-tls=true", "tls-host=", ",flow="]) expect(lineOf(output, "VLESS-REALITY")).not.toContain(legacy);
  });

  it("writes Hysteria2 with Salamander and a verified certificate pin", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "quantumult-x");
    expect(lineOf(output, "HY2")).toMatch(/^hysteria2=192\.0\.2\.16:2087,password=pass,tls-host=www\.bing\.com,/);
    expect(lineOf(output, "HY2")).toContain("salamander-password=obfs");
    expect(lineOf(output, "HY2")).toContain(`tls-verification=true,tls-cert-sha256=${"ab".repeat(32)}`);
  });

  it("checks a pinned certificate even when the source also skips verification", async () => {
    const output = await produceTarget({} as SubscriptionEnv, [{ ...nodes[2], "skip-cert-verify": true }], "quantumult-x");
    expect(lineOf(output, "HY2")).toContain("tls-verification=true");
  });

  it("carries Trojan over WebSocket through obfs=wss", async () => {
    const node = { name: "TROJAN-WS", type: "trojan", server: "192.0.2.15", port: 443, password: "pass", sni: "t.example.com", network: "ws", "ws-opts": { path: "/t" } };
    const output = await produceTarget({} as SubscriptionEnv, [node], "quantumult-x");
    expect(lineOf(output, "TROJAN-WS")).toContain("obfs=wss,obfs-uri=/t,obfs-host=t.example.com");
    expect(output).not.toContain("over-tls=");
  });

  it("gives VMess a cipher Quantumult X lists and turns AEAD off for legacy servers", async () => {
    const vmess = { type: "vmess", server: "192.0.2.12", port: 80, uuid: "00000000-0000-4000-8000-000000000005", cipher: "auto" };
    const output = await produceTarget({} as SubscriptionEnv, [{ ...vmess, name: "AEAD", alterId: 0 }, { ...vmess, name: "LEGACY", alterId: 64 }], "quantumult-x");
    expect(lineOf(output, "AEAD")).toContain("method=aes-128-gcm");
    expect(lineOf(output, "AEAD")).not.toContain("aead=");
    expect(lineOf(output, "LEGACY")).toContain("aead=false");
  });

  it("states certificate verification instead of the skip flag Quantumult X does not read", async () => {
    const output = await produceTarget({} as SubscriptionEnv, nodes, "quantumult-x");
    expect(lineOf(output, "TROJAN")).toContain("tls-verification=false");
    expect(output).not.toContain("skip-cert-verify");
    expect(output).not.toContain("alpn=");
    expect(countTargetCompatibleNodes(nodes, "quantumult-x")).toBe(4);
  });
});
