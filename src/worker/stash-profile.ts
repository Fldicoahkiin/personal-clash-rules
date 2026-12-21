import { stringify as stringifyYaml } from "yaml";

import {
  mihomoProxyGroups,
  mihomoRuleProviders,
  mihomoRules,
} from "../config/mihomo-policy";
import { countryRegionNames, metadataNamePattern, namesMatchingFilter } from "./policy-filters";
import { readYamlProxyResource } from "./yaml-proxy-resource";

// Stash treats a group without members as DIRECT, so region groups no node matches are left out.
function stashProxyGroups(nodeNames: string[]): Array<Record<string, unknown>> {
  const selectable = nodeNames.filter((name) => !metadataNamePattern.test(name));
  const kept = mihomoProxyGroups.filter((group) => !countryRegionNames.has(group.name) || ("filter" in group && namesMatchingFilter(selectable, group.filter).length > 0));
  const available = new Set(kept.map((group) => group.name));
  return kept.map((source) => {
    const group = { ...source } as Record<string, unknown>;
    delete group["empty-fallback"];
    delete group["exclude-type"];
    delete group["exclude-filter"];
    if (Array.isArray(group.proxies)) group.proxies = (group.proxies as string[]).filter((name) => !countryRegionNames.has(name) || available.has(name));
    return group;
  });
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

// Stash lists PROCESS-NAME but not PROCESS-NAME-REGEX. Each regex names one executable in any case, so the two
// spellings in use, `claude` for the command line and `Claude` for the app, are written out.
function stashRules(): string[] {
  return mihomoRules.flatMap((rule) => {
    if (!rule.startsWith("PROCESS-NAME-REGEX,")) return [rule];
    const [, pattern, policy] = rule.split(",");
    const name = pattern.replace(/^\(\?i\)/u, "").match(/^\^([\w-]+)/u)?.[1];
    return name ? [name, name[0].toUpperCase() + name.slice(1)].map((spelling) => `PROCESS-NAME,${spelling},${policy}`) : [];
  });
}

function ruleProviders(updateIntervalHours: number) {
  return Object.fromEntries(Object.entries(mihomoRuleProviders).map(([name, provider]) => [
    name,
    { ...provider, interval: updateIntervalHours * 3600 },
  ]));
}

export function createStashProfile(nodeResource: string, updateIntervalHours = 6): string {
  const proxies = readYamlProxyResource(nodeResource, "Stash");
  return stringifyYaml({
    mode: "rule",
    "log-level": "info",
    ipv6: true,
    "profile-update-interval": updateIntervalHours,
    proxies: proxies.map(stashProxy),
    "proxy-groups": stashProxyGroups(proxies.map((proxy) => String(proxy.name))),
    "rule-providers": ruleProviders(updateIntervalHours),
    rules: stashRules(),
  });
}
