import { vi } from "vitest";
import { parse } from "yaml";
import { routeSubscriptionRequest } from "../../src/worker/subscriptions";
import type { SubscriptionEnv } from "../../src/worker/types";

const origin = "https://rules.example";
const airport = "https://airport.example/sub";

type Node = Record<string, unknown> & { name: string };

/** A converter with its own storage. `answer` sets what the airport returns; `requests` counts per minute and client. */
export function createConverter({ requestLimit = Infinity } = {}) {
  const stored = new Map<string, string>();
  const requests = new Map<string, number>();
  const env: SubscriptionEnv = {
    SUBSCRIPTIONS: {
      get: vi.fn(async (key: string) => stored.get(key) ?? null),
      put: vi.fn(async (key: string, value: string) => { stored.set(key, value); }),
    },
    SUBSCRIPTION_RATE_LIMITER: {
      limit: async ({ key }) => {
        requests.set(key, (requests.get(key) ?? 0) + 1);
        return { success: requests.get(key)! <= requestLimit };
      },
    },
  };
  const send = async (path: string, init?: RequestInit) => {
    const url = new URL(path, origin);
    return (await routeSubscriptionRequest(new Request(url, init), url, env))!;
  };
  const answers = new Map<string, () => Response>();
  vi.stubGlobal("fetch", async (input: string) => answers.get(input)!());
  return {
    env,
    stored,
    send,
    answer(content: string | null, init?: ResponseInit, address = airport) {
      answers.set(address, () => new Response(content, init));
      for (const key of stored.keys()) if (key.startsWith("source-cache:")) stored.delete(key);
    },
    create: (target: string, body: Record<string, unknown> = {}) => send("/api/subscriptions", {
      method: "POST", body: JSON.stringify({ target, sources: [{ type: "subscription", value: airport }], ...body }),
    }),
  };
}

/** Converts what an airport returns and downloads the generated link. */
export async function convertSource(content: string, target = "mihomo-config", body?: Record<string, unknown>) {
  const converter = createConverter();
  converter.answer(content);
  const created = await converter.create(target, body);
  if (created.status !== 201) throw new Error(`Creation failed: ${await created.text()}`);
  const { url, nodeStats } = await created.json() as { url: string; nodeStats: Record<string, number> };
  const text = await (await converter.send(new URL(url).pathname)).text();
  return { nodeStats, text };
}

/** The same for outputs that list nodes as YAML or JSON. */
export async function convertNodes(content: string, body?: Record<string, unknown>) {
  const { nodeStats, text } = await convertSource(content, "mihomo-config", body);
  return { nodeStats, nodes: (parse(text) as { proxies: Node[] }).proxies };
}
