import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import inlinedRules from "../src/config/inlined-rules.json";
import {
  renderEgernRuleSet,
  renderSingBoxRuleSet,
} from "../scripts/build-rule-formats.mjs";

const root = resolve(import.meta.dirname, "..");

// Converts every published list, including the full domestic list (about 110,000 entries).
describe("generated client rule formats", { timeout: 30_000 }, () => {
  it("stays aligned with every classical source rule", async () => {
    const manifest = parse(await readFile(resolve(root, "public/rules/manifest.yaml"), "utf8"));

    for (const ruleSet of manifest.ruleSets) {
      const source = await readFile(resolve(root, "public", ruleSet.path), "utf8");
      const egern = await readFile(
        resolve(root, `public/rules/egern/${ruleSet.id}.yaml`),
        "utf8",
      );
      const singBox = await readFile(
        resolve(root, `public/rules/sing-box/${ruleSet.id}.json`),
        "utf8",
      );

      expect(egern, ruleSet.id).toBe(renderEgernRuleSet(source));
      expect(singBox, ruleSet.id).toBe(renderSingBoxRuleSet(source));
    }
  });

  it("inlines the address lists the profiles write out as they are published", async () => {
    const published = await readFile(resolve(root, "public/rules/ai/anthropic-ip.list"), "utf8");
    expect(inlinedRules["ai-anthropic-ip"]).toEqual(published.trim().split("\n").filter((line) => !line.startsWith("#")));
  });

  it("keeps address-only Egern sets from looking domains up", () => {
    expect(parse(renderEgernRuleSet("IP-CIDR,192.0.2.0/24\n"))).toEqual({ no_resolve: true, ip_cidr_set: ["192.0.2.0/24"] });
    expect(parse(renderEgernRuleSet("DOMAIN-SUFFIX,example.com\n"))).not.toHaveProperty("no_resolve");
  });
});
