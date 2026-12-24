#!/usr/bin/env node
// Enforce the monorepo invariant: every package under packages/* must be
// independently publishable, with no dependencies on any sibling package.
//
// Two checks:
//   1. No package declares another workspace package (or any @tibrezus/pi-ext-*
//      package) in any dependency field.
//   2. No source file imports another package's name, or a relative path that
//      escapes its own package directory.
//
// Cross-package collaboration at runtime is done through pi's own extension
// surface (tools, events, RPC), never through shared code or npm deps.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const PACKAGES_DIR = join(ROOT, "packages");
const SELF_PREFIX = "@tibrezus/pi-ext-";
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies", "bundledDependencies"];
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const IMPORT_RE = /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git" || entry === "dist" || entry === "coverage") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, files);
    else files.push(full);
  }
  return files;
}

const failures = [];
const packages = readdirSync(PACKAGES_DIR)
  .map((dir) => {
    const manifest = JSON.parse(readFileSync(join(PACKAGES_DIR, dir, "package.json"), "utf8"));
    return { dir, path: join(PACKAGES_DIR, dir), manifest };
  })
  .sort((a, b) => a.dir.localeCompare(b.dir));

const workspaceNames = new Set(packages.map((p) => p.manifest.name));

for (const { dir, path, manifest } of packages) {
  if (typeof manifest.name !== "string" || !manifest.name.startsWith(SELF_PREFIX)) {
    failures.push(`packages/${dir}: package name must start with ${SELF_PREFIX} (got ${manifest.name})`);
  }
  for (const field of DEP_FIELDS) {
    for (const dep of Object.keys(manifest[field] ?? {})) {
      if (workspaceNames.has(dep) || dep.startsWith(SELF_PREFIX)) {
        failures.push(`packages/${dir}: ${field} declares sibling package ${dep} - packages must be dependency-free`);
      }
    }
  }

  for (const file of walk(path)) {
    if (!SOURCE_EXT.test(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_RE)) {
      const specifier = match[1];
      const where = relative(ROOT, file);
      if (workspaceNames.has(specifier) || specifier.startsWith(SELF_PREFIX)) {
        failures.push(`${where}: imports sibling package ${specifier}`);
        continue;
      }
      if (specifier.startsWith(".")) {
        const resolved = resolve(file, "..", specifier);
        const rel = relative(path, resolved);
        if (rel.startsWith("..") || rel === "" || rel.split(sep)[0] === "..") {
          failures.push(`${where}: relative import ${specifier} escapes its package directory`);
        }
      }
    }
  }
}

if (failures.length > 0) {
  console.error("cross-package dependency violations:\n");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`ok: ${packages.length} package(s), no cross-package dependencies or imports`);
