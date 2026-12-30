import assert from "node:assert";
import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectChainModelIds, loadChains } from "../src/chains-config.ts";
import { checkGateTargets, decideDelegation, default as registerGate, gateTargetWarning } from "../src/delegation-gate.ts";

const FIXTURE_CHAINS = new Map(
  Object.entries({
    fast: {
      members: [
        { provider: "zai", modelId: "glm-5.3-flash" },
        { provider: "litellm", modelId: "ali/qwen3.8-flash" },
      ],
      firstTokenTimeoutMs: 30_000,
      cooldownMs: 60_000,
    },
    plan: { members: [{ provider: "zai", modelId: "glm-5.4" }], firstTokenTimeoutMs: 60_000, cooldownMs: 60_000 },
  }),
);

// ── Fleet set derived from the live chains config ────────────────────

test("the fleet set is chain virtuals plus every member id", () => {
  assert.deepStrictEqual([...collectChainModelIds(FIXTURE_CHAINS)].sort(), [
    "chain/fast",
    "chain/plan",
    "litellm/ali/qwen3.8-flash",
    "zai/glm-5.3-flash",
    "zai/glm-5.4",
  ]);
});

test("an empty chains config yields an empty fleet", () => {
  assert.equal(collectChainModelIds(new Map()).size, 0);
});

// ── Decision core ────────────────────────────────────────────────────

test("a chain virtual delegates freely, any agent type", () => {
  assert.equal(decideDelegation("chain/fast", "worker", FIXTURE_CHAINS), undefined);
  assert.equal(decideDelegation("chain/plan", "general-purpose", FIXTURE_CHAINS), undefined);
});

test("a chain member delegates freely", () => {
  assert.equal(decideDelegation("zai/glm-5.4", "worker", FIXTURE_CHAINS), undefined);
  assert.equal(decideDelegation("litellm/ali/qwen3.8-flash", "scout", FIXTURE_CHAINS), undefined);
});

test("an unknown chain name is not part of the fleet", () => {
  const decision = decideDelegation("chain/nope", "worker", FIXTURE_CHAINS);
  assert.equal(decision?.block, true);
});

test("a foreign model is blocked with a steer reason naming the model", () => {
  const reason = decideDelegation("archbeast/anthropic/qwen3.8-flash-next", "worker", FIXTURE_CHAINS)?.reason ?? "";
  assert.match(reason, /archbeast\/anthropic\/qwen3.8-flash-next/);
  assert.match(reason, /perform the work yourself/i);
});

test("on a foreign model only the read-only subgroup is exempt", () => {
  assert.equal(decideDelegation("archbeast/anthropic/qwen3.8-flash-next", "scout", FIXTURE_CHAINS), undefined);
  assert.equal(decideDelegation("archbeast/anthropic/qwen3.8-flash-next", "planner", FIXTURE_CHAINS)?.block, true);
  assert.equal(decideDelegation("github-copilot/gpt-5.2", "general-purpose", FIXTURE_CHAINS)?.block, true);
});

test("SubagentWorkflow has no agent type, so a foreign model blocks it", () => {
  const reason = decideDelegation("archbeast/anthropic/qwen3.8-flash-next", undefined, FIXTURE_CHAINS)?.reason ?? "";
  assert.match(reason, /workflows/);
});

test("a chain virtual allows SubagentWorkflow", () => {
  assert.equal(decideDelegation("chain/fast", undefined, FIXTURE_CHAINS), undefined);
});

test("a missing active model blocks defensively", () => {
  const reason = decideDelegation(undefined, "worker", FIXTURE_CHAINS)?.reason ?? "";
  assert.match(reason, /no active model/);
});

// ── Config loading (fixture agent dir + trusted project) ─────────────

test("loadChains reads the fixture agent dir and a trusted project", () => {
  const dir = mkdtempSync(join(tmpdir(), "delegation-gate-"));
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "settings.json"),
      JSON.stringify({ chains: { fast: ["zai/glm-5.3-flash"], broken: { members: 42 } } }),
    );
    const project = join(dir, "project");
    mkdirSync(join(project, ".pi"), { recursive: true });
    writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ chains: { plan: ["zai/glm-5.4"] } }));

    const global = loadChains(project, false, dir);
    assert.deepEqual([...global.chains.keys()], ["fast"]);
    assert.equal(global.invalid.length, 1);

    const merged = loadChains(project, true, dir);
    assert.deepEqual([...merged.chains.keys()].sort(), ["fast", "plan"]);
    assert.deepEqual(collectChainModelIds(merged.chains).has("zai/glm-5.4"), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── Fail-open guard: the gated tools must actually be registered ─────

test("both gated tools present means no warning", () => {
  const status = checkGateTargets(["read", "bash", "Agent", "SubagentWorkflow"]);
  assert.deepEqual(status, { agent: "ok", workflow: "ok" });
  assert.equal(gateTargetWarning(status), undefined);
});

test("a missing Agent tool is reported as a fail-open gate", () => {
  const status = checkGateTargets(["read", "SubagentWorkflow"]);
  assert.equal(status.agent, "missing");
  const warning = gateTargetWarning(status) ?? "";
  assert.match(warning, /Agent/);
  assert.match(warning, /ungated/);
});

test("a lone missing SubagentWorkflow notes the workflows-disabled escape hatch", () => {
  const status = checkGateTargets(["Agent"]);
  assert.equal(status.workflow, "missing");
  const warning = gateTargetWarning(status) ?? "";
  assert.match(warning, /SubagentWorkflow/);
  assert.match(warning, /workflows are disabled/);
});

test("both gated tools missing names both", () => {
  const warning = gateTargetWarning(checkGateTargets([])) ?? "";
  assert.match(warning, /Agent, SubagentWorkflow/);
});

test("a renamed spawn tool does not satisfy the check", () => {
  assert.equal(checkGateTargets(["SpawnAgent", "SubagentWorkflow"]).agent, "missing");
  assert.equal(checkGateTargets(["Agent", "Workflows"]).workflow, "missing");
});

// ── Adapter: registers the session_start guard and the tool_call gate ─

test("the extension registers the session_start guard and a tool_call handler", () => {
  const events: string[] = [];
  const api = {
    on: (event: string, _handler: unknown) => {
      events.push(event);
    },
  } as unknown as Parameters<typeof registerGate>[0];
  registerGate(api);
  assert.deepEqual(events, ["session_start", "tool_call"]);
});
