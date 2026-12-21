import { afterEach, describe, expect, it, vi } from "vitest";
import { convertNodes } from "./helpers/converter";

afterEach(() => vi.unstubAllGlobals());

const uuid = "00000000-0000-4000-8000-000000000000";
const vmess = (fields: Record<string, unknown>) => `vmess://${btoa(String.fromCharCode(...new TextEncoder().encode(
  JSON.stringify({ v: "2", ps: "Demo", add: "node.example", port: "443", id: uuid, aid: "0", scy: "auto", type: "none", tls: "tls", ...fields }),
)))}`;

describe("text encoding", () => {
  it("reads Chinese names in vmess links", async () => {
    expect((await convertNodes(vmess({ ps: "香港 01", net: "tcp" }))).nodes[0].name).toBe("🇭🇰 香港 01");
  });

  it("reads Chinese names in a base64 subscription", async () => {
    const content = btoa(String.fromCharCode(...new TextEncoder().encode("trojan://secret@node.example:443#香港 01")));
    expect((await convertNodes(content)).nodes[0].name).toBe("🇭🇰 香港 01");
  });
});
