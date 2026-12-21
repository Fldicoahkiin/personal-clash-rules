import {
  countryGroupNames,
  countryFlagRules,
  mihomoPolicyDisplayNames,
  mihomoProxyGroups,
} from "../config/mihomo-policy";
import { ApiError } from "./api-error";
import { dnsProxyGroupName } from "./mihomo-dns";

export type NodeSortMode = "source" | "name-asc" | "name-desc";

export interface NodeRenameRule {
  pattern: string;
  replacement: string;
}

export interface NodeSettings {
  addCountryFlag: boolean;
  includePattern: string;
  excludePattern: string;
  renameRules: NodeRenameRule[];
  showNodeType: boolean;
  skipCertVerify: boolean;
  sortMode: NodeSortMode;
  tfo: boolean;
  udp: boolean;
  xudp: boolean;
}

export interface SubscriptionNode {
  name: string;
  [key: string]: unknown;
}

export const defaultNodeSettings: NodeSettings = {
  addCountryFlag: true,
  includePattern: "",
  excludePattern: "",
  renameRules: [],
  showNodeType: false,
  skipCertVerify: false,
  sortMode: "source",
  tfo: false,
  udp: true,
  xudp: false,
};

const maximumFilterLength = 256;
const maximumRenameLength = 128;
const maximumRenameRules = 12;
const platformNamePrefix = /^\[[\p{L}\p{N}._-][\p{L}\p{N} ._-]{0,23}\]\s+/u;
const sortModes = new Set<NodeSortMode>(["source", "name-asc", "name-desc"]);
const nameCollator = new Intl.Collator("en", {
  numeric: true,
  sensitivity: "base",
});

function readPattern(
  value: unknown,
  maximum: number,
  allowEmpty: boolean,
): string {
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_node_settings", "Node pattern must be a string");
  }
  const pattern = value.trim();
  if ((!allowEmpty && !pattern) || pattern.length > maximum) {
    throw new ApiError(400, "invalid_node_settings", "Node pattern is invalid");
  }
  return pattern;
}

function compilePattern(pattern: string, flags: string): RegExp {
  try {
    return new RegExp(pattern, flags);
  } catch {
    throw new ApiError(400, "invalid_node_pattern", "Node pattern is not valid regular expression");
  }
}

function readBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new ApiError(400, "invalid_node_settings", "Node option must be a boolean");
  }
  return value;
}

export function parseNodeSettings(input: Record<string, unknown>): NodeSettings {
  const includePattern = readPattern(
    input.includePattern,
    maximumFilterLength,
    true,
  );
  const excludePattern = readPattern(
    input.excludePattern,
    maximumFilterLength,
    true,
  );
  if (includePattern) {
    compilePattern(includePattern, "iu");
  }
  if (excludePattern) {
    compilePattern(excludePattern, "iu");
  }

  if (!Array.isArray(input.renameRules) || input.renameRules.length > maximumRenameRules) {
    throw new ApiError(400, "invalid_node_settings", "Rename rules are invalid");
  }
  const renameRules = input.renameRules.map((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new ApiError(400, "invalid_node_settings", "Rename rule must be an object");
    }
    const rule = candidate as Record<string, unknown>;
    const pattern = readPattern(rule.pattern, maximumRenameLength, false);
    if (typeof rule.replacement !== "string" || rule.replacement.length > maximumRenameLength) {
      throw new ApiError(400, "invalid_node_settings", "Rename replacement is invalid");
    }
    compilePattern(pattern, "giu");
    return { pattern, replacement: rule.replacement };
  });

  if (typeof input.sortMode !== "string" || !sortModes.has(input.sortMode as NodeSortMode)) {
    throw new ApiError(400, "invalid_node_settings", "Node sort mode is invalid");
  }

  return {
    addCountryFlag: readBoolean(input.addCountryFlag),
    includePattern,
    excludePattern,
    renameRules,
    showNodeType: readBoolean(input.showNodeType),
    skipCertVerify: readBoolean(input.skipCertVerify),
    sortMode: input.sortMode as NodeSortMode,
    tfo: readBoolean(input.tfo),
    udp: readBoolean(input.udp),
    xudp: readBoolean(input.xudp),
  };
}

// Apple hides 🇹🇼 on devices set to the China mainland region, where it shows as an empty box.
function withCountryFlag(source: string): string {
  const name = source.replaceAll("🇹🇼", "🇨🇳");
  if (/^\p{Regional_Indicator}{2}\s*/u.test(name) || platformNamePrefix.test(name)) {
    return name;
  }
  const match = countryFlagRules.find((rule) => new RegExp(rule.filter, "iu").test(name));
  return match ? `${match.flag} ${name}` : name;
}

function withNodeType(name: string, type: unknown): string {
  if (typeof type !== "string" || !type.trim()) {
    return name;
  }
  const platform = name.match(platformNamePrefix);
  if (platform) return `${platform[0]}[${type.toUpperCase()}] ${name.slice(platform[0].length)}`;
  const flag = name.match(/^(\p{Regional_Indicator}{2})\s*/u);
  const withoutFlag = flag ? name.slice(flag[0].length) : name;
  const typed = `[${type.toUpperCase()}] ${withoutFlag}`;
  return flag ? `${flag[1]} ${typed}` : typed;
}

/** Numbers names that are taken. Each name goes on from its last number, so thousands of nodes may share one. */
export function uniqueNames(taken: Iterable<string>): (name: string) => string {
  const names = new Set(taken);
  const next = new Map<string, number>();
  return (base) => {
    let name = base;
    for (let suffix = next.get(base) ?? 2; names.has(name); suffix += 1) {
      name = `${base} · ${suffix}`;
      next.set(base, suffix + 1);
    }
    names.add(name);
    return name;
  };
}

export function applyNodeTransforms(
  nodes: SubscriptionNode[],
  settings: NodeSettings,
): SubscriptionNode[] {
  const include = settings.includePattern
    ? compilePattern(settings.includePattern, "iu")
    : null;
  const exclude = settings.excludePattern
    ? compilePattern(settings.excludePattern, "iu")
    : null;
  const renameRules = settings.renameRules.map((rule) => ({
    expression: compilePattern(rule.pattern, "giu"),
    replacement: rule.replacement,
  }));
  const uniqueName = uniqueNames([
    // Built-in policies and the groups the outputs add under their displayed names.
    "DIRECT",
    "REJECT",
    "REJECT-DROP",
    "PASS",
    "COMPATIBLE",
    "PROXY",
    dnsProxyGroupName,
    ...Object.values(mihomoPolicyDisplayNames),
    // Keep prior collision suffixes stable for existing node selections.
    ...Object.keys(countryGroupNames),
    ...mihomoProxyGroups.map((group) => group.name),
  ]);

  const finalNames = new Map<string, string>();
  const transformed = nodes.flatMap((node) => {
    if (include && !include.test(node.name)) {
      return [];
    }
    if (exclude?.test(node.name)) {
      return [];
    }

    const renamed = renameRules.reduce(
      (name, rule) => name.replace(rule.expression, rule.replacement),
      node.name,
    ).trim();
    const name = uniqueName(settings.showNodeType
      ? withNodeType(settings.addCountryFlag ? withCountryFlag(renamed || node.name) : renamed || node.name, node.type)
      : settings.addCountryFlag ? withCountryFlag(renamed || node.name) : renamed || node.name);
    finalNames.set(node.name, name);
    return [{
      ...node,
      ...(settings.xudp && (node.type === "vmess" || node.type === "vless")
        ? { "packet-encoding": "xudp" }
        : {}),
      ...(settings.udp && node.udp !== false ? { udp: true } : {}),
      ...(settings.skipCertVerify ? { "skip-cert-verify": true } : {}),
      ...(settings.tfo ? { tfo: true } : {}),
      name,
    }];
  }).map((node: SubscriptionNode) => {
    const dialer = finalNames.get(String(node["dialer-proxy"]));
    return dialer ? { ...node, "dialer-proxy": dialer } : node;
  });

  if (settings.sortMode === "source") {
    return transformed;
  }
  const direction = settings.sortMode === "name-asc" ? 1 : -1;
  return transformed.sort((left, right) => (
    nameCollator.compare(left.name, right.name) * direction
  ));
}

/** Leaves out nodes whose dialer-proxy names nothing in the output or leads back to itself; Mihomo refuses a profile with one. */
export function withReachableDialers(nodes: SubscriptionNode[], groups: readonly string[]): SubscriptionNode[] {
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const reachable = new Map(groups.map((name) => [name, true]));
  for (const start of nodes) {
    const path: string[] = [];
    let name = start.name;
    while (!reachable.has(name)) {
      path.push(name);
      const node = byName.get(name);
      const dialer = node?.["dialer-proxy"];
      // Stays false while the walk goes on, so a chain that comes back here ends as unreachable.
      reachable.set(name, node !== undefined && !dialer);
      if (dialer) name = String(dialer);
    }
    for (const passed of path) reachable.set(passed, reachable.get(name) === true);
  }
  return nodes.filter((node) => reachable.get(node.name));
}
