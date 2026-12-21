import { defaultDnsSettings } from "../config/dns-settings";
import inlinedRules from "../config/inlined-rules.json";
import {
  browserProcessPatterns,
  FIXED_IP_GROUP,
  mihomoProfileRules,
  mihomoProxyGroups,
  mihomoRules,
} from "../config/mihomo-policy";
import { domesticDoh } from "./mihomo-dns";
import { countryRegionNames, metadataNamePattern, namesMatchingFilter } from "./policy-filters";

// The shared policy as clients other than Mihomo and Shadowrocket receive it.

export type ClientGroup = {
  name: string;
  type: "select" | "url-test";
  /** Other groups and DIRECT, in the order the policy lists them. */
  choices: string[];
  /** Nodes that belong to the group. */
  nodes: string[];
  /** Whether every node qualifies, or those matching `filter`; clients that collect nodes themselves read these. */
  includeAll: boolean;
  filter?: string;
  interval?: number;
  tolerance?: number;
  icon?: string;
};

type PolicyGroup = { name: string; type: string; proxies?: readonly string[]; "include-all"?: boolean; filter?: string; interval?: number; tolerance?: number; icon?: string };

/** Nodes a user can pick: airports also list quota and expiry notices as nodes. */
export function selectableNodes(names: string[]): string[] {
  return names.filter((name) => !metadataNamePattern.test(name));
}

/**
 * Groups with their members written out. A region no node matches is left out, and so is the fixed-IP exit when the
 * subscription has no nodes of its own: clients disagree on an empty group, and some send its traffic direct.
 * Without a subscription to tell its own nodes apart, the fixed-IP exit offers every node, as in the override file.
 */
export function clientGroups(nodeNames: string[], selfHosted?: readonly string[]): ClientGroup[] {
  const selectable = selectableNodes(nodeNames);
  const own = new Set(selfHosted);
  const groups = (mihomoProxyGroups as readonly PolicyGroup[]).map((group) => ({
    group,
    fixed: selfHosted !== undefined && group.name === FIXED_IP_GROUP,
    nodes: selfHosted && group.name === FIXED_IP_GROUP ? nodeNames.filter((name) => own.has(name))
      : countryRegionNames.has(group.name) || group["include-all"] ? namesMatchingFilter(selectable, group.filter) : [],
  }));
  const kept = groups.filter(({ group, fixed, nodes }) => nodes.length > 0 || !(fixed || countryRegionNames.has(group.name)));
  const names = new Set([...kept.map(({ group }) => group.name), "DIRECT"]);
  return kept.map(({ group, fixed, nodes }) => ({
    name: group.name,
    type: group.type as ClientGroup["type"],
    choices: (group.proxies ?? []).filter((name) => names.has(name)),
    nodes,
    includeAll: Boolean(group["include-all"]) && !fixed,
    ...(group.filter === undefined ? {} : { filter: group.filter }),
    ...(group.interval === undefined ? {} : { interval: group.interval }),
    ...(group.tolerance === undefined ? {} : { tolerance: group.tolerance }),
    ...(group.icon === undefined ? {} : { icon: group.icon }),
  }));
}

const goesDirect = new Set(["DIRECT", ...mihomoProxyGroups.filter((group) => group.proxies?.[0] === "DIRECT").map((group) => group.name)]);
const directMatches = (kind: string) => mihomoRules.map((rule) => rule.split(",")).filter(([type, , policy]) => type === kind && goesDirect.has(policy)).map(([, value]) => value);

/** Suffixes and published rule sets whose domains go direct by default, and so resolve through domestic DoH. Local names never need a public resolver. */
export const directSuffixes = directMatches("DOMAIN-SUFFIX");
export const directRuleSets = directMatches("RULE-SET").filter((name) => !name.startsWith("private-"));

type DomainResolver = "domestic" | "proxied" | "local";

/**
 * Which resolver answers a domain, in rule order up to the domestic list; everything after it is proxied. A service that
 * is proxied but also sits in the domestic list has to come first, or its lookup would go to the domestic resolvers.
 */
export const resolverRoutes: Array<{ kind: "domain_suffix" | "rule_set"; value: string; resolver: DomainResolver }> = (() => {
  const domains = mihomoRules.map((rule) => rule.split(",")).filter(([kind, value]) => kind === "DOMAIN-SUFFIX" || (kind === "RULE-SET" && !value.endsWith("-ip")));
  return domains.slice(0, domains.findIndex(([, value]) => value === "china-domains") + 1).map(([kind, value, policy]) => ({
    kind: kind === "RULE-SET" ? "rule_set" : "domain_suffix",
    value,
    resolver: value.startsWith("private-") ? "local" : goesDirect.has(policy) ? "domestic" : "proxied",
  }));
})();

/** Cloudflare and Google answer ordinary lookups through a proxy; AliDNS and DNSPod answer for domains that go direct. */
export const proxiedDoh = defaultDnsSettings.nameservers;
export { domesticDoh } from "./mihomo-dns";

/** Plain UDP resolver for the places a client accepts nothing else. It bootstraps; it sees node hostnames, not sites. */
export const plainDomesticDns = "223.5.5.5";

/** Rules that keep DoH itself on the right exit when a client routes its own lookups. AUTO holds nodes only, never DIRECT. */
export const dohRules: string[] = [
  ...proxiedDoh.map((url) => `IP-CIDR,${new URL(url).hostname}/32,AUTO,no-resolve`),
  ...domesticDoh.map((url) => `IP-CIDR,${new URL(url).hostname}/32,DIRECT,no-resolve`),
];

/** The rules of an address list, written out so that each keeps its no-resolve. */
export function inlineRanges(name: string, policy: string): string[] | undefined {
  const rules = (inlinedRules as Record<string, string[]>)[name];
  return rules?.every((rule) => rule.startsWith("IP-CIDR")) ? rules.map((rule) => `${rule},${policy},no-resolve`) : undefined;
}

/** Host patterns only the local network can answer, for clients whose resolver mapping takes no rule set. */
export const localHosts = inlinedRules["private-domain"].map((rule) => rule.replace(/^DOMAIN-SUFFIX,/u, "*.").replace(/^DOMAIN,/u, ""));

/** Desktop apps that go direct whatever they connect to. */
export const directProcesses = mihomoProfileRules.filter((rule) => /^PROCESS-NAME,[^,]+,DIRECT$/u.test(rule)).map((rule) => rule.split(",")[1]);

/** The same rules for clients that see process names on macOS only. */
export const macProcessRules = directProcesses.filter((name) => !name.endsWith(".exe")).map((name) => `PROCESS-NAME,${name},DIRECT`);

// Surge and Stash match process names with wildcards instead of regular expressions.
const macBrowsers = browserProcessPatterns.filter((pattern) => !pattern.includes(".exe"))
  .map((pattern) => (pattern.endsWith("$") ? pattern.slice(1, -1) : `${pattern.slice(1)}*`).replaceAll("\\.", "."));

/** Browser STUN takes the exit web pages use, and the Claude app's is refused: a domestic STUN server would otherwise be told the home address. */
export const macStunRules = [
  `AND,((PROTOCOL,STUN),(OR,(${macBrowsers.map((name) => `(PROCESS-NAME,${name})`).join(",")}))),DEFAULT`,
  "AND,((PROTOCOL,STUN),(PROCESS-NAME,Claude Helper*)),REJECT",
];

/** The executable a PROCESS-NAME-REGEX rule names, as the command line and as the app spell it. */
export function processSpellings(pattern: string): string[] {
  const name = pattern.replace(/^\(\?i\)/u, "").match(/^\^([\w-]+)/u)?.[1];
  return name ? [name, name[0].toUpperCase() + name.slice(1)] : [];
}
