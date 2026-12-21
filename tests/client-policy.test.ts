import { describe, expect, it } from "vitest";

import { FIXED_IP_GROUP } from "../src/config/mihomo-policy";
import { clientGroups } from "../src/worker/client-policy";

describe("policy groups for clients other than Mihomo", () => {
  const nodes = ["🇺🇸 美国 01", "VPS"];
  const group = (name: string, selfHosted?: string[]) => clientGroups(nodes, selfHosted).find((item) => item.name === name);

  it("limits the fixed-IP exit to the subscription's own nodes", () => {
    expect(group(FIXED_IP_GROUP, ["VPS"])?.nodes).toEqual(["VPS"]);
  });

  it("leaves the fixed-IP exit out of every group when the subscription has no nodes of its own", () => {
    expect(group(FIXED_IP_GROUP, [])).toBeUndefined();
    expect(clientGroups(nodes, []).flatMap(({ choices }) => choices)).not.toContain(FIXED_IP_GROUP);
  });

  it("keeps airport notices out of automatic selection", () => {
    expect(clientGroups([...nodes, "剩余流量：1 TB"]).find(({ name }) => name === "AUTO")?.nodes).toEqual(nodes);
  });
});

describe("telling regions and airport notices apart by name", () => {
  const members = (region: string, names: string[]) => clientGroups(names).find(({ name }) => name === region)?.nodes;

  it("reads a region code with the node's number attached", () => {
    expect(members("🇭🇰 香港", ["HK01", "US 01"])).toEqual(["HK01"]);
  });

  it("does not take a data quota for the United Kingdom", () => {
    expect(members("🇪🇺 欧洲", ["Plan 100 GB", "GB 01"])).toEqual(["GB 01"]);
  });

  it.each(["过期时间：2027-01-01", "Expire: 2027-01-01", "Traffic: 10 GB / 100 GB"])("keeps %s out of automatic selection", (notice) => {
    expect(members("AUTO", [notice, "US 01"])).toEqual(["US 01"]);
  });
});
