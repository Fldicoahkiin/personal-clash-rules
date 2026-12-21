import { browserProcessPatterns, mihomoRuleProviders, mihomoRules } from "../config/mihomo-policy";
import { ApiError } from "./api-error";
import { clientGroups, directProcesses, domesticDoh, proxiedDoh, resolverRoutes, selectableNodes } from "./client-policy";

type SingBoxOutbound = Record<string, unknown> & {
  type: string;
  tag: string;
};

function readNodeResource(input: string): {
  outbounds: SingBoxOutbound[];
  endpoints?: unknown[];
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new ApiError(
      502,
      "converter_invalid_response",
      "sing-box node resource is invalid",
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ApiError(
      502,
      "converter_invalid_response",
      "sing-box node resource is invalid",
    );
  }
  const source = parsed as { outbounds?: unknown; endpoints?: unknown };
  if (
    !Array.isArray(source.outbounds)
    || source.outbounds.length === 0
    || source.outbounds.some((outbound) => (
      !outbound
      || typeof outbound !== "object"
      || Array.isArray(outbound)
      || typeof (outbound as { type?: unknown }).type !== "string"
      || typeof (outbound as { tag?: unknown }).tag !== "string"
      || !(outbound as { tag: string }).tag
    ))
  ) {
    throw new ApiError(
      502,
      "converter_invalid_response",
      "sing-box node resource is invalid",
    );
  }
  if (source.endpoints !== undefined && !Array.isArray(source.endpoints)) {
    throw new ApiError(
      502,
      "converter_invalid_response",
      "sing-box node resource is invalid",
    );
  }
  return {
    outbounds: source.outbounds as SingBoxOutbound[],
    ...(source.endpoints ? { endpoints: source.endpoints } : {}),
  };
}

function policyOutbounds(nodeTags: string[], selfHosted?: readonly string[]): SingBoxOutbound[] {
  return clientGroups(nodeTags, selfHosted).map((group) => {
    if (group.type === "url-test") {
      return {
        type: "urltest",
        tag: group.name,
        outbounds: group.nodes,
        url: "https://cp.cloudflare.com/generate_204",
        interval: `${Math.max(1, Math.round((group.interval ?? 300) / 60))}m`,
        tolerance: group.tolerance ?? 80,
      };
    }
    const outbounds = [...group.choices, ...group.nodes];
    return { type: "selector", tag: group.name, outbounds, default: outbounds[0] };
  });
}

// mihomo matches PROCESS-NAME-REGEX against the process name; sing-box's process_path_regex sees the whole path.
function processPathPattern(pattern: string): string {
  return pattern.replace(/^(\(\?i\))?\^/u, (_, flag: string | undefined) => `${flag ?? ""}(^|[/\\\\])`);
}

// sing-box has no built-in GeoIP matching, so GEOIP,CN reads the published ranges.
const chinaIpRuleSet = "china-ip";

// Consecutive entries with the same target share one rule; order between targets is kept.
function appendMatch(rules: Array<Record<string, unknown>>, field: string, value: string, target: Record<string, unknown>) {
  const previous = rules.at(-1);
  const values = previous?.[field] as string[] | undefined;
  if (values && Object.entries(target).every(([key, expected]) => previous?.[key] === expected)) values.push(value);
  else rules.push({ [field]: [value], ...target });
}

function dnsSection() {
  const rules: Array<Record<string, unknown>> = [];
  for (const { kind, value, resolver } of resolverRoutes) appendMatch(rules, kind, value, { action: "route", server: resolver });
  return {
    servers: [
      { type: "https", tag: "proxied", server: new URL(proxiedDoh[0]).hostname, detour: "AUTO" },
      { type: "https", tag: "domestic", server: new URL(domesticDoh[0]).hostname },
      { type: "local", tag: "local" },
    ],
    rules,
    final: "proxied",
    strategy: "ipv4_only",
  };
}

function routeRules(): Array<Record<string, unknown>> {
  const route = (outbound: string) => ({ action: "route", outbound });
  const rules: Array<Record<string, unknown>> = [
    // TUN connections carry only an IP; sniffing recovers the domain the rule sets match on.
    { action: "sniff" },
    { type: "logical", mode: "or", rules: [{ protocol: "dns" }, { port: 53 }], action: "hijack-dns" },
    { process_name: directProcesses, ...route("DIRECT") },
    // Browser STUN takes the exit web pages use, and the Claude app's is refused: a domestic STUN server would otherwise be told the home address.
    { protocol: "stun", process_path_regex: browserProcessPatterns.map(processPathPattern), ...route("DEFAULT") },
    { protocol: "stun", process_path_regex: [processPathPattern("^Claude Helper")], action: "reject" },
  ];
  for (const rule of mihomoRules) {
    const [kind, value, policy] = rule.split(",");
    if (kind === "DOMAIN-SUFFIX") appendMatch(rules, "domain_suffix", value, route(policy));
    else if (kind === "IP-CIDR") appendMatch(rules, "ip_cidr", value, route(policy));
    else if (kind === "PROCESS-NAME-REGEX") rules.push({ process_path_regex: [processPathPattern(value)], ...route(policy) });
    else if (kind === "GEOIP" && value === "CN") rules.push({ rule_set: [chinaIpRuleSet], ...route(policy) });
    else if (kind === "RULE-SET") {
      if (!mihomoRuleProviders[value]) throw new Error(`Unknown rule provider: ${value}`);
      rules.push({ rule_set: [value], ...route(policy) });
      // The TUN keeps an IPv6 address so that IPv6 connections arrive here and are refused instead of leaving around it.
      if (value === "private-ip") rules.push({ ip_version: 6, action: "reject" });
    }
  }
  return rules;
}

function remoteRuleSets(updateIntervalHours: number): Array<Record<string, unknown>> {
  return [...Object.keys(mihomoRuleProviders), chinaIpRuleSet].map((name) => ({
    type: "remote",
    tag: name,
    format: "source",
    url: `https://rules.flacier.com/rules/sing-box/${name}.json`,
    update_interval: `${updateIntervalHours}h`,
  }));
}

export function createSingBoxProfile(nodeResource: string, updateIntervalHours = 6, selfHosted?: readonly string[]): string {
  const nodes = readNodeResource(nodeResource);
  const nodeTags = nodes.outbounds.map((outbound) => outbound.tag);
  const groups = policyOutbounds(nodeTags, selfHosted);
  const reservedTags = new Set(["DIRECT", ...groups.map((group) => group.tag)]);
  if (
    new Set(nodeTags).size !== nodeTags.length
    || nodeTags.some((tag) => reservedTags.has(tag))
  ) {
    throw new ApiError(
      502,
      "converter_invalid_response",
      "sing-box node resource has conflicting tags",
    );
  }
  if (!selectableNodes(nodeTags).length) throw new ApiError(422, "no_nodes_found", "sing-box profile has no selectable nodes");

  return `${JSON.stringify({
    log: {
      level: "info",
      timestamp: true,
    },
    dns: dnsSection(),
    http_clients: [{ tag: "rule-download" }],
    inbounds: [{
      type: "tun",
      tag: "tun-in",
      address: ["172.18.0.1/30", "fdfe:dcba:9876::1/126"],
      auto_route: true,
      strict_route: true,
      // The tailnet's addresses stay on the Tailscale interface; routed into this TUN they would leave through the physical one.
      route_exclude_address: ["100.64.0.0/10", "fd7a:115c:a1e0::/48"],
    }],
    outbounds: [
      { type: "direct", tag: "DIRECT" },
      ...nodes.outbounds,
      ...groups,
    ],
    ...(nodes.endpoints ? { endpoints: nodes.endpoints } : {}),
    route: {
      rules: routeRules(),
      rule_set: remoteRuleSets(updateIntervalHours),
      final: "DEFAULT",
      auto_detect_interface: true,
      default_http_client: "rule-download",
      default_domain_resolver: "domestic",
    },
    experimental: {
      cache_file: {
        enabled: true,
      },
    },
  }, null, 2)}\n`;
}
