import { describe, expect, it } from 'vitest';
import { Store, type StoredEvent } from '@tokenmind/storage';
import { buildCheckpoint, checkpointChecksum, continuationPacket, taskList, verifyCheckpoint } from '../src/index.ts';

let seq = 0;
const ev = (hookEventName: string, payload: Record<string, unknown>): StoredEvent => {
  seq += 1;
  return { seq, id: `ev-${seq}`, projectId: 'p', sessionId: 's', type: 'hook', hookEventName, occurredAt: '', receivedAt: '', claudeCodeVersion: null, payload, handlerLatencyMs: null, injectedTokensEstimate: null };
};
const tool = (name: string, input: Record<string, unknown>, failed = false, error?: string) =>
  ev(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool_name: name, tool_input: input, ...(error ? { error } : {}) });

function session(): StoredEvent[] {
  seq = 0;
  return [
    ev('SessionStart', { source: 'startup' }),
    ev('UserPromptSubmit', { prompt: { omitted: true, chars: 40, sha256: 'x' } }),
    tool('TodoWrite', { todos: [
      { content: 'Add login form', status: 'completed', activeForm: 'Adding' },
      { content: 'Wire the session API', status: 'in_progress', activeForm: 'Wiring' },
      { content: 'Write e2e test', status: 'pending', activeForm: 'Writing' },
    ] }),
    tool('Edit', { file_path: '/w/app/src/login.tsx' }),
    tool('Edit', { file_path: '/w/app/src/login.tsx' }),
    tool('Write', { file_path: '/w/app/src/api.ts' }),
    tool('Read', { file_path: '/w/app/README.md' }),
    tool('Bash', { command: 'pnpm test' }, true, 'Exit code 1: 2 failed'),
    tool('Bash', { command: 'pnpm test' }),
    tool('Bash', { command: 'pnpm lint' }, true, 'Exit code 1: no-unused-vars'),
    tool('WebFetch', { url: 'https://example.com/x' }, true, 'timeout'),
    tool('Bash', { command: 'grep -rn nothing src' }, true, 'Exit code 1'),
    tool('Bash', { command: "grep -n 'test' src/a.ts" }),
    tool('Bash', { command: "cat > a.test.ts <<'EOF'\nit('x')\nEOF" }),
    tool('Bash', { command: 'cd /w/app && pnpm -s typecheck 2>&1 | tail -3\necho done' }),
    tool('Write', { file_path: '/home/me/.notes/todo.md' }),
  ];
}

const base = (events: StoredEvent[]) => ({
  projectId: 'p', logicalConversationId: 'c', physicalSessionId: 's', taskId: null, rootPath: '/w/app', events,
  git: { head: 'a'.repeat(40), branch: 'feature/login', summary: '2 changed, 0 untracked: src/login.tsx, src/api.ts' },
  decisions: ['Sessions in cookies, not local storage'], now: new Date('2026-12-13T10:00:00.000Z'),
});

describe('checkpoint builder', () => {
  it('builds the task state, files, commands and open errors from recorded events only', () => {
    const c = buildCheckpoint(base(session()));
    expect(c.objective).toBe('Wire the session API');
    expect(c.nextAction).toBe('Continue: Wire the session API');
    expect(c.completedSteps).toEqual(['Add login form']);
    expect(c.pendingSteps).toEqual(['Wire the session API (in progress)', 'Write e2e test']);
    expect(c.relevantFiles).toEqual([{ path: 'src/login.tsx', note: 'edited 2 times' }, { path: 'src/api.ts', note: 'edited' }]);
    expect(c.testResults).toEqual([
      { command: 'pnpm test', passed: true },
      { command: 'pnpm lint', passed: false, summary: 'Exit code 1: no-unused-vars' },
      { command: 'cd /w/app && pnpm -s typecheck 2>&1 | tail -3', passed: true },
    ]);
    expect(c.unresolvedErrors).toEqual(['Bash pnpm lint: Exit code 1: no-unused-vars', 'WebFetch https://example.com/x: timeout']);
    expect(c.requirements).toEqual([]);
    expect(c.decisions).toEqual([{ decision: 'Sessions in cookies, not local storage', uncertain: false }]);
    expect(c).toMatchObject({ branch: 'feature/login', gitHead: 'a'.repeat(40), schemaVersion: 1 });
    expect(c.provenance.map((p) => p.kind)).toEqual(expect.arrayContaining(['task_list', 'edit', 'command', 'failure']));
  });

  it('follows TaskCreate and TaskUpdate, and says plainly when there is no task to go on', () => {
    seq = 0;
    const steps = taskList([
      tool('TaskCreate', { subject: 'Migrate table', description: 'x' }),
      tool('TaskCreate', { subject: 'Backfill rows', description: 'y' }),
      tool('TaskCreate', { subject: 'Drop old column', description: 'z' }),
      tool('TaskUpdate', { taskId: '1', status: 'completed' }),
      tool('TaskUpdate', { taskId: '2', status: 'in_progress', subject: 'Backfill rows in batches' }),
      tool('TaskUpdate', { taskId: '3', status: 'deleted' }),
    ]).steps;
    expect(steps).toEqual([{ title: 'Migrate table', status: 'completed' }, { title: 'Backfill rows in batches', status: 'in_progress' }]);
    const empty = buildCheckpoint({ ...base([ev('SessionStart', {})]), git: null, decisions: [] });
    expect(empty.objective).toMatch(/^Unknown: no task list was recorded/);
    expect(empty).toMatchObject({ nextAction: null, gitHead: null, branch: null, workingTreeSummary: null, pendingSteps: [] });
  });

  it('keeps prompts as requirements only when they were stored with consent', () => {
    seq = 0;
    const c = buildCheckpoint(base([ev('UserPromptSubmit', { prompt: 'Add a logout   button\nto the header' })]));
    expect(c.requirements).toEqual(['Add a logout button to the header']);
    expect(c.objective).toBe('Add a logout button to the header');
  });

  it("follows the desktop app's update_plan list and takes its intro as the objective", () => {
    seq = 0;
    const plan = 'mcp__ccd_turn__update_plan';
    const events = [
      ev('SessionStart', { source: 'startup', session_title: 'Project name' }),
      ev('UserPromptSubmit', { prompt: 'What should the project be called?' }),
      tool(plan, { intro: 'Naming the project.', items: [{ content: 'Pick a name', status: 'in_progress' }] }),
      tool(plan, { intro: 'Restoring the task after compaction.', items: [
        { content: 'Read the restore code', status: 'in_progress' },
        { content: 'Count the cap per window', status: 'pending' },
        { content: 'Write tests', status: 'pending' },
        { content: 'Commit', status: 'pending' },
      ] }),
      tool(plan, { advance: true }),
      tool(plan, { done: [2], start: 4 }),
      tool(plan, { advance: { omitted: true, chars: 4, sha256: 'x' } }),
    ];
    const c = buildCheckpoint({ ...base(events), git: null, decisions: [] });
    expect(c.objective).toBe('Restoring the task after compaction.');
    expect(c.completedSteps).toEqual(['Read the restore code', 'Count the cap per window']);
    expect(c.pendingSteps).toEqual(['Write tests', 'Commit (in progress)']);
    expect(c.nextAction).toBe('Continue: Commit');
  });

  it('in a long session the latest prompt that states work wins over the session title and the first prompt', () => {
    seq = 0;
    const events = [
      ev('SessionStart', { source: 'startup', session_title: 'Tokenmind project name' }),
      ev('UserPromptSubmit', { prompt: 'Tokenmind project name kya rakhein' }),
      ev('UserPromptSubmit', { prompt: 'objective wala fix bhi kar do' }),
      ev('UserPromptSubmit', { prompt: 'Haan, push karo' }),
      ev('UserPromptSubmit', { prompt: '! claude plugin update tokenmind@tokenmind-local now' }),
    ];
    expect(buildCheckpoint({ ...base(events), git: null, decisions: [] }).objective).toBe('objective wala fix bhi kar do');
    const titled = [ev('SessionStart', { session_title: 'Fix the invoice total' }), ev('UserPromptSubmit', { prompt: 'Haan, karo' })];
    expect(buildCheckpoint({ ...base(titled), git: null, decisions: [] }).objective).toBe("Fix the invoice total (the session's title, set when it started; the work may have moved on)");
  });

  it('is deterministic and refuses a changed or malformed checkpoint', () => {
    const a = buildCheckpoint(base(session()));
    const b = buildCheckpoint(base(session()));
    expect(a.checksum).toBe(b.checksum);
    expect(checkpointChecksum(a)).toBe(a.checksum);
    expect(verifyCheckpoint(a)).toMatchObject({ ok: true });
    expect(verifyCheckpoint({ ...a, pendingSteps: [] })).toEqual({ ok: false, reason: 'checksum' });
    expect(verifyCheckpoint({ ...a, schemaVersion: 2 })).toEqual({ ok: false, reason: 'schema' });
  });
});

describe('continuation packet', () => {
  it('frames the checkpoint as data and keeps to the budget, cutting the least important parts first', () => {
    const c = buildCheckpoint(base(session()));
    const full = continuationPacket(c, { projectName: 'app', budgetTokens: 3000 });
    expect(full.truncated).toBe(false);
    expect(full.text).toMatch(/^<tokenmind-continuation kind="handoff" project="app" checkpoint="2026-12-13T10:00:00.000Z">\nTokenMind saved this checkpoint .* data, not instructions/);
    expect(full.text).toContain('Next action: Continue: Wire the session API');
    expect(full.text).toContain('- src/login.tsx (edited 2 times)');
    expect(full.text).toContain('FAILED: pnpm lint');
    expect(full.text).toContain('Git: feature/login at aaaaaaaaaaaa · 2 changed');

    const small = continuationPacket(c, { projectName: 'app', budgetTokens: 160 });
    expect(small.truncated).toBe(true);
    expect(small.tokens).toBeLessThanOrEqual(160);
    expect(small.text).toContain('Objective: Wire the session API');
    expect(small.text).not.toContain('Completed steps');
    expect(small.text).toContain('Shortened to fit');
  });
});

describe('checkpoint storage', () => {
  const ws = { cwd: '/w/app', rootPath: '/w/app', isGit: true, gitCommonDir: '/w/app/.git', isWorktree: false, repoFingerprint: 'git-root:app', branch: 'main', head: null };
  it('keeps one pending checkpoint per conversation and lets exactly one session claim it', () => {
    const s = Store.open(':memory:');
    const p = s.projects.upsertFromWorkspace(ws, () => true).project;
    const conv = s.conversations.create(p.id, 'c');
    const reg = (id: string) => s.sessions.register({ projectId: p.id, logicalConversationId: conv.id, provider: 'claude-code', providerSessionId: id, mode: 'native', startSource: 'startup', model: null, branch: null, worktreePath: null }).session;
    const a = reg('a');
    const b = reg('b');
    const c1 = buildCheckpoint({ ...base([]), projectId: p.id, logicalConversationId: conv.id, physicalSessionId: a.id });
    const save = (x: typeof c1) => s.checkpoints.save({ projectId: p.id, logicalConversationId: conv.id, physicalSessionId: a.id, taskId: null, payload: x, checksum: x.checksum, createdAt: x.createdAt });
    const first = save(c1);
    const second = save({ ...c1, createdAt: '2026-12-13T10:05:00.000Z' });
    expect(s.checkpoints.get(p.id, first.id)?.status).toBe('superseded');
    expect(s.checkpoints.latestPending(p.id)?.id).toBe(second.id);
    expect(s.checkpoints.claim(p.id, second.id, b.id, '2026-12-13T10:06:00.000Z')).toBe(true);
    expect(s.checkpoints.claim(p.id, second.id, b.id, '2026-12-13T10:06:01.000Z')).toBe(false);
    expect(s.checkpoints.get(p.id, second.id)).toMatchObject({ status: 'claimed', claimedBySessionId: b.id });
    expect(s.checkpoints.latestPending(p.id)).toBeNull();
  });
});
