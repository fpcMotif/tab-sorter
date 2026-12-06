import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { MAX_PRESET_SOURCE_LENGTH } from "@/entrypoints/options/App";
import { MATCH_SAFETY_CAP } from "@tab-sorter/core/match";
import wxtConfig from "../../wxt.config";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".output", ".wxt", "coverage"]);

function listFiles(dir: string, predicate: (name: string, fullPath: string) => boolean): string[] {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }

    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(full, predicate));
    } else if (predicate(entry.name, full)) {
      files.push(full);
    }
  }

  return files;
}

describe("architecture invariants", () => {
  it("forbids a barrel index.ts in packages/core and maps every root module in package.json exports", () => {
    const coreDir = path.join(REPO_ROOT, "packages/core");
    expect(existsSync(path.join(coreDir, "index.ts"))).toBe(false);

    const pkg = JSON.parse(readFileSync(path.join(coreDir, "package.json"), "utf8")) as {
      exports: Record<string, string>;
    };
    const exportedTargets = new Set(Object.values(pkg.exports));

    const rootModules = readdirSync(coreDir).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".d.ts") && name !== "vitest.config.ts",
    );

    for (const file of rootModules) {
      expect(exportedTargets.has(`./${file}`)).toBe(true);
    }
  });

  it("keeps preset storage length cap strictly below regex safety cap (ADR-0001)", () => {
    expect(MAX_PRESET_SOURCE_LENGTH).toBeLessThan(MATCH_SAFETY_CAP);
  });

  it("prevents popup and options from calling mutating browser APIs directly", () => {
    const forbiddenCalls =
      /\bbrowser\.(tabs\.(move|group|ungroup|remove|create)|tabGroups\.(update|move)|storage\.(sync|session)\.set)\b/;

    for (const surface of ["popup", "options"]) {
      const files = listFiles(
        path.join(REPO_ROOT, "src/entrypoints", surface),
        (name) => (name.endsWith(".ts") || name.endsWith(".tsx")) && !name.includes(".test."),
      );
      expect(files.length).toBeGreaterThan(0);

      for (const file of files) {
        const source = readFileSync(file, "utf8");
        expect(source, file).not.toMatch(forbiddenCalls);
      }
    }
  });

  it("routes all user regex compilation through @tab-sorter/core/match", () => {
    const srcFiles = listFiles(
      path.join(REPO_ROOT, "src"),
      (name) => (name.endsWith(".ts") || name.endsWith(".tsx")) && !name.includes(".test."),
    );
    const coreFiles = listFiles(
      path.join(REPO_ROOT, "packages/core"),
      (name, full) =>
        name.endsWith(".ts") &&
        !name.includes(".test.") &&
        path.basename(full) !== "match.ts" &&
        !full.includes(`${path.sep}tests${path.sep}`),
    );

    for (const file of [...srcFiles, ...coreFiles]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/\bnew RegExp\b/);
    }
  });

  it("keeps Chrome suggested_key commands within the 4-command limit", () => {
    const manifest = (
      wxtConfig as { manifest?: { commands?: Record<string, { suggested_key?: unknown }> } }
    ).manifest;
    const commands = Object.values(manifest?.commands ?? {});
    const suggestedCount = commands.filter((cmd) => cmd.suggested_key !== undefined).length;
    expect(suggestedCount).toBeLessThanOrEqual(4);
  });

  it("has no broken relative markdown links in remaining docs", () => {
    const mdFiles = listFiles(REPO_ROOT, (name) => name.endsWith(".md"));
    const linkPattern = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)]*)?\)/g;

    for (const file of mdFiles) {
      const content = readFileSync(file, "utf8");
      for (const match of content.matchAll(linkPattern)) {
        const target = match[1]!;
        if (/^(https?:|mailto:|chrome:)/i.test(target)) {
          continue;
        }
        const resolved = path.resolve(path.dirname(file), target);
        expect(existsSync(resolved), `${file} -> ${target}`).toBe(true);
      }
    }
  });
});
