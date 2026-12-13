/**
 * Chains config loading, shared between the stream extension (src/index.ts)
 * and the delegation gate (src/delegation-gate.ts). Kept free of extension
 * side effects so both entries can import it without re-registering anything.
 */
import fs from "node:fs";
import path from "node:path";
import type { ChainConfig } from "./chain.ts";
import { PROVIDER, parseChain } from "./chain.ts";
import { CONFIG_DIR_NAME, getAgentDir } from "@earendil-works/pi-coding-agent";

const FALLBACK: ChainConfig = {
  members: [],
  firstTokenTimeoutMs: 30_000,
  cooldownMs: 60_000,
};

/** Undefined when the file exists but does not parse: reported, not silently ignored. */
function readChains(file: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"))?.chains;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return fs.existsSync(file) ? undefined : {};
  }
}

/** Project chains replace global ones of the same name, and only a trusted project contributes. */
export function loadChains(
  cwd: string,
  trusted: boolean,
  agentDir: string = getAgentDir(),
): { chains: Map<string, ChainConfig>; invalid: string[] } {
  const files = [path.join(agentDir, "settings.json")];
  if (trusted) files.push(path.join(cwd, CONFIG_DIR_NAME, "settings.json"));
  const chains = new Map<string, ChainConfig>();
  const invalid: string[] = [];
  for (const file of files) {
    const parsed = readChains(file);
    if (parsed === undefined) {
      invalid.push(file);
      continue;
    }
    for (const [name, value] of Object.entries(parsed)) {
      const chain = parseChain(value, FALLBACK);
      if (chain) chains.set(name, chain);
      else invalid.push(`${file}: chains.${name}`);
    }
  }
  return { chains, invalid };
}

/**
 * Every model that "is part of the chains": each `chain/<name>` virtual plus
 * every member id, exactly as the registry exposes them. Derived from the live
 * config, so fleet doctrine edits flow through without touching this code.
 */
export function collectChainModelIds(chains: Map<string, ChainConfig>): Set<string> {
  const ids = new Set<string>();
  for (const [name, chain] of chains) {
    ids.add(`${PROVIDER}/${name}`);
    for (const member of chain.members) ids.add(`${member.provider}/${member.modelId}`);
  }
  return ids;
}
