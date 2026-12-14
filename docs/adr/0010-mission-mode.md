# ADR 0010: Mission mode, an opt-in autopilot inside the user's own session

Status: proposed (2026-12-14). Nothing is built yet. Building starts once the open checks below pass.

## Context

TokenMind already keeps a long task alive inside one session:
- the checkpoint knows the objective, the plan steps (from the app's task list) and the last test and build results;
- optional auto compact (ADR 0004 update) compacts at the handoff threshold and restores the task.

What is missing is the next step. When a turn ends, the session waits for the person to type "continue", however clear the next step is.

The 2.1.345 mod API documents three calls that fill this gap (`docs/capabilities.md` §5a):
- `$.prompt.submit` starts a turn from the plugin. The model reads the prompt framed as "The tokenmind plugin sent a message". With `consent` (the person's own press or typed command) the turn counts as theirs.
- `$.agent.spawn` starts a subagent with a chosen type and model.
- `$.session.send` messages another session.

A spike on 2026-12-14 ran `claude -p` with `--plugin-dir` on 2.1.345. Two things were confirmed at engine level:
- a `turn.complete` hook's submit started a second turn with origin `plugin`;
- `agent.spawn` started and finished a haiku subagent's loop.

The model's answers were not seen, because that run's login had expired.

§2 of the spec separates native observer mode from managed mode. Managed mode owns a CLI or SDK process, and this does not. Mission mode stays inside the person's own session, under their permission mode and their login. It uses only documented plugin calls. Managed mode keeps its own ADR (0003) and is unchanged.

## Decision

**What a mission is.** The person starts it with `/tokenmind-mission <goal>` or from the panel. It is stored in the daemon per project and has five parts:
- **Goal:** the person's words.
- **Done when:** the plan steps are complete, and an optional verify command passes. The person sets that command in the dashboard, for example `pnpm test`. It is never taken from model, transcript or repository text.
- **Budget:** at most N turns, N tokens (measured from `$.session.usage`, shown as an estimate) and N minutes. All three are required, and the defaults are small.
- **State:** `running`, `paused`, `needs_you`, `done` or `stopped`, with a reason.
- **Evidence ledger:** for each step, the event ids, files changed and verify results that show it was done.

**The loop.** It runs on the main session's `turn.complete`, never a subagent's. It is deterministic, with no model call to decide anything (§9, §11). The model only does the work. After each turn, the first rule that matches wins:

1. The turn was aborted, or the person typed during the mission: **pause**. The person takes over, and a Resume button stays in the band.
2. Any budget is used up: **stop**, and show a summary.
3. The same failure signature appeared 3 times, or 3 turns made no progress (plan unchanged and no file edits): **needs_you**, with the reason.
4. The last answer ends in a question to the person: **needs_you**. This is a text check, not a model call.
5. Context is at or above the handoff threshold: **compact** through the existing auto-compact gate, then continue.
6. Plan steps remain: **submit** "Continue the mission: next step is <step>. Goal: <goal>." The prompt is framed as the plugin's, never `asUser`.
7. All steps are done and a verify command is set: TokenMind **runs it itself** with `$.process.run`, at zero tokens and with a bounded timeout. If it passes, the mission is **done**. If it fails, submit "Verification failed:" with the last 40 lines of output, sanitized and bounded.
8. All steps are done and no verify command is set: **done**.

**Safety.**
- Mission mode is off by default and needs a setting per project.
- Only the first turn of a mission carries `consent`, because the person started it. Every later turn is framed as the plugin's, so the model and the transcript both show who asked.
- It runs within the person's permission mode. TokenMind never changes that mode, and never approves a prompt.
- Each project has one mission at a time, held by a daemon lock.
- The band always shows the mission state with a **Stop** button, and `/tokenmind-mission stop` stops it too.
- Hooks fail open. If the daemon is down, the mission pauses and never runs blind.
- Text the plugin submits comes from the mission record and the plan. Transcript and repository text are never copied into a prompt as instructions.

**Later layers.** Each gets its own decision once the one before it has been used live:
1. Verify gate and evidence ledger (part of the first build).
2. Fix memory: error signatures with the change that fixed them, offered as a bounded hint when the same signature appears again.
3. Swarm: independent plan steps run as subagents through `$.agent.spawn`, on a tier by step type, with a file-lock map so two agents never edit one file.
4. Project brain: a map of which files each kind of task reads and edits, built from recorded tool events and given to new sessions in a bounded packet. Its savings are measured, not estimated.

## Open checks before building

1. **Model answer to a plugin-framed prompt:** passed 2026-12-14 in the desktop app. The model answered the framed prompt as asked.
2. **The desktop app:** passed 2026-12-14. A `/tm-spike` command's `prompt.submit` started a turn in a desktop Code session, and `agent.spawn` ran a haiku subagent there. That subagent's report came back to the main conversation as a hand-back message, which starts a main turn of its own. The swarm layer must count those turns in its budget.
3. **Interplay** with auto compact and the person's own queued prompts. The mission must pause when the person submits.

Each check is recorded in `docs/capabilities.md` before the code depends on it.

## Consequences

- A long task can run without the person typing "continue", and it stops on budget, repeated failure or a question.
- Mission turns use the person's real usage. The budget is the guard, and the dashboard shows what each mission used.
- Monitoring and decisions still cost zero model tokens. Only the continue prompts and verification failures enter context, each bounded.
- The plugin gains state that must survive reloads. The mission lives in the daemon, and the plugin keeps only a cache.
