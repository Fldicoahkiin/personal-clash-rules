import { stringify as stringifyYaml } from "yaml";

import { mihomoRuleProviders, mihomoRules } from "../config/mihomo-policy";
import { ApiError } from "./api-error";
import { clientGroups, dohRules, domesticDoh, plainDomesticDns, proxiedDoh, resolverRoutes, selectableNodes, type ClientGroup } from "./client-policy";
import { readYamlProxyResource } from "./yaml-proxy-resource";

function proxyName(proxy: unknown): string {
  if (!proxy || typeof proxy !== "object" || Array.isArray(proxy)) {
    return "";
  }
  const protocol = Object.values(proxy)[0];
  if (!protocol || typeof protocol !== "object" || Array.isArray(protocol)) {
    return "";
  }
  return typeof (protocol as { name?: unknown }).name === "string"
    ? (protocol as { name: string }).name
    : "";
}

function egernPolicyGroup(group: ClientGroup): Record<string, unknown> {
  if (group.type === "url-test") {
    return {
      auto_test: {
        name: group.name,
        policies: group.nodes,
        interval: group.interval ?? 300,
        tolerance: group.tolerance ?? 80,
        timeout: 5,
      },
    };
  }
  return { select: { name: group.name, policies: [...group.choices, ...group.nodes] } };
}

// Ordinary lookups follow the rules to reach their resolver, so the DoH addresses need rules of their own.
function egernDns(updateIntervalSeconds: number) {
  const upstream = { domestic: "domestic", proxied: "proxied", local: "system" };
  return {
    bootstrap: [plainDomesticDns],
    upstreams: { proxied: proxiedDoh, domestic: domesticDoh },
    forward: [
      ...resolverRoutes.map(({ kind, value, resolver }) => kind === "rule_set"
        ? { proxy_rule_set: { match: mihomoRuleProviders[value].url, value: upstream[resolver], update_interval: updateIntervalSeconds } }
        : { domain_suffix: { match: value, value: upstream[resolver] } }),
      { domain_wildcard: { match: "*", value: upstream.proxied } },
    ],
    // Node hostnames, resolved before any proxy is up.
    proxy_nameservers: domesticDoh,
  };
}

function egernRules(updateIntervalSeconds: number): Array<Record<string, unknown>> {
  return [...dohRules, ...mihomoRules].flatMap((rule): Array<Record<string, unknown>> => {
    const [kind, value, policy, ...options] = rule.split(",");
    if (kind === "MATCH") return [{ default: { policy: value } }];
    const inline = { "DOMAIN-SUFFIX": "domain_suffix", "IP-CIDR": "ip_cidr", GEOIP: "geoip" }[kind];
    if (inline) return [{ [inline]: { match: value, policy, ...(options.includes("no-resolve") ? { no_resolve: true } : {}) } }];
    if (kind !== "RULE-SET") return [];
    if (!mihomoRuleProviders[value]) {
      throw new Error(`Unknown rule provider: ${value}`);
    }
    return [{ rule_set: { match: `https://rules.flacier.com/rules/egern/${value}.yaml`, policy, update_interval: updateIntervalSeconds } }];
  });
}

export function createEgernProfile(nodeResource: string, updateIntervalHours = 6, selfHosted?: readonly string[]): string {
  const proxies = readYamlProxyResource(nodeResource, "Egern");
  const names = proxies.map(proxyName);
  if (names.some((name) => !name)) {
    throw new ApiError(502, "converter_invalid_response", "Egern node resource is invalid");
  }
  if (!selectableNodes(names).length) throw new ApiError(422, "no_nodes_found", "Egern profile has no selectable nodes");
  return stringifyYaml({
    ipv6: false,
    vif_only: true,
    dns: egernDns(updateIntervalHours * 3600),
    proxies,
    policy_groups: clientGroups(names, selfHosted).map(egernPolicyGroup),
    rules: egernRules(updateIntervalHours * 3600),
  }, { aliasDuplicateObjects: false });
}
