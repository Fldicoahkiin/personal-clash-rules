import {
  mihomoProxyGroups,
  mihomoRuleProviders,
  mihomoRules,
} from "../config/mihomo-policy";
import { ApiError } from "./api-error";

export const managedProfileUrlPlaceholder = "__FLACIER_SUBSCRIPTION_URL__";

type SurgeGroup = {
  name: string;
  type: string;
  proxies?: readonly string[];
  filter?: string;
  "include-all"?: boolean;
  interval?: number;
  tolerance?: number;
};

function readProxyLines(input: string, client: "Surge" | "Surfboard"): string {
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
  return lines.map((line) => (client === "Surge" && /^[^=]+=\s*vless\s*,/u.test(line) ? `#!REQUIREMENT CORE_VERSION>=6012000 ${line}` : line)).join("\n");
}

// Surfboard applies policy-regex-filter to the whole name, so a search pattern is padded to match it.
function fullMatch(filter: string): string {
  const flag = filter.startsWith("(?i)") ? "(?i)" : "";
  return `${flag}.*(?:${filter.slice(flag.length)}).*`;
}

function surgeGroupLine(source: (typeof mihomoProxyGroups)[number], client: "Surge" | "Surfboard"): string {
  const group = source as SurgeGroup;
  const members = [...(group.proxies ?? [])];
  const parameters: string[] = [];
  if (group["include-all"]) {
    parameters.push("include-all-proxies=true");
  }
  if (group.filter) {
    parameters.push(`policy-regex-filter=${client === "Surfboard" ? fullMatch(group.filter) : group.filter}`);
  } else if (group["include-all"]) {
    parameters.push("policy-regex-filter=(?i)^(?!.*(剩余|流量|到期|官网|客服|订阅)).*$");
  }
  if (group.interval !== undefined) {
    parameters.push(`interval=${group.interval}`);
  }
  if (group.tolerance !== undefined) {
    parameters.push(`tolerance=${group.tolerance}`);
  }
  return `${group.name} = ${[group.type, ...members, ...parameters].join(", ")}`;
}

function surgeRules(updateIntervalSeconds: number): string[] {
  return mihomoRules.flatMap((rule) => {
    if (rule.startsWith("PROCESS-NAME-REGEX,")) {
      return [];
    }
    if (rule === "MATCH,DEFAULT") {
      return ["FINAL,DEFAULT,dns-failed"];
    }
    if (!rule.startsWith("RULE-SET,")) {
      return [rule];
    }
    const [, name, policy, ...options] = rule.split(",");
    const provider = mihomoRuleProviders[name];
    if (!provider) {
      throw new Error(`Unknown rule provider: ${name}`);
    }
    return [[
      "RULE-SET",
      provider.url,
      policy,
      ...options,
      `update-interval=${updateIntervalSeconds}`,
    ].join(",")];
  });
}

function createProfile(
  nodeResource: string,
  client: "Surge" | "Surfboard",
  updateIntervalHours: number,
): string {
  const updateIntervalSeconds = updateIntervalHours * 3600;
  const testUrl = `${client === "Surfboard" ? "http" : "https"}://cp.cloudflare.com/generate_204`;
  const sections = [
    `#!MANAGED-CONFIG ${managedProfileUrlPlaceholder} interval=${updateIntervalSeconds} strict=false`,
    "",
    "[General]",
    "loglevel = notify",
    "dns-server = system, 1.1.1.1",
    "ipv6 = true",
    // Surfboard tests only over http.
    `internet-test-url = ${testUrl}`,
    `proxy-test-url = ${testUrl}`,
    "test-timeout = 5",
    "",
    "[Proxy]",
    readProxyLines(nodeResource, client),
    "",
    "[Proxy Group]",
    ...mihomoProxyGroups.map((group) => surgeGroupLine(group, client)),
    "",
    "[Rule]",
    "PROCESS-NAME,codex,AI",
    "PROCESS-NAME,claude,CLAUDE",
    ...surgeRules(updateIntervalSeconds),
    "",
  ];
  return sections.join("\n");
}

export function createSurgeProfile(nodeResource: string, updateIntervalHours = 6): string {
  return createProfile(nodeResource, "Surge", updateIntervalHours);
}

export function createSurfboardProfile(nodeResource: string, updateIntervalHours = 6): string {
  return createProfile(nodeResource, "Surfboard", updateIntervalHours);
}
