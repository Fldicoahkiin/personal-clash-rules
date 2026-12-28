import { describe, expect, it } from "vitest";

import { mihomoProfileRules } from "../src/config/mihomo-policy";
import { matchedExit, routeSections, sectionAt, sectionExit } from "../src/app/lib/route-sections";

describe("route sections", () => {
  it("cover every rule once, in order, without gaps", () => {
    expect(routeSections[0].first).toBe(1);
    expect(routeSections.at(-1)!.last).toBe(mihomoProfileRules.length);
    routeSections.slice(1).forEach((section, i) => expect(section.first).toBe(routeSections[i].last + 1));
    for (const section of routeSections) expect(section.last).toBeGreaterThanOrEqual(section.first);
  });

  it("start each section at its anchor rule", () => {
    expect(mihomoProfileRules[sectionAt(1)!.first - 1]).toMatch(/^PROCESS-NAME,/u);
    expect(routeSections.find(section => section.id === "stun")!.modes).toEqual(["代理"]);
    expect(routeSections.find(section => section.id === "rest")!.first).toBe(mihomoProfileRules.findIndex(rule => rule.startsWith("MATCH,")) + 1);
  });

  it("describe how each section leaves and where proxied traffic goes", () => {
    const byId = Object.fromEntries(routeSections.map(section => [section.id, section]));
    expect(byId.process.modes).toEqual(["直连"]);
    expect(byId.process.exits).toEqual([]);
    expect(byId.apple.modes).toEqual(["直连", "代理"]);
    expect(byId.ai.modes).toEqual(["代理"]);
    expect(byId.ai.exits).toEqual(["Claude", "人机验证", "AI"]);
    expect(sectionExit(byId["anthropic-ip"])).toBe("Claude");
    // The automatic group only takes UDP, so a web request that matches nothing never leaves through it.
    expect(sectionExit(byId.rest)).toBe("未匹配流量");
  });
});

describe("matchedExit", () => {
  const positionOf = (rule: string) => mihomoProfileRules.findIndex(item => item.startsWith(rule)) + 1;

  it("answers for the matched rule, not for the section around it", () => {
    const bilibili = positionOf("RULE-SET,bilibili,");
    expect(sectionAt(bilibili)!.modes).toEqual(["直连", "代理"]);
    expect(matchedExit(bilibili)).toEqual({ mode: "直连", group: "哔哩哔哩" });
    expect(matchedExit(positionOf("RULE-SET,steam-download,"))).toEqual({ mode: "代理", group: "Steam 下载" });
  });

  it("names no group for rules that always go direct", () => {
    expect(matchedExit(positionOf("RULE-SET,china-domains,"))).toEqual({ mode: "直连", group: "" });
  });
});
