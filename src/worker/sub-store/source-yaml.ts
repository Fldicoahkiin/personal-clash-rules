import { isAlias, isMap, isScalar, isSeq, parseDocument, type YAMLMap } from "yaml";

import { lengthCounter, textLength } from "./check-node";

/**
 * Reads YAML that a stranger wrote. The library's own conversion repeats the work behind an anchor for every `<<`, searches
 * all anchors for every alias and compares every key with all others, which takes minutes on a hostile 1 MiB file. Here each
 * node is converted once, and an alias or merge counts for everything it stands for before anything is copied.
 */
export function readYaml(text: string): unknown {
  const document = parseDocument(text, { uniqueKeys: false, prettyErrors: false });
  if (document.errors.length > 0) throw document.errors[0];
  const anchors = new Map<string, { value: unknown; size: number }>();
  const count = lengthCounter();

  function convert(node: unknown): unknown {
    if (isAlias(node)) {
      const anchor = anchors.get(node.source);
      if (!anchor) throw new Error("YAML alias has no anchor");
      count(anchor.size);
      return anchor.value;
    }
    const before = count(0);
    count(isScalar(node) ? textLength(node.value) : 1);
    const value = isMap(node) ? convertMap(node) : isSeq(node) ? node.items.map((item) => convert(item)) : isScalar(node) ? node.value : null;
    if ((isMap(node) || isSeq(node) || isScalar(node)) && node.anchor) anchors.set(node.anchor, { value, size: count(0) - before });
    return value;
  }

  function convertMap(node: YAMLMap): Record<string, unknown> {
    const entries = new Map<string, unknown>();
    const written = new Set<string>();
    for (const { key, value } of node.items) {
      if (isMergeKey(key)) {
        for (const source of [convert(value)].flat()) {
          if (!source || typeof source !== "object") throw new Error("YAML merge needs a mapping");
          for (const [name, merged] of Object.entries(source)) if (!entries.has(name)) entries.set(name, merged);
        }
        continue;
      }
      const name = convert(key) ?? "";
      if (typeof name === "object") throw new Error("YAML key is not a plain value");
      if (written.has(String(name))) throw new Error("YAML key is repeated");
      written.add(String(name));
      entries.set(String(name), convert(value));
    }
    return Object.fromEntries(entries);
  }

  return convert(document.contents);
}

// A file that declares YAML 1.1 has the key resolved to a symbol already.
function isMergeKey(key: unknown): boolean {
  if (!isScalar(key) || key.type !== "PLAIN") return false;
  return key.value === "<<" || (typeof key.value === "symbol" && key.value.description === "<<");
}
