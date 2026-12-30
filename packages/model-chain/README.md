# pi-ext-model-chain

**`chain/<name>` models for the [pi](https://pi.dev) coding agent that fall over to their next member when one is unavailable or too slow to start.** Works for the main session and for subagents.

```text
chain/work
  ├─ strata-direct/deepseek-v4.1-flash     (local, fastest when it is up)
  ├─ zai/glm-5.3-flash
  └─ ollama/qwen3.6:35b-a3b
```

A chain **is a model**. Select it anywhere a model is selected: `pi --model chain/work`, `settings.json`, or the `model:` frontmatter of a [`@tintinweb/pi-subagents`](https://github.com/tintinweb/pi-subagents) agent. There is nothing subagent-specific in this extension; subagents are child sessions that resolve models through the same registry, so they get the failover too.

## Why

Pi's subagent extension resolves one model per launch and, by its own documentation, returns provider errors *"rather than selecting another one."* Existing failover extensions act on the main session's model and on status codes only, so two failures get through:

- **Unavailable.** A 429, a refused connection, a model the provider no longer serves.
- **Too slow.** A local model that accepts the request and then stalls in prefill. It never returns an error, so nothing status-based ever fires. With `httpIdleTimeoutMs` disabled, it hangs forever.

This extension handles both, and it does so inside the request, so the agent loop never sees the failure.

## Install

```bash
pi install npm:@tibrezus/pi-ext-model-chain@0.3.0
```

Requires pi ≥ 1.6 and Node ≥ 22.19. Zero runtime dependencies.

## Configure

In `~/.pi/agent/settings.json`. A trusted project may add its own `chains`; a project chain replaces a global one of the same name.

```json
{
  "chains": {
    "work": ["strata-direct/deepseek-v4.1-flash", "zai/glm-5.3-flash", "ollama/qwen3.6:35b-a3b"],
    "careful": {
      "members": ["zai/glm-5.3", "deepseek/deepseek-v4-pro:high"],
      "firstTokenTimeoutMs": 60000,
      "cooldownMs": 120000
    }
  }
}
```

A **member** is `provider/modelId`, optionally followed by a pi thinking level after a colon (`zai/glm-5.3:high`). Members are real models from pi's registry, so each keeps its own credentials, endpoint and API. A colon inside a model id (`ollama/qwen3.6:35b-a3b`) is not a thinking level; only a known level suffix is stripped.

| Setting | Default | Meaning |
|---|---|---|
| `firstTokenTimeoutMs` | `30000` | A member that produces no content within this window is abandoned for the next one. `start` alone does not count. |
| `cooldownMs` | `60000` | How long a failed member is tried last. Doubles per consecutive failure, up to 30 minutes. A success clears it. |

## Behaviour

1. Members are tried **in order**; cooled-down members go last rather than out, so a chain never starves.
2. A member that **errors before producing output** hands over to the next one.
3. A member that is **silent past the deadline** is abandoned (and its request aborted) for the next one.
4. Once a member has produced output, it **owns the request**. An error then is final, because replaying partial output on another model would duplicate work already in the transcript.
5. When every member fails, the request ends with an error naming each member and why.

A hand-over is reported in the UI (`chain/work: ollama/qwen3.6:35b-a3b (Connection error: ECONNREFUSED); continued on zai/glm-5.3-flash`). It is deliberately **not** sent to the model: a notice in the conversation would cost a turn to answer.

The transcript records the **member** that answered, not the chain, so a session always says who actually replied.

### Limits

- A chain's context window and output limit are the minimum across its resolvable members, and it offers only the thinking levels its members share.
- Cooldowns are per process. A pi process hosts a parent and its subagents, so they share what has failed; two pi processes do not.
- This is availability failover, not quality routing: it never picks a model because it is better for a task.

## Delegation gate

A second extension entry (`src/delegation-gate.ts`) gates the `@tintinweb/pi-subagents` spawn tools (`Agent`, `SubagentWorkflow`) on the session's active model, evaluated per spawn:

1. The session model is **part of the chains** — a `chain/<name>` virtual or a chain member, derived from the live `chains` config — and delegation works exactly as before.
2. Otherwise only the read-only subgroup (`scout`) may still be spawned; everything else is blocked with a steer reason, so the selected model does the work itself instead of silently farming it out to the subagents' registry pins (useful for A/B-testing a foreign model end to end).

`get_subagent_result` / `steer_subagent` stay ungated; a missing active model blocks defensively. The subgroup lives in `SUBGROUP_ON_FOREIGN_MODELS` in `src/delegation-gate.ts`.

The gate keys on hardcoded tool names, so a missing or renamed spawn tool would fail open silently. On session start the extension therefore verifies both tools are registered and warns once per process when they are not (`pi-subagents` absent, disabled, or renamed); child sessions never activate `pi-subagents` and are recognized by the session header's `parentSession` marker.

## Develop

```bash
npm ci
npm run preflight   # typecheck, unit tests, format check: the CI mirror
```

The decision logic (`src/chain.ts`, `src/failover.ts`) imports nothing from pi and is tested under `node --test` with fake members and a hand-advanced clock, so no test sleeps or touches a provider. `src/index.ts` is the thin pi adapter.

## License

MIT
