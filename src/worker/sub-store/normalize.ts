import { countryGroupNames, mihomoProxyGroups } from "../../config/mihomo-policy";
import { ApiError } from "../api-error";
import type { SubscriptionNode } from "../node-transforms";
import { metadataNamePattern } from "../policy-filters";
import type { SubscriptionEnv } from "../types";
import { parseRemoteSource, parseSource, parseSourceYaml } from "./parse";
import { loadRemoteSubscriptionSources, maximumRemoteSources, type RemoteSubscriptionSource } from "./remote";
import type { ProxyNode } from "./types";
import { combineSubscriptionUsage, type RemoteSubscriptionMetadata, type SubscriptionUsage } from "./usage";

// Adapted from realchendahuang/sub-store-cloudflare under AGPL-3.0.
function prepareNodes(sources: Array<{ nodes: ProxyNode[]; prefix: string }>): SubscriptionNode[] {
  const fingerprints = new Map<string, string>();
  const names = new Set(["DIRECT", "REJECT", ...Object.keys(countryGroupNames), ...mihomoProxyGroups.map((group) => group.name)]);
  const renamed = sources.map(() => new Map<string, string>());
  const prepared = sources.flatMap(({ nodes, prefix }, source) => nodes.flatMap((candidate) => {
    const node = Object.fromEntries(Object.entries(candidate).filter(([key]) => key !== "id" && !key.startsWith("_"))) as SubscriptionNode;
    // Airports copy a real node to show the remaining quota, so a notice only repeats another notice of the same name.
    const compared = metadataNamePattern.test(node.name) ? node : { ...node, name: undefined };
    const fingerprint = JSON.stringify(Object.fromEntries(Object.entries(compared).sort(([left], [right]) => left.localeCompare(right))));
    const baseName = `${prefix}${node.name}`.trim();
    let name = fingerprints.get(fingerprint);
    const repeated = name !== undefined;
    if (name === undefined) {
      name = baseName;
      let suffix = 2;
      while (names.has(name)) {
        name = `${baseName} · ${suffix}`;
        suffix += 1;
      }
      names.add(name);
      fingerprints.set(fingerprint, name);
    }
    if (!renamed[source].has(node.name)) renamed[source].set(node.name, name);
    return repeated ? [] : [{ source, node: { ...node, name } }];
  }));
  // A node may dial through one of its own source first, then through one of another source.
  return prepared.map(({ source, node }: { source: number; node: SubscriptionNode }) => {
    const dialer = node["dialer-proxy"];
    if (typeof dialer !== "string") return node;
    const target = renamed[source].get(dialer) ?? renamed.find((entries) => entries.has(dialer))?.get(dialer);
    return target ? { ...node, "dialer-proxy": target } : node;
  });
}

export async function normalizeSources(
  _env: SubscriptionEnv,
  input: {
    profileName: string;
    sourceUserAgent?: string;
    subscriptionUrls: string[];
    nodes: string[];
  },
): Promise<SubscriptionNode[]> {
  return (await normalizeSourceBundle(_env, input)).nodes;
}

export type SourceResourceLimits = { sourceBytes: number; nodes: number };

export async function normalizeSourceBundle(
  env: SubscriptionEnv,
  input: {
    profileName: string;
    sourceUserAgent?: string;
    subscriptionUrls: string[];
    nodes: string[];
    resourceLimits?: SourceResourceLimits;
    resolvedSources?: RemoteSubscriptionSource[];
  },
): Promise<{
  inputNodeCount: number;
  rejectedNodeCount: number;
  nodes: SubscriptionNode[];
  profileName?: string;
  remoteMetadata: RemoteSubscriptionMetadata[];
  subscriptionUsage?: SubscriptionUsage;
  upstreamConfig?: Record<string, unknown>;
}> {
  if (input.subscriptionUrls.length > maximumRemoteSources) {
    throw new ApiError(413, "too_many_sources", "A profile supports at most 10 remote sources");
  }
  const remote = input.resolvedSources ?? await loadRemoteSubscriptionSources(env, input.subscriptionUrls, input.sourceUserAgent || "clash.meta", input.resourceLimits?.sourceBytes);
  if (remote.length !== input.subscriptionUrls.length) throw new ApiError(400, "invalid_source_snapshot", "Source snapshot does not match the configuration");
  const parsed = [
    ...remote.map((source) => parseRemoteSource(source.content)),
    ...input.nodes.map(parseSource),
  ];
  const sources = parsed.map(({ nodes }, index) => {
    const sourceName = remote.length > 1 ? remote[index]?.metadata.profileName : undefined;
    return { nodes, prefix: sourceName ? `[${sourceName}] ` : "" };
  });
  const nodeCount = parsed.reduce((sum, { nodes }) => sum + nodes.length, 0);
  if (input.resourceLimits && nodeCount > input.resourceLimits.nodes) {
    throw new ApiError(413, "rola_too_many_nodes", `Rola supports at most ${input.resourceLimits.nodes} nodes`);
  }
  if (parsed.length === 0) {
    throw new ApiError(422, "no_nodes_found", "Subscription sources contained no supported nodes");
  }
  const subscriptionUsage = combineSubscriptionUsage(
    remote.map((source) => source.metadata.usage),
  );
  let upstreamConfig: Record<string, unknown> | undefined;
  if (remote.length === 1) {
    try {
      const value = parseSourceYaml(remote[0].content);
      if (value && typeof value === "object" && !Array.isArray(value) && "proxies" in value) {
        upstreamConfig = value as Record<string, unknown>;
      }
    } catch { /* URI subscriptions have no configuration to inherit. */ }
  }
  return {
    inputNodeCount: nodeCount,
    rejectedNodeCount: parsed.reduce((sum, { rejected }) => sum + rejected, 0),
    nodes: prepareNodes(sources),
    remoteMetadata: remote.map((source) => source.metadata),
    ...(upstreamConfig ? { upstreamConfig } : {}),
    ...(remote.length === 1 && remote[0].metadata.profileName
      ? { profileName: remote[0].metadata.profileName }
      : {}),
    ...(subscriptionUsage ? { subscriptionUsage } : {}),
  };
}
