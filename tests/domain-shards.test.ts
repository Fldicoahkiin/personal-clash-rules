import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { domainShardPath, domainShardUrl, splitDomainRules } from "../src/config/domain-shards";
import { withDomainShard } from "../src/app/lib/rule-files";
import { createRuleSet, matchUrl } from "../src/app/lib/rule-matcher";
import { createRulePreview } from "../src/worker/rule-preview";

const read = (path: string) => readFileSync(new URL(`../public${path}`, import.meta.url), "utf8");
const list = read("/rules/direct/china-domains.list");
const definition = { id: "45", label: "china-domains", path: "", policy: "DIRECT" };

// Looks every listed domain up twice, about 220,000 hosts.
describe("splitting the domestic list", { timeout: 30_000 }, () => {
  // First match in list order, as the tester finds it, looked up by name instead of by scanning 110,000 rules.
  const firstMatch = (content: string) => {
    const rules = new Map<string, { rule: string; index: number }>();
    content.split("\n").forEach((rule, index) => { if (rule.startsWith("DOMAIN") && !rules.has(rule)) rules.set(rule, { rule, index }); });
    return (host: string) => host.split(".").flatMap((_, start, labels) => {
      const domain = labels.slice(start).join(".");
      return [...(start === 0 ? [rules.get(`DOMAIN,${domain}`)] : []), rules.get(`DOMAIN-SUFFIX,${domain}`)];
    }).filter((found) => found !== undefined).sort((left, right) => left.index - right.index)[0]?.rule;
  };

  it("finds the same rule for every listed domain and its subdomains as the whole list", () => {
    const whole = firstMatch(list);
    const parts = splitDomainRules(list).map(firstMatch);
    const part = (host: string) => parts[Number(/(\d+)\.list$/u.exec(domainShardUrl(host))![1])];
    const hosts = list.split("\n").filter((rule) => rule.startsWith("DOMAIN")).map((rule) => rule.split(",")[1])
      .flatMap((domain) => [domain, `www.${domain}`]);
    expect(hosts.filter((host) => part(host)(host) !== whole(host))).toEqual([]);
  });

  it("refuses a rule that is not about a domain, which no part could hold", () => {
    expect(() => splitDomainRules("DOMAIN-KEYWORD,shop\n")).toThrow("only be split by domain");
  });
});

describe("testing a host against the split list", () => {
  afterEach(() => vi.unstubAllGlobals());
  const sharded = [createRuleSet({ ...definition, sharded: true }, "")];
  const serve = (answer: (path: string) => Response) => {
    const requested: string[] = [];
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("fetch", async (path: string) => { requested.push(path); return answer(path); });
    return requested;
  };
  const parts = splitDomainRules(list);
  const part = (path: string) => new Response(parts[Number(/(\d+)\.list$/u.exec(path)![1])], { headers: { "Content-Type": "text/plain" } });

  it("reads one part, named by number only", async () => {
    const requested = serve(part);
    expect(matchUrl("https://item.taobao.com/x", await withDomainShard("https://item.taobao.com/x", sharded))).toMatchObject({ matched: true, rule: "DOMAIN-SUFFIX,taobao.com" });
    expect(requested).toEqual([expect.stringMatching(/^\/rules\/shards\/china-domains\/\d+\.list$/u)]);
  });

  it("requests nothing for an address", async () => {
    const requested = serve(part);
    expect(await withDomainShard("https://160.79.104.10", sharded)).toBe(sharded);
    expect(requested).toEqual([]);
  });

  it("reports a missing part instead of testing against the app page", async () => {
    serve(() => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }));
    await expect(withDomainShard("missing-part.example", sharded)).rejects.toThrow("再点一次测试重试");
  });
});

describe("rule preview", () => {
  const assets = { fetch: async (request: Request) => {
    const path = new URL(request.url).pathname;
    return new Response(path === `${domainShardPath}/index.list` ? "# Source SHA-256: abc\n" : read(path));
  } } as unknown as Pick<Env["ASSETS"], "fetch">;

  it("leaves the domestic list to its parts when the page asks for that", async () => {
    const { ruleSets } = await createRulePreview("flacier", "", assets, true);
    expect(ruleSets.find(({ label }) => label === "china-domains")).toMatchObject({ sharded: true, content: "# Source SHA-256: abc\n" });
    expect(ruleSets.filter((ruleSet) => ruleSet.sharded)).toHaveLength(1);
  });

  it("carries the whole list otherwise", async () => {
    const { ruleSets } = await createRulePreview("flacier", "", assets);
    expect(ruleSets.find(({ label }) => label === "china-domains")).toMatchObject({ content: list });
  });
});
