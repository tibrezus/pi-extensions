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
 *
 * Fail-open guard: the gate keys on hardcoded tool names. If pi-subagents is
 * absent, disabled, or renames its spawn tools, the tool_call handler below
 * never fires and spawns would run ungated — silently. A session_start check
 * announces that once per process; child sessions (which never activate
 * pi-subagents and legitimately lack the tools) are recognized via the
 * session header's `parentSession` marker and skipped.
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
const AGENT_TOOL = "Agent";
const WORKFLOW_TOOL = "SubagentWorkflow";
const GATED_TOOLS = [AGENT_TOOL, WORKFLOW_TOOL] as const;

export type GateDecision = { block: true; reason: string } | undefined;

/** Result of checking the registered tool set for the gated spawn tools. */
export interface GateTargetStatus {
  agent: "ok" | "missing";
  workflow: "ok" | "missing";
}

/**
 * Verify both gated tools are actually registered. A renamed tool must not
 * satisfy the check, so the comparison is exact-name set membership.
 */
export function checkGateTargets(toolNames: Iterable<string>): GateTargetStatus {
  const present = new Set(toolNames);
  return {
    agent: present.has(AGENT_TOOL) ? "ok" : "missing",
    workflow: present.has(WORKFLOW_TOOL) ? "ok" : "missing",
  };
}

/**
 * The operator-facing message for a failed check, or undefined when both
 * gated tools are present. A missing `Agent` is always a fault (gate inert);
 * a lone missing `SubagentWorkflow` is expected when workflows are disabled
 * in the subagents settings, and the message says so.
 */
export function gateTargetWarning(status: GateTargetStatus): string | undefined {
  const missing: string[] = [];
  if (status.agent === "missing") missing.push(AGENT_TOOL);
  if (status.workflow === "missing") missing.push(WORKFLOW_TOOL);
  if (missing.length === 0) return undefined;
  const why =
    status.agent === "missing"
      ? "the pi-subagents extension is absent, disabled, or renamed its tools — spawns run ungated"
      : "workflow scripts bypass the gate (expected when workflows are disabled in the subagents settings)";
  return `[delegation-gate] ${missing.join(", ")} not registered: ${why}.`;
}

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
  // Announce at most once per process: the condition is static per process
  // (which extensions loaded), so repeating it on every session start would
  // only add noise.
  let announced = false;
  pi.on("session_start", (_event, ctx) => {
    if (announced) return;
    // Child sessions never activate pi-subagents, so their tool set is
    // legitimately without the gated names. Persisted children carry the
    // `parentSession` header marker; an in-memory nested child (persist off,
    // the nested default) has no header and may produce one benign warning
    // per process — accepted over losing the guard.
    if (ctx.sessionManager.getHeader()?.parentSession) return;
    const warning = gateTargetWarning(checkGateTargets(pi.getAllTools().map((tool) => tool.name)));
    if (!warning) return;
    announced = true;
    ctx.ui.notify(warning, "warning");
  });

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
