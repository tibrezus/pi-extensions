import { afterEach, describe, expect, it, vi } from "vitest";
import { type EventBus, type RpcDeps, registerRpcHandlers, type SpawnCapable, type WorkflowReader } from "../src/cross-extension-rpc.js";
import {
  createSpawnPolicyGate,
  type PolicyManaged,
  SPAWN_POLICY_ATTACH_CHANNEL,
  SPAWN_POLICY_CHECK_CHANNEL,
  withSpawnPolicy,
} from "../src/spawn-policy.js";

/** Simple in-process event bus — pi.events dispatches listeners inline, so does this. */
function createEventBus(): EventBus {
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  return {
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return () => { listeners.get(event)?.delete(handler); };
    },
    emit(event, data) {
      for (const handler of listeners.get(event) ?? []) handler(data);
    },
  };
}

/** A policy that replies during the emit, the documented synchronous contract. */
function attachReplyingPolicy(events: EventBus, verdicts: Array<{ success: boolean; data?: { block: boolean; reason?: string } }>) {
  events.on(SPAWN_POLICY_CHECK_CHANNEL, (raw: unknown) => {
    const check = raw as { requestId: string };
    const verdict = verdicts.shift() ?? { success: true };
    events.emit(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${check.requestId}`, verdict);
  });
}

function fakeManager(): PolicyManaged & { spawn: ReturnType<typeof vi.fn> } {
  return { spawn: vi.fn().mockReturnValue("agent-42") };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("spawn-policy gate", () => {
  it("starts detached and attach flips it on, idempotently", () => {
    const gate = createSpawnPolicyGate();
    expect(gate.attached()).toBe(false);
    gate.attach();
    expect(gate.attached()).toBe(true);
    gate.attach();
    expect(gate.attached()).toBe(true);
  });

  it("does not broadcast a check when no policy attached", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    const listener = vi.fn();
    events.on(SPAWN_POLICY_CHECK_CHANNEL, listener);
    expect(gate.consult(events, { agentType: "scout", nested: false })).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
  });

  it("consults without events is a no-op even when attached", () => {
    const gate = createSpawnPolicyGate();
    gate.attach();
    expect(gate.consult(undefined, { agentType: "scout", nested: false })).toBeUndefined();
  });

  it("collects a synchronous block verdict", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    gate.attach();
    attachReplyingPolicy(events, [{ success: true, data: { block: true, reason: "foreign model" } }]);
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBe("foreign model");
  });

  it("a pass verdict lets the spawn proceed", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    gate.attach();
    attachReplyingPolicy(events, [{ success: true, data: { block: false } }]);
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBeUndefined();
  });

  it("silence fails open", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    gate.attach();
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBeUndefined();
  });

  it("an error envelope is not a verdict", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    gate.attach();
    attachReplyingPolicy(events, [{ success: false, data: undefined }]);
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBeUndefined();
  });

  it("the first block wins across several policies", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    gate.attach();
    events.on(SPAWN_POLICY_CHECK_CHANNEL, (raw: unknown) => {
      const check = raw as { requestId: string };
      events.emit(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${check.requestId}`, { success: true, data: { block: false } });
      events.emit(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${check.requestId}`, { success: true, data: { block: true, reason: "second blocks" } });
      events.emit(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${check.requestId}`, { success: true, data: { block: true, reason: "third blocks too" } });
    });
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBe("second blocks");
  });

  it("detaches its reply listener after the consult", () => {
    const gate = createSpawnPolicyGate();
    const events = createEventBus();
    gate.attach();
    attachReplyingPolicy(events, [{ success: true, data: { block: true, reason: "once" } }]);
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBe("once");
    // The reply channel is per-request, so the listener is gone; re-consulting
    // with no policy attached to the new request must fail open.
    expect(gate.consult(events, { agentType: "worker", nested: false })).toBeUndefined();
  });
});

describe("withSpawnPolicy manager wrapper", () => {
  const pi = { events: createEventBus() };

  function wrappedManager(verdict: { success: boolean; data?: { block: boolean; reason?: string } } | undefined) {
    const gate = createSpawnPolicyGate();
    gate.attach();
    const originalSpawn = vi.fn().mockReturnValue("agent-42");
    const wrapped = withSpawnPolicy({ spawn: originalSpawn }, gate);
    if (verdict) attachReplyingPolicy(pi.events, [verdict]);
    return { gate, originalSpawn, wrapped };
  }

  it("delegates a passing spawn untouched", () => {
    const { originalSpawn, wrapped } = wrappedManager({ success: true, data: { block: false } });
    const id = wrapped.spawn(pi, {}, "scout", "do recon", { description: "recon" });
    expect(id).toBe("agent-42");
    expect(originalSpawn).toHaveBeenCalledWith(pi, {}, "scout", "do recon", { description: "recon" });
  });

  it("throws the policy reason instead of spawning", () => {
    const { originalSpawn, wrapped } = wrappedManager({ success: true, data: { block: true, reason: "nope" } });
    expect(() => wrapped.spawn(pi, {}, "worker", "do work", {})).toThrow("nope");
    expect(originalSpawn).not.toHaveBeenCalled();
  });

  it("carries the spawn context in the check payload", () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = createSpawnPolicyGate();
    gate.attach();
    const wrapped = withSpawnPolicy(fakeManager(), gate);
    pi.events.on(SPAWN_POLICY_CHECK_CHANNEL, (raw: unknown) => {
      seen.push(raw as Record<string, unknown>);
      const check = raw as { requestId: string };
      pi.events.emit(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${check.requestId}`, { success: true, data: { block: false } });
    });
    wrapped.spawn(pi, {}, "general-purpose", "p", {
      parentAgentId: "agent-parent",
      workflowId: "wf-1",
      description: "child",
      model: "zai/glm-5.3-flash",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      agentType: "general-purpose",
      nested: true,
      workflowId: "wf-1",
      description: "child",
      model: "zai/glm-5.3-flash",
    });
    expect(typeof seen[0]!.requestId).toBe("string");
  });

  it("describes a resolved Model object as provider/model", () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = createSpawnPolicyGate();
    gate.attach();
    const wrapped = withSpawnPolicy(fakeManager(), gate);
    pi.events.on(SPAWN_POLICY_CHECK_CHANNEL, (raw: unknown) => {
      seen.push(raw as Record<string, unknown>);
      const check = raw as { requestId: string };
      pi.events.emit(`${SPAWN_POLICY_CHECK_CHANNEL}:reply:${check.requestId}`, { success: true, data: { block: false } });
    });
    wrapped.spawn(pi, {}, "worker", "p", { model: { provider: "zai", id: "glm-5.4" } });
    expect(seen[0]!.model).toBe("zai/glm-5.4");
  });

  it("runs no consult for a detached gate", () => {
    const gate = createSpawnPolicyGate();
    const manager = fakeManager();
    const wrapped = withSpawnPolicy(manager, gate);
    const listener = vi.fn();
    pi.events.on(SPAWN_POLICY_CHECK_CHANNEL, listener);
    expect(wrapped.spawn(pi, {}, "scout", "p", {})).toBe("agent-42");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("spawn-policy attach RPC", () => {
  function depsWith(policyGate: ReturnType<typeof createSpawnPolicyGate> | undefined) {
    const events = createEventBus();
    const manager: SpawnCapable = {
      spawn: vi.fn().mockReturnValue("agent-42"),
      awaitStartup: vi.fn().mockResolvedValue(undefined),
      abort: vi.fn().mockReturnValue(true),
      waitForSettled: vi.fn().mockResolvedValue(true),
      isSettling: vi.fn().mockReturnValue(false),
      getRecord: vi.fn().mockReturnValue({}),
      getSaved: vi.fn().mockReturnValue(undefined),
      listAgents: vi.fn().mockReturnValue([]),
      isNotificationPending: vi.fn().mockReturnValue(false),
      consumeResult: vi.fn().mockReturnValue(true),
      steer: vi.fn().mockReturnValue(true),
    };
    const workflows: WorkflowReader = { get: vi.fn().mockReturnValue(undefined), list: vi.fn().mockReturnValue([]) };
    const deps: RpcDeps = { events, pi: { events }, getCtx: () => ({ session: true }), manager, workflows };
    if (policyGate) deps.spawnPolicy = policyGate;
    return { events, deps };
  }

  /** One attach round trip; the reply lands after a microtask, so wait for it. */
  async function attach(events: EventBus) {
    let reply: { success: boolean; data?: { attached: boolean } } | undefined;
    events.on(`${SPAWN_POLICY_ATTACH_CHANNEL}:reply:req-1`, (data: unknown) => { reply = data as typeof reply; });
    events.emit(SPAWN_POLICY_ATTACH_CHANNEL, { requestId: "req-1" });
    await vi.waitFor(() => expect(reply).toBeDefined());
    return reply;
  }

  it("attaches the wired gate and reports its state", async () => {
    const gate = createSpawnPolicyGate();
    const { events, deps } = depsWith(gate);
    registerRpcHandlers(deps);
    const reply = await attach(events);
    expect(reply).toEqual({ success: true, data: { attached: true } });
    expect(gate.attached()).toBe(true);
  });

  it("answers attached: false and attaches nothing when unwired", async () => {
    const { events, deps } = depsWith(undefined);
    registerRpcHandlers(deps);
    const reply = await attach(events);
    expect(reply).toEqual({ success: true, data: { attached: false } });
  });

  it("the attach channel unsubscribes", async () => {
    const gate = createSpawnPolicyGate();
    const { events, deps } = depsWith(gate);
    const handle = registerRpcHandlers(deps);
    handle.unsubSpawnPolicyAttach();
    let replied = false;
    events.on(`${SPAWN_POLICY_ATTACH_CHANNEL}:reply:req-1`, () => { replied = true; });
    events.emit(SPAWN_POLICY_ATTACH_CHANNEL, { requestId: "req-1" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(replied).toBe(false);
    expect(gate.attached()).toBe(false);
  });
});
