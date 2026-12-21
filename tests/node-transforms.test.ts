import { describe, expect, it } from "vitest";

import {
  applyNodeTransforms,
  defaultNodeSettings,
  withReachableDialers,
} from "../src/worker/node-transforms";

describe("applyNodeTransforms", () => {
  it("keeps the normalized source order when no settings are enabled", () => {
    const nodes = [
      { name: "Tokyo 2", type: "ss", server: "two.example" },
      { name: "Tokyo 10", type: "ss", server: "ten.example" },
    ];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: false,
      udp: false,
    })).toEqual(nodes);
  });

  it("filters before sequential renaming and natural name sorting", () => {
    const nodes = [
      { name: "🇺🇸 US 10", server: "us-ten.example" },
      { name: "US backup", server: "backup.example" },
      { name: "🇯🇵 JP 1", server: "jp-one.example" },
      { name: "🇺🇸 US 2", server: "us-two.example" },
      { name: "Singapore 1", server: "sg-one.example" },
    ];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: false,
      includePattern: "us|jp",
      excludePattern: "backup",
      renameRules: [
        { pattern: "^🇺🇸\\s*", replacement: "" },
        { pattern: "^🇯🇵\\s*", replacement: "" },
      ],
      sortMode: "name-asc",
      udp: false,
    }).map((node) => node.name)).toEqual([
      "JP 1",
      "US 2",
      "US 10",
    ]);
  });

  it("makes renamed and reserved node names unique", () => {
    const nodes = [
      { name: "US 1", server: "one.example" },
      { name: "US 2", server: "two.example" },
      { name: "DIRECT", server: "direct.example" },
      { name: "🇯🇵 日本", server: "japan.example" },
    ];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: false,
      renameRules: [{ pattern: "US \\d+", replacement: "US" }],
      udp: false,
    }).map((node) => node.name)).toEqual([
      "US · 2",
      "US · 3",
      "DIRECT · 2",
      "🇯🇵 日本 · 2",
    ]);
  });

  it("supports descending natural name order", () => {
    const nodes = [
      { name: "Tokyo 2" },
      { name: "Tokyo 10" },
      { name: "Tokyo 1" },
    ];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: false,
      sortMode: "name-desc",
      udp: false,
    }).map((node) => node.name)).toEqual([
      "Tokyo 10",
      "Tokyo 2",
      "Tokyo 1",
    ]);
  });

  it("keeps the original name when a rename would leave it empty", () => {
    const nodes = [{ name: "remove-me", server: "one.example" }];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: false,
      renameRules: [{ pattern: ".+", replacement: "" }],
      udp: false,
    })).toEqual(nodes);
  });

  it("adds country flags, node types, and requested transport options", () => {
    const nodes = [{
      name: "US-LAX-01",
      type: "ss",
      server: "one.example",
    }];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: true,
      showNodeType: true,
      udp: true,
      skipCertVerify: true,
      tfo: true,
    })).toEqual([{
      name: "🇺🇸 [SS] US-LAX-01",
      type: "ss",
      server: "one.example",
      udp: true,
      "skip-cert-verify": true,
      tfo: true,
    }]);
  });

  it("preserves explicit TCP-only nodes while enabling UDP for unspecified nodes", () => {
    const nodes = [
      { name: "TCP only", type: "vless", udp: false, tls: true, "skip-cert-verify": false },
      { name: "Default", type: "trojan", server: "default.example" },
      { name: "UDP enabled", type: "ss", udp: true },
    ];
    const original = structuredClone(nodes);
    expect(applyNodeTransforms(nodes, { ...defaultNodeSettings, addCountryFlag: false })).toEqual([
      nodes[0], { ...nodes[1], udp: true }, nodes[2],
    ]);
    expect(applyNodeTransforms(nodes, { ...defaultNodeSettings, addCountryFlag: false, udp: false })).toEqual(nodes);
    expect(nodes).toEqual(original);
  });

  it("keeps explicit platform prefixes first while leaving ordinary country flag naming unchanged", () => {
    const names = ["[Rola] 美国 · 203.0.113.10 · VPS", "[Example ISP] 美国 Las Vegas · 203.0.113.11 · VPS",
      "[平台 A-1_test.io] Japan 1", "US-LAX-01", "🇯🇵 JP 2", "Custom", "[Bad/Label] 美国 1"];
    expect(applyNodeTransforms(names.map(name => ({ name, type: "vless" })), defaultNodeSettings).map(node => node.name)).toEqual([
      ...names.slice(0, 3), "🇺🇸 US-LAX-01", "🇯🇵 JP 2", "Custom", "🇺🇸 [Bad/Label] 美国 1",
    ]);
    expect(applyNodeTransforms([{ name: names[0], type: "vless" }], { ...defaultNodeSettings, showNodeType: true })[0].name)
      .toBe("[Rola] [VLESS] 美国 · 203.0.113.10 · VPS");
  });

  it("shows Taiwan nodes with a flag that renders on China mainland region devices", () => {
    const names = applyNodeTransforms([
      { name: "🇹🇼台湾 | 避免晚高峰使用", type: "hysteria2", server: "tw-one.example" },
      { name: "Taipei 02", type: "ss", server: "tw-two.example" },
      { name: "🇯🇵 Tokyo 01", type: "ss", server: "jp.example" },
    ], { ...defaultNodeSettings, addCountryFlag: true }).map(node => node.name);
    expect(names).toEqual(["🇨🇳台湾 | 避免晚高峰使用", "🇨🇳 Taipei 02", "🇯🇵 Tokyo 01"]);
  });

  it("enables XUDP only for VMess and VLESS nodes", () => {
    const nodes = [
      { name: "VMess", type: "vmess" },
      { name: "VLESS", type: "vless" },
      { name: "SS", type: "ss" },
    ];

    expect(applyNodeTransforms(nodes, {
      ...defaultNodeSettings,
      addCountryFlag: false,
      udp: false,
      xudp: true,
    })).toEqual([
      { name: "VMess", type: "vmess", "packet-encoding": "xudp" },
      { name: "VLESS", type: "vless", "packet-encoding": "xudp" },
      { name: "SS", type: "ss" },
    ]);
  });
});

describe("withReachableDialers", () => {
  // The first node starts the longest walk, deeper than the call stack.
  const chain = (length: number, last: string) => Array.from({ length }, (_, index) => (
    { name: `node ${index}`, "dialer-proxy": index === length - 1 ? last : `node ${index + 1}` }
  ));

  it("keeps a very long chain that ends at a policy", () => {
    expect(withReachableDialers(chain(20_000, "DIRECT"), ["DIRECT"])).toHaveLength(20_000);
  });

  it("leaves out a very long chain that ends where it began", () => {
    expect(withReachableDialers(chain(20_000, "node 0"), ["DIRECT"])).toEqual([]);
  });

  it("leaves out every node that leads into a loop", () => {
    const nodes = [{ name: "outside", "dialer-proxy": "a" }, { name: "a", "dialer-proxy": "b" }, { name: "b", "dialer-proxy": "a" }, { name: "alone" }];
    expect(withReachableDialers(nodes, [])).toEqual([{ name: "alone" }]);
  });
});
