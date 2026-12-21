import { isIP } from "node:net";

import { metadataFilter, mihomoRuleProviders, mihomoRules } from "../config/mihomo-policy";
import { ApiError } from "./api-error";
import {
  clientGroups, directRuleSets, directSuffixes, dohRules, domesticDoh, inlineRanges, localHosts, macProcessRules, macStunRules,
  plainDomesticDns, processSpellings, proxiedDoh, type ClientGroup,
} from "./client-policy";
import { tailscaleDomains } from "./mihomo-dns";

export const managedProfileUrlPlaceholder = "__FLACIER_SUBSCRIPTION_URL__";

type SurgeNode = { name: string; server: string };

function readNodes(input: string, client: "Surge" | "Surfboard"): { content: string; nodes: SurgeNode[] } {
  const lines = input.trim().split(/\r?\n/u);
  const proxyLines = lines.filter((line) => {
    const trimmed = line.trim();
    return trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("//");
  });
  if (
    proxyLines.length === 0
    || proxyLines.some((line) => line.trim().startsWith("[") || !line.includes("="))
  ) {
    throw new ApiError(502, "converter_invalid_response", `${client} node resource is invalid`);
  }
  // Surge reads VLESS from Mac 6.12.0 and iOS 6.0.0; earlier versions take a line with this prefix as a comment.
  const content = lines.map((line) => (client === "Surge" && /^[^=]+=\s*vless\s*,/u.test(line) ? `#!REQUIREMENT CORE_VERSION>=6012000 ${line}` : line)).join("\n");
  const nodes = proxyLines.map((line) => {
    const [, server = ""] = line.slice(line.indexOf("=") + 1).split(",");
    return { name: line.slice(0, line.indexOf("=")).trim(), server: server.trim() };
  });
  return { content, nodes };
}

// Surfboard applies policy-regex-filter to the whole name, so a search pattern is padded to match it.
function fullMatch(filter: string): string {
  const flag = filter.startsWith("(?i)") ? "(?i)" : "";
  return `${flag}.*(?:${filter.slice(flag.length)}).*`;
}

function surgeGroupLine(group: ClientGroup, client: "Surge" | "Surfboard"): string {
  const members = [...group.choices];
  const parameters: string[] = [];
  if (group.includeAll) {
    const filter = group.filter ?? `(?i)^(?!.*${metadataFilter.replace("(?i)", "")}).*$`;
    parameters.push("include-all-proxies=true");
    parameters.push(`policy-regex-filter=${group.filter && client === "Surfboard" ? fullMatch(filter) : filter}`);
  } else {
    members.push(...group.nodes);
  }
  if (group.interval !== undefined) {
    parameters.push(`interval=${group.interval}`);
  }
  if (group.tolerance !== undefined) {
    parameters.push(`tolerance=${group.tolerance}`);
  }
  return `${group.name} = ${[group.type, ...members, ...parameters].join(", ")}`;
}

function profileRules(client: "Surge" | "Surfboard", updateIntervalSeconds: number): string[] {
  return mihomoRules.flatMap((rule) => {
    const [kind, name, policy, ...options] = rule.split(",");
    // Surfboard matches Android package names here.
    if (kind === "PROCESS-NAME-REGEX") return client === "Surge" ? processSpellings(name).map((process) => `PROCESS-NAME,${process},${policy}`) : [];
    if (kind === "MATCH") return [client === "Surge" ? `FINAL,${name},dns-failed` : `FINAL,${name}`];
    // Surfboard's DNS always goes out directly, so no rule may look up a domain that is headed for a proxy.
    if (kind === "GEOIP" && client === "Surfboard") return [`${rule},no-resolve`];
    if (kind !== "RULE-SET") return [rule];
    const inline = client === "Surfboard" ? inlineRanges(name, policy) : undefined;
    if (inline) return inline;
    const provider = mihomoRuleProviders[name];
    if (!provider) {
      throw new Error(`Unknown rule provider: ${name}`);
    }
    return [["RULE-SET", provider.url, policy, ...options, `update-interval=${updateIntervalSeconds}`].join(",")];
  });
}

// Surge sends a DoH connection direct when the proxy it would use needs a lookup itself, unless [Host] maps that
// proxy to a plain DNS server or an address.
function surgeHosts(nodes: SurgeNode[]): string[] {
  const nodeHosts = [...new Set(nodes.map(({ server }) => server))].filter((server) => server && !isIP(server));
  const direct = `server:${domesticDoh[0]}`;
  return [
    ...nodeHosts.map((host) => `${host} = server:${plainDomesticDns}`),
    ...localHosts.map((host) => `${host} = server:system`),
    ...directSuffixes.flatMap((suffix) => [`${suffix} = ${direct}`, `*.${suffix} = ${direct}`]),
    ...directRuleSets.map((name) => `RULE-SET:${mihomoRuleProviders[name].url} = ${direct}`),
  ];
}

const surgeDns = [
  `dns-server = ${plainDomesticDns}`,
  `encrypted-dns-server = ${proxiedDoh.join(", ")}`,
  "encrypted-dns-follow-outbound-mode = true",
  `always-real-ip = ${tailscaleDomains.flatMap((domain) => [domain.replace("+.", ""), domain.replace("+", "*")]).join(", ")}`,
  "tun-excluded-routes = 100.64.0.0/10",
];
const surfboardDns = [
  `dns-server = ${plainDomesticDns}`,
  `encrypted-dns-server = ${domesticDoh.join(", ")}`,
];

function createProfile(
  nodeResource: string,
  client: "Surge" | "Surfboard",
  updateIntervalHours: number,
  selfHosted?: readonly string[],
): string {
  const updateIntervalSeconds = updateIntervalHours * 3600;
  const testUrl = `${client === "Surfboard" ? "http" : "https"}://cp.cloudflare.com/generate_204`;
  const { content, nodes } = readNodes(nodeResource, client);
  const sections = [
    `#!MANAGED-CONFIG ${managedProfileUrlPlaceholder} interval=${updateIntervalSeconds} strict=false`,
    "",
    "[General]",
    ...(client === "Surge" ? ["loglevel = notify", ...surgeDns] : surfboardDns),
    "ipv6 = false",
    "udp-policy-not-supported-behaviour = REJECT",
    // Surfboard tests only over http.
    `internet-test-url = ${testUrl}`,
    `proxy-test-url = ${testUrl}`,
    "test-timeout = 5",
    "",
    "[Host]",
    ...(client === "Surge" ? surgeHosts(nodes) : localHosts.map((host) => `${host} = server:system`)),
    "",
    "[Proxy]",
    content,
    "",
    "[Proxy Group]",
    ...clientGroups(nodes.map(({ name }) => name), selfHosted).map((group) => surgeGroupLine(group, client)),
    "",
    "[Rule]",
    ...(client === "Surge" ? [...dohRules, ...macProcessRules, ...macStunRules.map((rule) => `${rule} #!MACOS-ONLY`)] : []),
    ...profileRules(client, updateIntervalSeconds),
    "",
  ];
  return sections.join("\n");
}

export function createSurgeProfile(nodeResource: string, updateIntervalHours = 6, selfHosted?: readonly string[]): string {
  return createProfile(nodeResource, "Surge", updateIntervalHours, selfHosted);
}

export function createSurfboardProfile(nodeResource: string, updateIntervalHours = 6, selfHosted?: readonly string[]): string {
  return createProfile(nodeResource, "Surfboard", updateIntervalHours, selfHosted);
}
