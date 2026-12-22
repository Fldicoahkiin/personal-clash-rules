import { ApiError } from "./api-error";
import { timingSafeEqual } from "node:crypto";
import { isSyncOverdue, maximumSyncRequestBytes, readSubscriptionSnapshot, type ManagedSubscriptionSnapshot } from "./subscription-snapshot";
import { withSubscriptionRecovery } from "./subscription-recovery";
import { parseDnsSettings, type DnsSettings } from "../config/dns-settings";
import { displayMihomoGroup, mihomoProxyGroups } from "../config/mihomo-policy";
import { ruleTemplates } from "../config/rule-templates";
import { applyRuleTemplate, expandProfileRules } from "./rule-template";
import { readSubconverterRequest } from "./subconverter-request";
import { createRulePreview } from "./rule-preview";
import {
  applyNodeTransforms,
  defaultNodeSettings,
  parseNodeSettings,
  withReachableDialers,
  type NodeSettings,
  type SubscriptionNode,
} from "./node-transforms";
import type { MihomoDnsMode, MihomoRulePreset } from "./mihomo-profile";
import { hashText, randomSubscriptionId } from "./secrets";
import { normalizeSourceBundle, normalizeSources, type SourceResourceLimits } from "./sub-store/normalize";
import { countTargetCompatibleNodes, produceTarget, readVpsUsage, usesVps } from "./sub-store/produce";
import { parseRemoteSubscriptionUrl, readRemoteSource, type RemoteSubscriptionSource } from "./sub-store/remote";
import { combineSubscriptionUsage, formatSubscriptionUserinfo, type RemoteSubscriptionMetadata, type SubscriptionUsage } from "./sub-store/usage";
import { managedProfileUrlPlaceholder } from "./surge-profile";
import { targetForUserAgent } from "./subscription-target";
import {
  isOutputTarget,
  isMihomoConfigTarget,
  outputTargets,
  type OutputTarget,
  type SubscriptionEnv,
} from "./types";

const encoder = new TextEncoder();
const maximumRequestBytes = 16 * 1024;
const maximumSourceBytes = 8 * 1024;
const maximumSources = 20;
const maximumRemoteSources = 10;
const maximumOutputBytes = 1_800_000;
const subscriptionKeyPrefix = "subscription:";
const defaultProfileName = "Flacierの分流规则";
const defaultSourceUserAgent = "clash.meta";
const defaultUpdateIntervalHours = 6;
const nodeScheme = /^(?:anytls|socks5(?:\+tls)?|https?|ssr?|vmess|vless|trojan|hysteria2?|hy2|tuic|wireguard):\/\//iu;

// One IPv6 customer holds at least a /64, so its addresses share a bucket.
function clientNetwork(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address;
  const [head, tail] = address.split("::").map(part => part.split(":").filter(Boolean));
  const groups = tail ? [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(":");
}

async function enforceSubscriptionRateLimit(
  request: Request,
  url: URL,
  env: SubscriptionEnv,
): Promise<void> {
  const download = url.pathname.startsWith("/s/");
  if (
    !download && url.pathname !== "/sub" && (request.method !== "POST"
    || !["/api/subscriptions", "/api/subscriptions/resolve", "/api/subscriptions/sync", "/api/rules/preview"].includes(url.pathname))
  ) {
    return;
  }
  const client = clientNetwork(request.headers.get("CF-Connecting-IP") || "unknown");
  // Every download counts against one bucket: a bucket per link would let a caller guess links without limit. The
  // shared binding allows 30 requests a minute. Clients refresh every hour or slower, so 30 covers many people behind
  // one proxy exit, and a client that is turned away keeps the profile it has and retries.
  const { success } = await env.SUBSCRIPTION_RATE_LIMITER.limit({
    key: `${download ? "s" : url.pathname.slice(1)}:${client}`,
  });
  if (!success) {
    throw new ApiError(429, "rate_limited", "Too many subscription requests");
  }
}

type SubscriptionSource = {
  name: string;
  type: "subscription" | "node";
  value: string;
};

// Stored records keep both fields. Client-direct provider shells ("mihomo-provider") are no longer generated.
type SourceMode = "convert";
type FallbackMode = "error";

type SubscriptionConfig = {
  version: 1;
  dnsSettings: DnsSettings;
  dnsMode: MihomoDnsMode;
  name: string;
  fallbackMode: FallbackMode;
  nodeSettings: NodeSettings;
  rulePreset: MihomoRulePreset;
  ruleTemplateUrl: string;
  sourceUserAgent: string;
  sourceMode: SourceMode;
  sources: SubscriptionSource[];
  updateIntervalHours: number;
};

type NodeStats = {
  deduplicated?: number;
  output: number;
  read: number;
  skipped: number;
};

type SubscriptionUsageSource = {
  name: string;
  status: "available" | "missing";
  usage?: SubscriptionUsage;
};

type GeneratedUsage = {
  combined: SubscriptionUsage | null;
  sources: SubscriptionUsageSource[];
};

function generatedUsage(
  remoteSources: SubscriptionSource[],
  metadata: RemoteSubscriptionMetadata[],
): GeneratedUsage {
  return {
    combined: combineSubscriptionUsage(metadata.map((source) => source.usage)) ?? null,
    sources: remoteSources.map((source, index) => {
      const sourceMetadata = metadata[index] ?? { usageStatus: "unavailable" as const };
      const status = sourceMetadata.usageStatus === "available" ? "available" : "missing";
      return {
        name: /^订阅\s*\d+$/u.test(source.name) ? sourceMetadata.profileName || source.name : source.name,
        status,
        ...(sourceMetadata.usage ? { usage: sourceMetadata.usage } : {}),
      };
    }),
  };
}

function displayProfileName(config: SubscriptionConfig, inheritedName?: string): string {
  return config.name || inheritedName || defaultProfileName;
}

function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  return Response.json(data, { ...init, headers });
}

function readName(value: unknown): string {
  if (value === undefined) {
    return "";
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_field", "name must be a string");
  }
  const name = value.trim();
  if (name.length > 64) {
    throw new ApiError(400, "invalid_field", "name is invalid");
  }
  return name;
}

function readRulePreset(value: unknown): MihomoRulePreset {
  if (value === undefined || value === "flacier") {
    return "flacier";
  }
  if (value === "global" || value === "direct") {
    return value;
  }
  const template = ruleTemplates.find(template => template.id === value);
  if (template) return template.id;
  throw new ApiError(400, "invalid_rule_preset", "Rule preset is invalid");
}

function readDnsMode(value: unknown): MihomoDnsMode {
  if (value === undefined || value === "doh") {
    return "doh";
  }
  if (value === "system" || value === "upstream") {
    return value;
  }
  throw new ApiError(400, "invalid_dns_mode", "DNS mode is invalid");
}

function readDnsSettings(value: unknown): DnsSettings {
  try { return parseDnsSettings(value); }
  catch { throw new ApiError(400, "invalid_dns_settings", "DNS settings are invalid"); }
}

function readSourceUserAgent(value: unknown): string {
  if (value === undefined) {
    return defaultSourceUserAgent;
  }
  if (typeof value !== "string") {
    throw new ApiError(400, "invalid_source_user_agent", "Source User-Agent must be a string");
  }
  const sourceUserAgent = value.trim();
  if (!sourceUserAgent || sourceUserAgent.length > 128 || /[\u0000-\u001F\u007F]/u.test(sourceUserAgent)) {
    throw new ApiError(400, "invalid_source_user_agent", "Source User-Agent is invalid");
  }
  return sourceUserAgent;
}

function readUpdateIntervalHours(value: unknown): number {
  if (value === undefined) {
    return defaultUpdateIntervalHours;
  }
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 168) {
    throw new ApiError(400, "invalid_update_interval", "Update interval is invalid");
  }
  return Number(value);
}

function readSourceMode(value: unknown): SourceMode {
  if (value === undefined || value === "convert") {
    return "convert";
  }
  if (value === "mihomo-provider") {
    throw new ApiError(400, "client_direct_removed", "Client-direct provider links are no longer supported; regenerate the subscription");
  }
  throw new ApiError(400, "invalid_subscription", "Subscription configuration is invalid");
}

// Older records may still say "mihomo-provider"; a failed refresh now always reports the error.
function readFallbackMode(value: unknown): FallbackMode {
  if (value === undefined || value === "error" || value === "mihomo-provider") {
    return "error";
  }
  throw new ApiError(400, "invalid_subscription", "Subscription configuration is invalid");
}

function readSettings(value: unknown): NodeSettings {
  if (value === undefined) {
    return defaultNodeSettings;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "invalid_node_settings", "Node settings must be an object");
  }
  return parseNodeSettings({
    ...defaultNodeSettings,
    ...(value as Record<string, unknown>),
  });
}

function readSources(value: unknown): SubscriptionSource[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new ApiError(400, "no_sources", "Add at least one subscription or node");
  }
  if (value.length > maximumSources) {
    throw new ApiError(413, "too_many_sources", `A link supports at most ${maximumSources} sources`);
  }

  const sources = value.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new ApiError(400, "invalid_source", "Source must be an object");
    }
    const { name, type, value: sourceValue } = candidate as Record<string, unknown>;
    if (type !== "subscription" && type !== "node") {
      throw new ApiError(400, "invalid_source_type", "Source type is invalid");
    }
    if (typeof sourceValue !== "string") {
      throw new ApiError(400, "invalid_source", "Source value must be a string");
    }
    const normalizedValue = sourceValue.trim();
    if (!normalizedValue || encoder.encode(normalizedValue).byteLength > maximumSourceBytes) {
      throw new ApiError(400, "invalid_source", "Source value is invalid");
    }
    if (type === "subscription") {
      parseRemoteSubscriptionUrl(normalizedValue);
    } else if (!nodeScheme.test(normalizedValue) && !/^proxies\s*:/u.test(normalizedValue)) {
      throw new ApiError(400, "invalid_node_uri", "Node source must use a supported URI or a proxies YAML document");
    }
    const sourceName = typeof name === "string" && name.trim()
      ? name.trim().slice(0, 64)
      : type === "subscription" ? `订阅 ${index + 1}` : `节点 ${index + 1}`;
    const source: SubscriptionSource = { name: sourceName, type, value: normalizedValue };
    return source;
  });

  if (sources.filter((source) => source.type === "subscription").length > maximumRemoteSources) {
    throw new ApiError(413, "too_many_sources", "A link supports at most 10 remote subscriptions");
  }
  return sources.filter((source, index) => sources.findIndex(candidate => (
    candidate.type === source.type && candidate.value === source.value
  )) === index);
}

function readConfig(value: unknown): SubscriptionConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, "invalid_subscription", "Subscription configuration is invalid");
  }
  const input = value as Record<string, unknown>;
  if (input.version !== undefined && input.version !== 1) {
    throw new ApiError(400, "invalid_subscription", "Subscription configuration is invalid");
  }
  return {
    version: 1,
    dnsSettings: readDnsSettings(input.dnsSettings),
    dnsMode: readDnsMode(input.dnsMode),
    fallbackMode: readFallbackMode(input.fallbackMode),
    name: readName(input.name),
    nodeSettings: readSettings(input.nodeSettings),
    rulePreset: readRulePreset(input.rulePreset),
    ruleTemplateUrl: input.rulePreset === "custom" && typeof input.ruleTemplateUrl === "string"
      ? parseRemoteSubscriptionUrl(input.ruleTemplateUrl).href : "",
    sourceUserAgent: readSourceUserAgent(input.sourceUserAgent),
    sourceMode: readSourceMode(input.sourceMode),
    sources: readSources(input.sources),
    updateIntervalHours: readUpdateIntervalHours(input.updateIntervalHours),
  };
}

export async function readRequestObject(request: Request, byteLimit = maximumRequestBytes): Promise<Record<string, unknown>> {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (declaredLength > byteLimit) {
    await request.body?.cancel();
    throw new ApiError(413, "request_too_large", `Request exceeds ${byteLimit} bytes`);
  }

  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let body = "";
  let receivedBytes = 0;
  if (reader) {
    let timer: ReturnType<typeof setTimeout>;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ApiError(408, "request_timeout", "Request body timed out")), 10000);
    });
    try {
      while (true) {
        const { done, value: chunk } = await Promise.race([reader.read(), deadline]);
        if (done) break;
        receivedBytes += chunk.byteLength;
        if (receivedBytes > byteLimit) {
          await reader.cancel();
          throw new ApiError(413, "request_too_large", `Request exceeds ${byteLimit} bytes`);
        }
        body += decoder.decode(chunk, { stream: true });
      }
      body += decoder.decode();
    } catch (error) {
      await reader.cancel();
      throw error;
    } finally {
      clearTimeout(timer!);
      reader.releaseLock();
    }
  }
  try {
    const value: unknown = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("not an object");
    }
    return value as Record<string, unknown>;
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be a JSON object");
  }
}

function contentTypeFor(target: OutputTarget): string {
  if (target === "json" || target === "sing-box" || target === "sing-box-config") {
    return "application/json; charset=utf-8";
  }
  if (
    isMihomoConfigTarget(target)
    || target === "stash-config"
    || target === "egern-config"
  ) {
    return "text/yaml; charset=utf-8";
  }
  return "text/plain; charset=utf-8";
}

function urlsForToken(origin: string, token: string): Record<OutputTarget, string> {
  return Object.fromEntries(
    outputTargets.map((target) => [target, `${origin}/s/${token}/${target}`]),
  ) as Record<OutputTarget, string>;
}

function universalUrlForToken(origin: string, token: string): string {
  return `${origin}/s/${token}`;
}

async function generateTarget(
  env: SubscriptionEnv,
  config: SubscriptionConfig,
  target: OutputTarget,
  resourceLimits?: SourceResourceLimits,
  resolvedSources?: RemoteSubscriptionSource[],
): Promise<{
  content: string;
  inheritedName?: string;
  nodeStats: NodeStats;
  usage: GeneratedUsage;
}> {
  const remoteSources = config.sources.filter((source) => source.type === "subscription");
  const normalized = await normalizeSourceBundle(env, {
    resolvedSources,
    resourceLimits,
    profileName: config.name,
    sourceUserAgent: config.sourceUserAgent,
    subscriptionUrls: config.sources
      .filter((source) => source.type === "subscription")
      .map((source) => source.value),
    nodes: config.sources
      .filter((source) => source.type === "node")
      .map((source) => source.value),
  });
  const template = ruleTemplates.find(template => template.id === config.rulePreset);
  const templateUrl = template?.url || (config.rulePreset === "custom" ? config.ruleTemplateUrl : "");
  const ruleTemplate = templateUrl && isMihomoConfigTarget(target) ? (await readRemoteSource(templateUrl, "Flacier-Rules/1.0")).content : undefined;
  const transformed = applyNodeTransforms(normalized.nodes, config.nodeSettings);
  const nodes = withReachableDialers(transformed, policyNames(config.rulePreset, ruleTemplate));
  // 自建节点 = 用户手动贴进来的那些（node 来源），按 server 认，不看名字里有没有供应商。
  // 固定 IP 出口和 VPS 用量都以这个集合为准；没有 node 来源的订阅不会出现固定 IP 组。
  const selfHosted = await selfHostedNodeNames(env, config, nodes);
  const outputNodeCount = countTargetCompatibleNodes(nodes, target);
  const nodeStats: NodeStats = {
    read: normalized.inputNodeCount + normalized.rejectedNodeCount,
    output: outputNodeCount,
    skipped: normalized.rejectedNodeCount + transformed.length - outputNodeCount,
    ...(normalized.inputNodeCount > normalized.nodes.length ? { deduplicated: normalized.inputNodeCount - normalized.nodes.length } : {}),
  };
  if (nodes.length === 0) {
    throw new ApiError(422, "no_nodes_after_processing", "No nodes match the current settings");
  }
  let output = await produceTarget(
    env,
    nodes,
    target,
    config.rulePreset,
    config.updateIntervalHours,
    config.dnsMode,
    normalized.upstreamConfig,
    config.dnsSettings,
    true,
    selfHosted,
  );
  if (config.rulePreset === "custom" && !templateUrl) throw new ApiError(400, "invalid_rule_template", "Remote template URL is required");
  if (templateUrl) {
    if (ruleTemplate === undefined) throw new ApiError(422, "unsupported_rule_template", "Remote rule templates require a Mihomo complete configuration");
    output = applyRuleTemplate(output, ruleTemplate);
  }
  if (encoder.encode(output).byteLength > maximumOutputBytes) {
    throw new ApiError(413, "output_too_large", `${target} output exceeds the 1.8 MB limit`);
  }
  return {
    content: output,
    nodeStats,
    usage: await withVpsUsage(generatedUsage(remoteSources, normalized.remoteMetadata), env, nodes, selfHosted),
    ...(normalized.profileName ? { inheritedName: normalized.profileName } : {}),
  };
}

// Policies a node may dial through: Mihomo's own and the groups the finished profile has.
function policyNames(rulePreset: MihomoRulePreset, ruleTemplate?: string): string[] {
  const groups = rulePreset === "flacier" ? mihomoProxyGroups.map(group => displayMihomoGroup(group).name)
    : [...(ruleTemplate ?? "").matchAll(/^[ \t]*custom_proxy_group[ \t]*=([^`\n]+)`/gmu)].map(match => match[1].trim());
  return ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL", ...groups];
}

// 只拿 node 来源解析一遍（不联网），得到自建机器的 server 集合，再回到改过名的节点里挑出它们。
async function selfHostedNodeNames(env: SubscriptionEnv, config: SubscriptionConfig, nodes: SubscriptionNode[]): Promise<string[]> {
  const inline = config.sources.filter((source) => source.type === "node").map((source) => source.value);
  if (inline.length === 0) return [];
  const servers = new Set((await normalizeSources(env, { profileName: "", subscriptionUrls: [], nodes: inline }))
    .map((node) => node.server).filter((server): server is string => typeof server === "string" && server.length > 0));
  if (servers.size === 0) return [];
  return nodes.filter((node) => servers.has(node.server as string)).map((node) => node.name);
}

// 卡片上的用量 = 机场订阅 + 自建节点（如果它在推用量）的月度合计。
// 用量记录全服务只有一条，所以只在订阅里确实有那台机器的节点时才并入：别人的订阅、纯机场订阅都不受影响。
// VPS 没推数据时保持机场原值，不让卡片整个失去用量条。
async function withVpsUsage(usage: GeneratedUsage, env: SubscriptionEnv, nodes: SubscriptionNode[], selfHostedNames: string[]): Promise<GeneratedUsage> {
  const vps = await readVpsUsage(env);
  // 口径与固定 IP 出口一致：只认这个订阅里属于自建名单、且正是那台机器的节点。
  const owned = new Set(selfHostedNames);
  if (!usesVps(nodes.filter((node) => owned.has(node.name)), vps)) return usage;
  // 自建节点只有「本月发送总量」一个计数，没有上下行拆分：全部记到 download，upload 记 0。
  // 它按月重置、没有到期日，所以不带 expire，不会拉低机场的到期时间。
  const selfHostedUsage: SubscriptionUsage = { upload: "0", download: String(vps.txBytes), total: String(vps.quotaBytes) };
  // 标签用那台机器自己的地址，不写死供应商：每个人的 VPS 都不一样。
  const selfHosted: SubscriptionUsageSource = { name: `VPS ${vps.server}`, status: "available", usage: selfHostedUsage };
  const reported = usage.sources.flatMap((source) => (source.usage ? [source.usage] : []));
  const parts: SubscriptionUsage[] = [...reported, selfHostedUsage];
  return {
    combined: {
      upload: parts.reduce((sum, part) => sum + BigInt(part.upload), 0n).toString(),
      download: parts.reduce((sum, part) => sum + BigInt(part.download), 0n).toString(),
      total: parts.reduce((sum, part) => sum + BigInt(part.total), 0n).toString(),
      ...(usage.combined?.expire !== undefined ? { expire: usage.combined.expire } : {}),
    },
    sources: [...usage.sources, selfHosted],
  };
}

export async function buildSubscription(env: SubscriptionEnv, body: Record<string, unknown>, resourceLimits?: SourceResourceLimits, resolvedSources?: RemoteSubscriptionSource[]) {
  if (typeof body.target !== "string" || !isOutputTarget(body.target)) {
    throw new ApiError(400, "unsupported_target", "Output target is not supported");
  }
  const config = readConfig(body);
  const generated = await generateTarget(env, config, body.target, resourceLimits, resolvedSources);
  return { config, generated, target: body.target, profileName: displayProfileName(config, generated.inheritedName) };
}

async function createSubscription(
  request: Request,
  url: URL,
  env: SubscriptionEnv,
): Promise<Response> {
  if (request.method !== "POST") {
    throw new ApiError(405, "method_not_allowed", "Method not allowed");
  }
  const body = await readRequestObject(request);
  const { config, generated, target } = await buildSubscription(env, body);
  const token = randomSubscriptionId();
  await writeStoredSubscription(env, token, JSON.stringify(config));
  await withSubscriptionRecovery(env.SUBSCRIPTIONS, `${token}/${target}`, async () => subscriptionResponse(config, generated, target, new URL(urlsForToken(url.origin, token)[target])));

  return json({
    nodeStats: generated.nodeStats,
    profileName: displayProfileName(config, generated.inheritedName),
    sourceMode: "convert",
    target: body.target,
    usage: generated.usage,
    url: urlsForToken(url.origin, token)[target],
    universalUrl: universalUrlForToken(url.origin, token),
    ...(body.target === "shadowrocket-config" ? { nodeUrl: urlsForToken(url.origin, token).shadowrocket } : {}),
  }, { status: 201 });
}

async function readSubscriptionConfig(
  token: string,
  env: SubscriptionEnv,
): Promise<{ config: SubscriptionConfig; localSync?: ManagedSubscriptionSnapshot }> {
  if (!/^[A-Za-z0-9_-]{16}$/u.test(token)) {
    throw new ApiError(404, "subscription_not_found", "Subscription not found");
  }
  const stored = await readStoredSubscription(env, token);
  if (!stored) {
    throw new ApiError(404, "subscription_not_found", "Subscription not found");
  }
  try {
    const value: unknown = JSON.parse(stored);
    const config = readConfig(value);
    const localSync = (value as Record<string, unknown>).localSync;
    if (localSync) {
      const snapshot = readSubscriptionSnapshot(localSync, config.sources.filter(source => source.type === "subscription").length);
      const managementHash = (localSync as Record<string, unknown>).managementHash;
      if (typeof managementHash !== "string" || !/^[\w-]{43}$/u.test(managementHash)) throw new Error("Invalid sync record");
      return { config, localSync: { ...snapshot, managementHash } };
    }
    return { config };
  } catch (error) {
    throw storedSubscriptionInvalid(error instanceof ApiError ? error.code : error instanceof SyntaxError ? "invalid_json" : "invalid_sync_record");
  }
}

async function readStoredSubscription(env: SubscriptionEnv, token: string): Promise<string | null> {
  // KV 偶发读取失败不该直接变成 503：重试一次，仍旧失败才报。
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      return await env.SUBSCRIPTIONS.get(`${subscriptionKeyPrefix}${token}`);
    } catch (error) {
      if (attempt === 2) {
        console.error(JSON.stringify({ event: "subscription_storage_read_failed", error: error instanceof Error ? error.name : "unknown" }));
        throw new ApiError(503, "subscription_storage_unavailable", "Subscription storage is temporarily unavailable");
      }
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  }
  return null;
}

async function writeStoredSubscription(env: SubscriptionEnv, token: string, record: string): Promise<void> {
  try {
    await env.SUBSCRIPTIONS.put(`${subscriptionKeyPrefix}${token}`, record);
  } catch (error) {
    console.error(JSON.stringify({ event: "subscription_storage_write_failed", error: error instanceof Error ? error.name : "unknown" }));
    throw new ApiError(503, "subscription_storage_unavailable", "Subscription storage is temporarily unavailable");
  }
}

// A stored record that no longer passes current validation is a deployment problem, not a missing link.
function storedSubscriptionInvalid(reason: string): ApiError {
  console.error(JSON.stringify({ event: "stored_subscription_invalid", reason }));
  return new ApiError(500, "stored_subscription_invalid", "The stored subscription no longer passes validation");
}

// Synchronization authenticates against the raw record so an owner can overwrite a record that fails current validation.
function storedSyncIdentity(raw: string): { managementHash: string; readAt: string } | undefined {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return undefined; }
  const localSync = value && typeof value === "object" ? (value as Record<string, unknown>).localSync : undefined;
  if (!localSync || typeof localSync !== "object") return undefined;
  const { managementHash, readAt } = localSync as Record<string, unknown>;
  return typeof managementHash === "string" && typeof readAt === "string" ? { managementHash, readAt } : undefined;
}

export async function readSynchronizedSubscription(env: SubscriptionEnv, id: string) {
  const { config, localSync } = await readSubscriptionConfig(id, env);
  if (!localSync) throw new ApiError(400, "sync_base_required", "This base must be a locally synchronized subscription");
  return { config, localSync };
}

export async function buildSynchronizedSubscription(env: SubscriptionEnv, id: string, target: OutputTarget, resourceLimits?: SourceResourceLimits) {
  const { config, localSync } = await readSynchronizedSubscription(env, id);
  const generated = await generateTarget(env, config, target, resourceLimits, localSync.sources);
  return { config, generated, target, profileName: displayProfileName(config, generated.inheritedName), syncedAt: localSync.readAt };
}

async function resolveSubscription(
  request: Request,
  env: SubscriptionEnv,
): Promise<Response> {
  if (request.method !== "POST") {
    throw new ApiError(405, "method_not_allowed", "Method not allowed");
  }
  const body = await readRequestObject(request);
  if (typeof body.url !== "string") {
    throw new ApiError(400, "invalid_subscription_url", "Subscription URL is invalid");
  }
  let link: URL;
  try {
    link = new URL(body.url.trim());
  } catch {
    throw new ApiError(400, "invalid_subscription_url", "Subscription URL is invalid");
  }
  const parts = link.pathname.split("/").filter(Boolean);
  if (parts[0] !== "s" || !parts[1] || parts.length > 3) {
    throw new ApiError(400, "invalid_subscription_url", "Subscription URL is invalid");
  }
  const { config, localSync } = await readSubscriptionConfig(parts[1], env);
  const targetValue = parts[2] || link.searchParams.get("target") || "clash-party-config";
  const target = isOutputTarget(targetValue) ? targetValue : "clash-party-config";
  return json({ config, target, ...(localSync ? { syncedAt: localSync.readAt } : {}) });
}

async function renderSubscription(
  request: Request,
  url: URL,
  env: SubscriptionEnv,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    throw new ApiError(405, "method_not_allowed", "Method not allowed");
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 2 && parts.length !== 3) {
    throw new ApiError(404, "subscription_not_found", "Subscription not found");
  }

  const universal = parts.length === 2;
  const requested = universal ? url.searchParams.get("target") : parts[2];
  // 手机客户端按 URL 最后一段命名配置；给家宽时代的文件名保留别名，导入后就是 Flacier-Mobile.*。
  const alias = requested === "Flacier-Mobile.conf" ? "shadowrocket-config"
    : requested === "Flacier-Mobile-Nodes.txt" ? "shadowrocket" : undefined;
  const targetParameter = alias ?? requested;
  let target: OutputTarget;
  if (targetParameter) {
    if (!isOutputTarget(targetParameter)) {
      throw new ApiError(400, "unsupported_target", "Output target is not supported");
    }
    target = targetParameter;
  } else {
    target = targetForUserAgent(request.headers.get("user-agent") ?? "");
  }
  // The record is read inside, so a saved output also covers a record that storage cannot return.
  const rendered = await withSubscriptionRecovery(env.SUBSCRIPTIONS, `${parts[1]}/${target}`, async () => {
    const { config, localSync } = await readSubscriptionConfig(parts[1], env);
    const response = await subscriptionResponse(config, await generateTarget(env, config, target, undefined, localSync?.sources), target, url);
    if (localSync) {
      response.headers.set("X-Subscription-Source-Mode", "local-sync");
      response.headers.set("X-Subscription-Synced-At", localSync.readAt);
    }
    return response;
  });
  if (universal && !targetParameter) rendered.headers.set("Vary", "User-Agent");
  const syncedAt = rendered.headers.get("X-Subscription-Synced-At");
  if (syncedAt) {
    rendered.headers.set("X-Subscription-Last-Success", syncedAt);
    if (isSyncOverdue(syncedAt, Number(rendered.headers.get("Profile-Update-Interval")))) {
      rendered.headers.set("X-Subscription-Refresh-Status", "sync-overdue");
      rendered.headers.set("Warning", '110 - "Local synchronization is overdue; nodes and quota are from the last successful sync"');
    }
  }
  if (request.headers.get("if-none-match") === rendered.headers.get("etag") && !["last-good", "sync-overdue"].includes(rendered.headers.get("x-subscription-refresh-status") ?? "")) {
    return new Response(null, { status: 304, headers: rendered.headers });
  }
  return request.method === "HEAD" ? new Response(null, { headers: rendered.headers }) : rendered;
}

async function syncSubscription(request: Request, url: URL, env: SubscriptionEnv): Promise<Response> {
  if (request.method !== "POST") throw new ApiError(405, "method_not_allowed", "Use POST for synchronization");
  const body = await readRequestObject(request, maximumSyncRequestBytes);
  if (typeof body.id !== "string" || !/^[\w-]{16}$/u.test(body.id)
    || typeof body.managementToken !== "string" || !/^[\w-]{32}$/u.test(body.managementToken)) {
    throw new ApiError(400, "invalid_sync_identity", "A random sync identity and management token are required");
  }
  const existing = await readStoredSubscription(env, body.id);
  const managementHash = await hashText(body.managementToken);
  let previous: { managementHash: string; readAt: string } | undefined;
  if (existing) {
    previous = storedSyncIdentity(existing);
    if (!previous || !timingSafeEqual(encoder.encode(managementHash), encoder.encode(previous.managementHash))) {
      throw new ApiError(403, "sync_forbidden", "The synchronization credential is invalid");
    }
  }
  const config = readConfig(body.config);
  const snapshot = readSubscriptionSnapshot(body.snapshot, config.sources.filter(source => source.type === "subscription").length);
  if (previous && Date.parse(snapshot.readAt) < Date.parse(previous.readAt)) throw new ApiError(409, "sync_outdated", "A newer snapshot is already published");
  if (typeof body.target !== "string" || !isOutputTarget(body.target)) throw new ApiError(400, "unsupported_target", "Output target is not supported");
  const generated = await generateTarget(env, config, body.target, undefined, snapshot.sources);
  // One record changes atomically only after every source and the requested output validate.
  const record = JSON.stringify({ ...config, localSync: { ...snapshot, managementHash } });
  if (encoder.encode(record).length > maximumSyncRequestBytes) throw new ApiError(413, "source_snapshot_too_large", "Source snapshots exceed the sync limit");
  if (previous?.readAt === snapshot.readAt && existing !== record) throw new ApiError(409, "sync_outdated", "This snapshot revision already contains different data");
  if (previous && previous.readAt !== snapshot.readAt && Date.now() - Date.parse(previous.readAt) < 60_000) {
    throw new ApiError(429, "sync_too_soon", "Wait a minute before synchronizing again");
  }
  if (!previous || previous.readAt !== snapshot.readAt) await writeStoredSubscription(env, body.id, record);
  return json({ nodeStats: generated.nodeStats, profileName: displayProfileName(config, generated.inheritedName),
    sourceMode: "local-sync", target: body.target, usage: generated.usage, syncedAt: snapshot.readAt,
    url: urlsForToken(url.origin, body.id)[body.target], universalUrl: universalUrlForToken(url.origin, body.id),
    ...(body.target === "shadowrocket-config" ? { nodeUrl: urlsForToken(url.origin, body.id).shadowrocket } : {}),
  }, { status: existing ? 200 : 201 });
}

async function subscriptionResponse(config: SubscriptionConfig, generated: Awaited<ReturnType<typeof generateTarget>>, target: OutputTarget, url: URL): Promise<Response> {
  const subscriptionUserinfo = generated.usage.combined
    ? formatSubscriptionUserinfo(generated.usage.combined)
    : undefined;
  const content = target === "surge-config" || target === "surfboard-config"
    ? generated.content.replace(managedProfileUrlPlaceholder, url.toString())
    : generated.content;
  const etag = `"${await hashText(`${content}\n${subscriptionUserinfo ?? ""}`)}"`;
  const profileName = displayProfileName(config, generated.inheritedName);
  const extension = target === "shadowrocket-config" ? "conf" : target === "shadowrocket" ? "txt" : "yaml";
  // 手机客户端普遍不认 RFC 5987 的 filename*，会显示成一串百分号编码；补一个纯 ASCII 的 filename。
  const pathName = url.pathname.endsWith("/Flacier-Mobile.conf") ? "Flacier-Mobile.conf"
    : url.pathname.endsWith("/Flacier-Mobile-Nodes.txt") ? "Flacier-Mobile-Nodes.txt" : undefined;
  const plainName = pathName ?? (target === "shadowrocket-config" ? "Flacier-Mobile.conf"
    : target === "shadowrocket" ? "Flacier-Mobile-Nodes.txt" : undefined);
  const headers = new Headers({
    // 桌面端按 filename* 取订阅名（机场就是这么做的）；手机端需要可读文件名，走 filename=。
    "Content-Disposition": plainName
      ? `attachment; filename="${plainName}"; filename*=UTF-8''${encodeURIComponent(`${profileName}.${extension}`)}`
      : `attachment; filename*=UTF-8''${encodeURIComponent(profileName)}`,
    "Content-Type": contentTypeFor(target),
    ETag: etag,
    "Profile-Update-Interval": String(config.updateIntervalHours),
    "X-Subscription-Profile": encodeURIComponent(profileName),
    "X-Subscription-Source-Mode": "convert",
    "X-Subscription-Target": target,
  });
  if (subscriptionUserinfo) {
    headers.set("Subscription-Userinfo", subscriptionUserinfo);
  }
  return new Response(content, { headers });
}

export async function routeSubscriptionRequest(
  request: Request,
  url: URL,
  env: SubscriptionEnv,
): Promise<Response | null> {
  try {
    await enforceSubscriptionRateLimit(request, url, env);
    if (url.pathname === "/sub") {
      if (!["GET", "HEAD"].includes(request.method)) throw new ApiError(405, "method_not_allowed", "Use GET or HEAD for /sub");
      const input = readSubconverterRequest(url);
      const response = await withSubscriptionRecovery(env.SUBSCRIPTIONS, `sub:${url.search}`, async () => {
        const { config, generated, target } = await buildSubscription(env, input.body);
        if (!input.filterUnsupported && generated.nodeStats.skipped) throw new ApiError(422, "target_unsupported", "Target cannot preserve all nodes; select fdn=true to skip unsupported nodes");
        if (input.expand) generated.content = await expandProfileRules(generated.content, env.ASSETS);
        return subscriptionResponse(config, generated, target, url);
      });
      response.headers.set("Content-Type", "text/yaml; charset=utf-8");
      return request.method === "HEAD" ? new Response(null, { headers: response.headers }) : response;
    }
    if (url.pathname === "/api/rules/preview") {
      if (request.method !== "POST") throw new ApiError(405, "method_not_allowed", "Method not allowed");
      const body = await readRequestObject(request);
      const preset = readRulePreset(body.rulePreset);
      if (preset === "global" || preset === "direct") throw new ApiError(400, "invalid_rule_preset", "Select a supported rule template");
      const customUrl = preset === "custom" && typeof body.ruleTemplateUrl === "string" ? parseRemoteSubscriptionUrl(body.ruleTemplateUrl).href : "";
      if (preset === "custom" && !customUrl) throw new ApiError(400, "invalid_rule_template", "Remote template URL is required");
      return json(await createRulePreview(preset, customUrl, env.ASSETS, body.domainShards === true));
    }
    if (url.pathname === "/api/subscriptions") {
      return await createSubscription(request, url, env);
    }
    if (url.pathname === "/api/subscriptions/sync") return await syncSubscription(request, url, env);
    if (url.pathname === "/api/subscriptions/resolve") {
      return await resolveSubscription(request, env);
    }
    if (url.pathname.startsWith("/api/")) {
      throw new ApiError(404, "api_not_found", "API endpoint not found");
    }
    if (url.pathname.startsWith("/s/")) {
      return await renderSubscription(request, url, env);
    }
    return null;
  } catch (error) {
    if (error instanceof ApiError) {
      const headers: Record<string, string> = { "Cache-Control": "no-store" };
      if (error.code === "rate_limited") {
        headers["Retry-After"] = "60";
      }
      return json(
        { error: error.code, message: error.message, ...(error.upstream ? { upstream: error.upstream } : {}) },
        { status: error.status, headers },
      );
    }
    // Messages of unexpected errors may quote a source, so only the kind is logged.
    console.error(JSON.stringify({ event: "subscription_request_failed", error: error instanceof Error ? error.name : "unknown" }));
    return json({ error: "conversion_failed", message: "The request could not be completed" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
