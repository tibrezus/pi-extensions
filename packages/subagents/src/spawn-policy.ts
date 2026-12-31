/**
 * Spawn-policy hook: lets a companion extension veto any subagent spawn
 * without intercepting the `Agent` / `SubagentWorkflow` tools by name.
 *
 * A policy attaches over the cross-extension RPC bus (the `"spawn-policy"`
 * feature on the ping reply), then every spawn consults it: the manager emits
 * `subagents:policy:check` and collects verdicts on the request's reply
 * channel. Delivery is synchronous — pi.events dispatches listeners inline,
 * so a policy that answers inside its handler has its verdict collected
 * before `emit` returns — which keeps `AgentManager.spawn`'s synchronous
 * signature and costs nothing when no policy is attached: no listener, no
 * delay, the spawn proceeds (fail-open).
 *
 * The wrapper here is applied to the session's AgentManager, so every spawn
 * path — the Agent tool, nested delegation, cross-extension RPC, the
 * scheduler, mention clones, and workflow `agent()` calls (fresh and resume
 * alike, both funnel through `spawnAndWait` → `spawn`) — consults attached
 * policies at one choke point.
 *
 * Contract (docs/rpc.md, "Spawn policy"):
 *   request  `subagents:policy:check`
 *            { requestId, agentType, model?, nested, workflowId?, description? }
 *   reply    `subagents:policy:check:reply:<requestId>`
 *            { success: true, data?: { block: boolean, reason?: string } }
 *   attach   `subagents:rpc:spawn_policy_attach` — a handleRpc request/reply;
 *            the reply's `data.attached` reports the gate's state
 */

import type { EventBus } from "./cross-extension-rpc.js";

/** The payload broadcast before every spawn; `requestId` is added by the consult. */
export interface SpawnPolicyCheck {
  /** The agent type about to spawn (`general-purpose`, `scout`, a custom name). */
  agentType: string;
  /** The spawn's model, when one is pinned or overridden, as `provider/model`. */
  model?: string;
  /** True when the spawn belongs to another agent (nested delegation). */
  nested: boolean;
  /** The workflow run id, when the spawn belongs to a workflow run. */
  workflowId?: string;
  /** The caller's description, when it gave one. The prompt is never included. */
  description?: string;
}

export type SpawnPolicyVerdict = { block: false } | { block: true; reason: string };

export const SPAWN_POLICY_ATTACH_CHANNEL = "subagents:rpc:spawn_policy_attach";
export const SPAWN_POLICY_CHECK_CHANNEL = "subagents:policy:check";

export interface SpawnPolicyGate {
  /** Mark a policy as present; flips per-spawn checks on. Idempotent. */
  attach(): void;
  /** Whether any policy has attached. */
  attached(): boolean;
  /**
   * Synchronous consult: `undefined` lets the spawn proceed; a string blocks
   * it and is thrown to the spawn's caller by the manager wrapper.
   */
  consult(events: EventBus | undefined, check: Omit<SpawnPolicyCheck, "requestId">): string | undefined;
}

export function createSpawnPolicyGate(): SpawnPolicyGate {
  let attached = false;
  return {
    attach() {
      attached = true;
    },
    attached: () => attached,
    consult(events, check) {
      if (!attached || !events) return undefined;
      const requestId = randomRequestId();
      let blocked: string | undefined;
      const unsub = events.on(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${requestId}`, (raw: unknown) => {
        const reply = raw as { success?: boolean; data?: SpawnPolicyVerdict };
        if (!reply?.success || !reply.data?.block) return;
        blocked ??= reply.data.reason || "blocked by an attached spawn policy";
      });
      try {
        events.emit(SPAWN_POLICY_CHECK_CHANNEL, { ...check, requestId });
      } finally {
        unsub();
      }
      return blocked;
    },
  };
}

/** The slice of `AgentManager` the wrapper needs; structural, so tests can fake it. */
export interface PolicyManaged {
  spawn(pi: unknown, ctx: unknown, type: string, prompt: string, options: unknown): string;
}

/**
 * Replace `manager.spawn` with a consult-then-delegate version. `spawnAndWait`
 * resolves `this.spawn`, so one interception covers both, and everything that
 * holds the wrapped instance — tool, nested tools, RPC, scheduler, workflow
 * host — is covered. A block throws the policy's reason, the same shape a
 * scope refusal takes: the Agent tool reports it as its result, and the RPC
 * layer wraps it into an error envelope.
 */
export function withSpawnPolicy<M extends PolicyManaged>(manager: M, policy: SpawnPolicyGate): M {
  const original = manager.spawn;
  const wrapped = function (this: M, pi: unknown, ctx: unknown, type: string, prompt: string, options: unknown): string {
    const record = (options ?? {}) as Record<string, unknown>;
    const reason = policy.consult(eventsOf(pi), {
      agentType: type,
      model: describeModel(record.model),
      nested: typeof record.parentAgentId === "string",
      workflowId: typeof record.workflowId === "string" ? record.workflowId : undefined,
      description: typeof record.description === "string" ? record.description : undefined,
    });
    if (reason !== undefined) throw new Error(reason);
    return original.call(this, pi, ctx, type, prompt, options);
  };
  manager.spawn = wrapped as M["spawn"];
  return manager;
}

function eventsOf(pi: unknown): EventBus | undefined {
  return (pi as { events?: EventBus } | undefined)?.events;
}

/** Best-effort `provider/model` from a pinned string or a resolved Model object. */
function describeModel(model: unknown): string | undefined {
  if (typeof model === "string") return model;
  if (model && typeof model === "object") {
    const m = model as { provider?: unknown; id?: unknown };
    if (typeof m.provider === "string" && typeof m.id === "string") return `${m.provider}/${m.id}`;
  }
  return undefined;
}

function randomRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `policy-${Math.random().toString(36).slice(2)}`;
}
