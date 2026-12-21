import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { createConverter } from "./helpers/converter";

const nodes = "proxies:\n  - {name: 香港 01, type: trojan, server: node.example, port: 443, password: secret}\n";
const hour = 3_600_000;

beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T00:00:00Z") }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function published(target = "mihomo-config", options?: Parameters<typeof createConverter>[0]) {
  const converter = createConverter(options);
  converter.answer(nodes);
  const { url } = await (await converter.create(target)).json() as { url: string };
  const path = new URL(url).pathname;
  return { ...converter, path, download: (ip = "203.0.113.1") => converter.send(path, { headers: { "CF-Connecting-IP": ip } }) };
}

describe("a refresh the airport cannot serve", () => {
  it.each([
    ["only notices", "proxies:\n  - {name: 套餐已到期，请续费, type: ss, server: 127.0.0.1, port: 1, cipher: aes-128-gcm, password: x}\n", undefined],
    ["a web address", "订阅已失效，请前往新地址获取\nhttps://new-airport.example\n", undefined],
    ["a redirect to plain HTTP", null, { status: 302, headers: { Location: "http://airport.example/blocked" } }],
    ["a redirect without a host", null, { status: 302, headers: { Location: "https://" } }],
  ])("keeps the last nodes when it answers with %s", async (_, content, init) => {
    const subscription = await published();
    vi.setSystemTime(Date.now() + 6 * hour);
    subscription.answer(content, init);
    const response = await subscription.download();
    expect(response.headers.get("X-Subscription-Refresh-Status")).toBe("last-good");
    expect(parse(await response.text()).proxies).toMatchObject([{ name: "🇭🇰 香港 01" }]);
  });

  it("accepts a pasted HTTP proxy that names its port", async () => {
    const converter = createConverter();
    const created = await converter.create("json", { sources: [{ type: "node", value: "http://192.0.2.1:8080" }] });
    await expect(created.json()).resolves.toMatchObject({ nodeStats: { read: 1, output: 1 } });
  });
});

describe("storage failures", () => {
  beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); });

  it("serves the last output when the stored link cannot be read", async () => {
    const subscription = await published();
    const { get } = subscription.env.SUBSCRIPTIONS;
    subscription.env.SUBSCRIPTIONS.get = async (key) => {
      if (key.startsWith("subscription:")) throw new Error("unavailable");
      return get(key);
    };
    const response = await subscription.download();
    expect(response.status).toBe(200);
    expect(response.headers.get("X-Subscription-Refresh-Error")).toBe("subscription_storage_unavailable");
  });

  it("reports a link that could not be stored", async () => {
    const converter = createConverter();
    converter.answer(nodes);
    converter.env.SUBSCRIPTIONS.put = async () => { throw new Error("quota used up"); };
    const response = await converter.create("mihomo-config");
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: "subscription_storage_unavailable" });
  });

  it("reports a synchronization that could not be stored", async () => {
    const converter = createConverter();
    converter.env.SUBSCRIPTIONS.put = async () => { throw new Error("quota used up"); };
    const response = await converter.send("/api/subscriptions/sync", { method: "POST", body: JSON.stringify({
      id: "a".repeat(16), managementToken: "b".repeat(32), target: "mihomo-config",
      config: { sources: [{ type: "subscription", value: "https://airport.example/sub" }] },
      snapshot: { readAt: new Date().toISOString(), sources: [{ content: nodes, metadata: {} }] },
    }) });
    expect(response.status).toBe(503);
  });

  it("answers an unexpected failure as JSON without its message", async () => {
    const converter = createConverter();
    converter.env.SUBSCRIPTION_RATE_LIMITER.limit = async () => { throw new Error("https://airport.example/secret"); };
    const response = await converter.create("mihomo-config");
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret");
  });
});

describe("the saved copy of an output", () => {
  const saves = (subscription: Awaited<ReturnType<typeof published>>) => (
    vi.mocked(subscription.env.SUBSCRIPTIONS.put).mock.calls.filter(([key]) => key.startsWith("last-good:")).length
  );

  it("is not written again while the output stays the same", async () => {
    const subscription = await published();
    vi.setSystemTime(Date.now() + 10 * 60_000);
    await subscription.download();
    expect(saves(subscription)).toBe(1);
  });

  it("is renewed every hour, so it still covers a day of failures", async () => {
    const subscription = await published();
    vi.setSystemTime(Date.now() + hour);
    await subscription.download();
    expect(saves(subscription)).toBe(2);
  });

  it("follows a changed output after a minute", async () => {
    const subscription = await published();
    vi.setSystemTime(Date.now() + 60_000);
    subscription.answer(nodes.replace("香港", "日本"));
    await subscription.download();
    expect(saves(subscription)).toBe(2);
  });
});

describe("download limits", () => {
  it("turns away a client that downloads too often, whichever links it uses", async () => {
    const subscription = await published("mihomo-config", { requestLimit: 2 });
    await subscription.download();
    await subscription.send("/s/AAAAAAAAAAAAAAAA", { headers: { "CF-Connecting-IP": "203.0.113.1" } });
    const response = await subscription.download();
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
  });

  it("counts the addresses of one IPv6 network together", async () => {
    const subscription = await published("mihomo-config", { requestLimit: 1 });
    await subscription.download("2001:db8:1:2::1");
    expect((await subscription.download("2001:db8:1:2:ffff::9")).status).toBe(429);
  });

  it("counts different IPv6 networks apart", async () => {
    const subscription = await published("mihomo-config", { requestLimit: 1 });
    await subscription.download("2001:db8:1:2::1");
    expect((await subscription.download("2001:db8:1:3::1")).status).toBe(200);
  });
});
