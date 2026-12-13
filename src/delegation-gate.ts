/**
 * delegation-gate: conditional delegation policy for the `@tintinweb/pi-subagents`
 * Agent/SubagentWorkflow tools.
 *
 * Subagents always run on their own registry pins (`model:` in the agent .md
 * files), so a session started on a foreign model — an A/B candidate, a vendor
 * trial — silently farms the actual work out to the chain fleet. This gate
 * makes delegation conditional on the session's ACTIVE model, evaluated per
 * spawn:
 *
 *   1. The session model is part of the chains — a `chain/<name>` virtual or
 *      a chain member, derived from the live `chains` config (not hardcoded)
 *      → delegation fully enabled, doctrine unchanged.
 *   2. Otherwise only the read-only subgroup (SUBGROUP_ON_FOREIGN_MODELS) may
 *      still be spawned: recon must not hand the work to the chains behind a
 *      model the user explicitly selected to run by itself.
 *   3. Anything else → the spawn is blocked with a steer reason, so the parent
 *      model proceeds solo in this session. The block reason is a steer, not
 *      an error — that is the "subagents ignored" semantics.
 *
 * `get_subagent_result` / `steer_subagent` stay ungated: they manage
 * already-spawned agents and are inert when nothing was spawned.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ChainConfig } from "./chain.ts";
import { collectChainModelIds, loadChains } from "./chains-config.ts";

/**
 * On foreign models, the only agent types that may still be spawned. Keep this
 * read-only. An empty list blocks all delegation on foreign models.
 */
const SUBGROUP_ON_FOREIGN_MODELS = ["scout"] as const;

/** pi-subagents spawn-entry tool names (SUBAGENT_TOOL_NAMES.AGENT / .WORKFLOW). */
const GATED_TOOLS = ["Agent", "SubagentWorkflow"] as const;

export type GateDecision = { block: true; reason: string } | undefined;

export function decideDelegation(
  modelId: string | undefined,
  agentType: string | undefined,
  chains: Map<string, ChainConfig>,
): GateDecision {
  if (!modelId) {
    return {
      block: true,
      reason: "Delegation gate: no active model to validate delegation against. Do the work yourself in this session.",
    };
  }
  if (collectChainModelIds(chains).has(modelId)) return undefined;
  if (agentType && (SUBGROUP_ON_FOREIGN_MODELS as readonly string[]).includes(agentType)) return undefined;

  const fleet = [...collectChainModelIds(chains)].sort().join(", ");
  const what = agentType ? `"${agentType}"` : "workflows";
  return {
    block: true,
    reason:
      `Delegation gate: active model "${modelId}" is not part of the chain fleet (${fleet})` +
      ` and ${what} are outside the permitted subgroup (${SUBGROUP_ON_FOREIGN_MODELS.join(", ")}).` +
      " Do not spawn agents — perform the work yourself in this session.",
  };
}

export default function delegationGate(pi: ExtensionAPI) {
  pi.on("tool_call", async (event, ctx) => {
    if (!(GATED_TOOLS as readonly string[]).includes(event.toolName)) return;
    const model = ctx.model;
    const modelId = model ? `${model.provider}/${model.id}` : undefined;
    const input = event.input as Record<string, unknown> | undefined;
    const agentType = typeof input?.subagent_type === "string" ? input.subagent_type : undefined;
    const { chains } = loadChains(ctx.cwd, ctx.isProjectTrusted());
    return decideDelegation(modelId, agentType, chains);
  });
}
