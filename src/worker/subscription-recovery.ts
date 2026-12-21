import { ApiError } from "./api-error";
import { hashText } from "./secrets";
import type { SubscriptionEnv } from "./types";

const lifetime = 86400;
// A changed output is saved after a minute. An unchanged one only renews its copy, which keeps recovery close to 24 hours.
const changedIntervalMs = 60_000;
const unchangedIntervalMs = 3_600_000;
const retryable = new Set(["source_unreachable", "source_failed", "source_redirect_limit", "source_response_too_large", "no_nodes_found",
  "subscription_storage_unavailable", "stored_subscription_invalid"]);
type Snapshot = { savedAt: number; content: string; headers: [string, string][]; revision?: string };
type FreshOutput = { freshForMs: number; revision: string };

export async function subscriptionRecoveryKey(identity: string) {
  return `last-good:${await hashText(identity)}`;
}

// Store whole validated outputs, never merge failed source results into a working profile.
export async function withSubscriptionRecovery(
  storage: SubscriptionEnv["SUBSCRIPTIONS"], identity: string, build: () => Promise<Response>, freshOutput?: FreshOutput,
): Promise<Response> {
  const key = await subscriptionRecoveryKey(identity);
  let previous: Snapshot | null = null;
  let storageAvailable = true;
  try {
    const raw = await storage.get(key);
    if (raw && raw.length <= 2_000_000) {
      const value = JSON.parse(raw) as Snapshot;
      if (Number.isFinite(value.savedAt) && typeof value.content === "string" && Array.isArray(value.headers)) previous = value;
    }
  } catch { storageAvailable = false; }
  if (freshOutput && previous?.revision === freshOutput.revision && previous.savedAt <= Date.now()
    && Date.now() - previous.savedAt < Math.min(freshOutput.freshForMs, lifetime * 1000)) {
    const headers = new Headers(previous.headers);
    headers.set("X-Subscription-Refresh-Status", "cached");
    headers.set("X-Subscription-Render-Cache", "hit");
    headers.set("X-Subscription-Last-Success", new Date(previous.savedAt).toISOString());
    headers.set("Cache-Control", "no-store");
    return new Response(previous.content, { headers });
  }
  let response: Response;
  try { response = await build(); }
  catch (error) {
    if (!(error instanceof ApiError) || !retryable.has(error.code) || !previous
      || Date.now() - previous.savedAt > lifetime * 1000 || previous.savedAt > Date.now()) throw error;
    const headers = new Headers(previous.headers);
    headers.set("X-Subscription-Refresh-Status", "last-good");
    headers.set("X-Subscription-Refresh-Error", error.code);
    headers.set("X-Subscription-Last-Success", new Date(previous.savedAt).toISOString());
    headers.set("Cache-Control", "no-store");
    headers.set("Warning", '110 - "Upstream refresh failed; nodes and quota are from last successful conversion"');
    return new Response(previous.content, { headers });
  }
  if (response.status !== 200) return response;
  const headers = [...response.headers] as [string, string][];
  const age = previous ? Date.now() - previous.savedAt : Infinity;
  // A new source/deployment revision replaces stale output immediately.
  if (age >= changedIntervalMs || (freshOutput && previous?.revision !== freshOutput.revision)) {
    try {
      const content = await response.clone().text();
      const unchanged = previous?.content === content && JSON.stringify(previous.headers) === JSON.stringify(headers)
        && previous.revision === freshOutput?.revision;
      if (!unchanged || age >= unchangedIntervalMs) {
        if (new TextEncoder().encode(content).length > 1_800_000) throw new Error("Snapshot too large");
        await storage.put(key, JSON.stringify({ savedAt: Date.now(), content, headers,
          ...(freshOutput ? { revision: freshOutput.revision } : {}) } satisfies Snapshot), { expirationTtl: lifetime });
      }
    } catch { storageAvailable = false; }
  }
  response.headers.set("X-Subscription-Refresh-Status", "fresh");
  response.headers.set("X-Subscription-Last-Success", new Date().toISOString());
  if (!storageAvailable) response.headers.set("X-Subscription-Recovery-Storage", "unavailable");
  return response;
}
