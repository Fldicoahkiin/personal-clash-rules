import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import type { BuildInfo } from "./src/config/build-info.js";
import { domainShardPath, splitDomainRules } from "./src/config/domain-shards.js";

// The index stands for the whole list in a rule preview, so the preview's fingerprint still changes with the list.
function domainShards(): Map<string, string> {
  const content = readFileSync(resolve(import.meta.dirname, "public/rules/direct/china-domains.list"), "utf8");
  return new Map([
    [`${domainShardPath}/index.list`, `# Source SHA-256: ${createHash("sha256").update(content).digest("hex")}\n`],
    ...splitDomainRules(content).map((rules, index): [string, string] => [`${domainShardPath}/${index}.list`, rules]),
  ]);
}

export default defineConfig(({ command }) => {
  let commit = process.env.WORKERS_CI_COMMIT_SHA || null;
  let dirty = false;
  if (!commit) {
    try {
      const options = { cwd: import.meta.dirname, encoding: "utf8", timeout: 5000 } as const;
      commit = execFileSync("git", ["rev-parse", "HEAD"], options).trim();
      dirty = execFileSync("git", ["status", "--porcelain"], options).trim().length > 0;
    } catch {
      console.warn("Git metadata unavailable; the footer will show an unknown commit.");
    }
  }
  const build: BuildInfo = {
    builtAt: command === "build" ? new Date().toISOString() : null,
    commit: commit && /^[a-f0-9]{40}$/u.test(commit) ? commit : null,
    dirty,
  };
  return {
    define: { __BUILD_INFO__: JSON.stringify(build) },
    plugins: [react(), {
      name: "build-info",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "build-info.json", source: JSON.stringify(build) });
      },
      configureServer(server) {
        server.middlewares.use("/api/version", (_request, response) => {
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(JSON.stringify({ build, deployment: null }));
        });
      },
    }, {
      name: "domain-shards",
      generateBundle() {
        for (const [path, source] of domainShards()) this.emitFile({ type: "asset", fileName: path.slice(1), source });
      },
      configureServer(server) {
        const shards = domainShards();
        server.middlewares.use((request, response, next) => {
          const source = shards.get(request.url ?? "");
          if (source === undefined) return next();
          response.setHeader("Content-Type", "text/plain; charset=utf-8");
          response.end(source);
        });
      },
    }],
    server: { proxy: Object.fromEntries(["/api/rola/", "/api/subscriptions", "/api/rules/", "/r/", "/s/"].map(path => [path, "http://127.0.0.1:8789"])) },
    build: { sourcemap: true },
  };
});
