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
    ["only notices", "proxies:\n  - {name: 套餐已到期，请续费, type: ss, server: 127.0.0.1, port: 1, cipher: aes-128-gcm, password: x}\n"],
    ["a web address", "订阅已失效，请前往新地址获取\nhttps://new-airport.example\n"],
  ])("keeps the last nodes when it answers with %s", async (_, content) => {
    const subscription = await published();
    vi.setSystemTime(Date.now() + 6 * hour);
    subscription.answer(content);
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
