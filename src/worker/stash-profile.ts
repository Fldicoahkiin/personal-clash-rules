import { stringify as stringifyYaml } from "yaml";

import { mihomoProfileRuleProviders, mihomoRules } from "../config/mihomo-policy";
import { ApiError } from "./api-error";
import { clientGroups, directRuleSets, directSuffixes, dohRules, domesticDoh, inlineRanges, macProcessRules, macStunRules, processSpellings, proxiedDoh, selectableNodes } from "./client-policy";
import { tailscaleDomains } from "./mihomo-dns";
import { readYamlProxyResource } from "./yaml-proxy-resource";

function stashProxyGroups(nodeNames: string[], selfHosted?: readonly string[]): Array<Record<string, unknown>> {
  return clientGroups(nodeNames, selfHosted).map(({ name, type, choices, nodes, interval, tolerance, icon }) => ({
    name,
    type,
    proxies: [...choices, ...nodes],
    ...(type === "url-test" ? { url: "https://cp.cloudflare.com/generate_204", interval, tolerance } : {}),
    icon,
  }));
}

// Stash reads TLS settings as `sni` and `server-cert-fingerprint`, and the Hysteria2 password as `auth`.
function stashProxy(proxy: Record<string, unknown>): Record<string, unknown> {
  const { fingerprint, ...result } = proxy;
  if (result.servername && !result.sni) result.sni = result.servername;
  if (fingerprint) result["server-cert-fingerprint"] = fingerprint;
  if (result.type === "hysteria2" && result.password !== undefined) {
    result.auth = result.password;
    delete result.password;
  }
  return result;
}

// Stash lists PROCESS-NAME but not PROCESS-NAME-REGEX, and documents no-resolve only on single rules.
function stashRules(): string[] {
  return [
    ...dohRules,
    ...macProcessRules,
    ...macStunRules,
    ...mihomoRules.flatMap((rule) => {
      const [kind, value, policy] = rule.split(",");
      if (kind === "PROCESS-NAME-REGEX") return processSpellings(value).map((name) => `PROCESS-NAME,${name},${policy}`);
      return kind === "RULE-SET" ? inlineRanges(value, policy) ?? [`RULE-SET,${value},${policy}`] : [rule];
    }),
  ];
}

// follow-rule sends lookups through the rules, which is what keeps Cloudflare and Google behind a proxy.
function stashDns() {
  const direct = [...directSuffixes.map((suffix) => `+.${suffix}`), ...directRuleSets.map((name) => `rule-set:${name}`)];
  return {
    "follow-rule": true,
    nameserver: proxiedDoh,
    "proxy-server-nameserver": domesticDoh,
    "nameserver-policy": { "rule-set:private-domain": ["system"], ...Object.fromEntries(direct.map((match) => [match, domesticDoh])) },
    "fake-ip-filter": tailscaleDomains,
  };
}

function ruleProviders(rules: string[], updateIntervalHours: number) {
  const used = new Set(rules.filter((rule) => rule.startsWith("RULE-SET,")).map((rule) => rule.split(",")[1]));
  return Object.fromEntries(Object.entries(mihomoProfileRuleProviders).filter(([name]) => used.has(name)).map(([name, provider]) => [
    name,
    { ...provider, interval: updateIntervalHours * 3600 },
  ]));
}

export function createStashProfile(nodeResource: string, updateIntervalHours = 6, selfHosted?: readonly string[]): string {
  const proxies = readYamlProxyResource(nodeResource, "Stash");
  const names = proxies.map((proxy) => String(proxy.name));
  if (!selectableNodes(names).length) throw new ApiError(422, "no_nodes_found", "Stash profile has no selectable nodes");
  const rules = stashRules();
  return stringifyYaml({
    mode: "rule",
    "log-level": "info",
    ipv6: false,
    "profile-update-interval": updateIntervalHours,
    dns: stashDns(),
    proxies: proxies.map(stashProxy),
    "proxy-groups": stashProxyGroups(names, selfHosted),
    "rule-providers": ruleProviders(rules, updateIntervalHours),
    rules,
  }, { aliasDuplicateObjects: false });
}
