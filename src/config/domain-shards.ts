// The domestic list is 3 MB, and the rule tester only asks whether one host is in it. The build splits the list by the
// last two labels of each domain, so a test reads the single part that can hold its host.
export const domainShardPath = "/rules/shards/china-domains";
const shardCount = 128;

function shardOf(domain: string): number {
  let hash = 2166136261;
  for (const character of domain.split(".").slice(-2).join(".")) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619);
  return (hash >>> 0) % shardCount;
}

export function domainShardUrl(hostname: string): string {
  return `${domainShardPath}/${shardOf(hostname)}.list`;
}

/** Every part keeps the order of the list and holds the suffixes of a single label, which can match any host. */
export function splitDomainRules(content: string): string[] {
  const parts = Array.from({ length: shardCount }, (): string[] => []);
  for (const line of content.split(/\r?\n/u)) {
    const rule = line.trim();
    if (!rule || rule.startsWith("#")) continue;
    const [, domain] = /^DOMAIN(?:-SUFFIX)?,([^,\s]+)$/u.exec(rule) ?? [];
    if (!domain) throw new Error(`The domestic list can only be split by domain: ${rule}`);
    if (domain.includes(".")) parts[shardOf(domain.toLowerCase())].push(rule);
    else for (const part of parts) part.push(rule);
  }
  return parts.map((part) => `${part.join("\n")}\n`);
}
