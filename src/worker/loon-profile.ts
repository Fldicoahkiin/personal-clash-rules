import { mihomoRuleProviders, mihomoRules } from "../config/mihomo-policy";
import { ApiError } from "./api-error";
import { clientGroups, domesticDoh, inlineRanges, localHosts, macProcessRules, plainDomesticDns, processSpellings, selectableNodes, type ClientGroup } from "./client-policy";

function readLoonNodes(input: string): { content: string; names: string[] } {
  const lines = input.trim().split(/\r?\n/u);
  const nodeLines = lines.filter((line) => {
    const trimmed = line.trim();
    return trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("//");
  });
  const names = nodeLines.map((line) => line.slice(0, line.indexOf("=")).trim());
  if (
    nodeLines.length === 0
    || nodeLines.some((line) => line.trim().startsWith("[") || !line.includes("="))
    || names.some((name) => !name)
  ) {
    throw new ApiError(502, "converter_invalid_response", "Loon node resource is invalid");
  }
  return { content: lines.join("\n"), names: [...new Set(names)] };
}

function loonGroupLine(group: ClientGroup): string {
  if (group.type === "url-test") {
    return `${group.name} = url-test, ${group.nodes.join(", ")}, url=https://cp.cloudflare.com/generate_204, interval=${group.interval ?? 300}`;
  }
  return `${group.name} = select, ${[...group.choices, ...group.nodes].join(", ")}`;
}

// Loon matches every domain rule before it considers IP rules, so these keep their order relative to the rule sets.
// Its DNS cannot be sent through a proxy: IP rules never resolve a domain, so names no rule matched stay unlooked-up.
function loonLocalRules(): string[] {
  return [
    ...macProcessRules,
    ...mihomoRules.flatMap((rule) => {
      const [kind, value, policy] = rule.split(",");
      if (kind === "PROCESS-NAME-REGEX") return processSpellings(value).slice(0, 1).map((name) => `PROCESS-NAME,${name},${policy}`);
      if (kind === "RULE-SET") return inlineRanges(value, policy) ?? [];
      if (kind === "GEOIP") return [`${rule},no-resolve`];
      return kind === "MATCH" ? [] : [rule];
    }),
    "FINAL,DEFAULT",
  ];
}

function loonRemoteRules(updateIntervalSeconds: number): string[] {
  return mihomoRules.flatMap((rule) => {
    const [kind, name, policy] = rule.split(",");
    if (kind !== "RULE-SET" || inlineRanges(name, policy)) return [];
    const provider = mihomoRuleProviders[name];
    if (!provider) {
      throw new Error(`Unknown rule provider: ${name}`);
    }
    return [`${provider.url}, policy=${policy}, tag=${name}, enabled=true, update-interval=${updateIntervalSeconds}`];
  });
}

export function createLoonProfile(nodeResource: string, updateIntervalHours = 6, selfHosted?: readonly string[]): string {
  const nodes = readLoonNodes(nodeResource);
  if (!selectableNodes(nodes.names).length) throw new ApiError(422, "no_nodes_found", "Loon profile has no selectable nodes");
  return [
    "[General]",
    "ip-mode = v4-only",
    "ipv6-vif = off",
    `dns-server = ${plainDomesticDns}`,
    `doh-server = ${domesticDoh.join(",")}`,
    "udp-fallback-mode = REJECT",
    "internet-test-url = https://cp.cloudflare.com/generate_204",
    "proxy-test-url = https://cp.cloudflare.com/generate_204",
    "",
    "[Host]",
    ...localHosts.map((host) => `${host} = server:system`),
    "",
    "[Proxy]",
    nodes.content,
    "",
    "[Proxy Group]",
    ...clientGroups(nodes.names, selfHosted).map(loonGroupLine),
    "",
    "[Rule]",
    ...loonLocalRules(),
    "",
    "[Remote Rule]",
    ...loonRemoteRules(updateIntervalHours * 3600),
    "",
  ].join("\n");
}
