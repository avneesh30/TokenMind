import { describe, expect, it } from 'vitest';
import { resolveDataDir } from '@tokenmind/core';
import { readFileSync } from 'node:fs';
import { CREDIT, COMPACT_GATE, VERSION, autoCompactDecision, compactTokens, contextFromUsage, shareOf, bandLine, daemonTarget, dataDir, doctorText, efficiency, parseDoctorText, startupChecklist, summarizeDoctor } from '../../plugins/claude-code/hooks/model.ts';
import type { ContextReading, Snapshot, UiSession } from '../../plugins/claude-code/hooks/model.ts';

const session: UiSession = {
  project: { id: 'p', displayName: 'crm' },
  session: { id: 's', sequence: 2, state: 'ACTIVE', startSource: 'resume', eventCount: 9, lastEventAt: null, matchedBy: 'session_id' },
  memory: { total: 1, pinned: 0, injectedTokens: 0 },
  settings: { prepareThreshold: 70, handoffThreshold: 80, autoHandoff: false },
  efficiency: { toolCalls: 3, failures: 0, prompts: 1, repeatedReads: [{ file: 'a.ts', count: 2 }] },
};
const ctx = (percent: number | null): ContextReading => ({ percent, tokens: null, window: 200000, costUsd: null, at: 0, measuredAgainst: percent === null ? null : 'model', parts: [] });
const ok: Snapshot = { daemon: 'ok', checkedAt: 1, detail: 'connected', data: session };

describe('plugin UI model', () => {
  it('finds the same data folder as the daemon', () => {
    const home = '/Users/me';
    expect(dataDir({ HOME: home }, 'Darwin')).toBe(resolveDataDir({}, 'darwin', home));
    expect(dataDir({ HOME: home }, 'Linux')).toBe(resolveDataDir({}, 'linux', home));
    expect(dataDir({ HOME: home, XDG_DATA_HOME: '/x' }, 'Linux')).toBe(resolveDataDir({ XDG_DATA_HOME: '/x' }, 'linux', home));
    expect(dataDir({ TOKENMIND_HOME: '/t/' }, 'Darwin')).toBe(resolveDataDir({ TOKENMIND_HOME: '/t/' }, 'darwin', home));
  });

  it('only talks to a loopback daemon with a well-formed token', () => {
    const token = 'f'.repeat(64);
    expect(daemonTarget('{"host":"127.0.0.1","port":4000}', `${token}\n`)).toEqual({ baseUrl: 'http://127.0.0.1:4000', token });
    expect(daemonTarget('{"host":"example.com","port":4000}', token)).toBeNull();
    expect(daemonTarget('{"host":"127.0.0.1","port":"4000"}', token)).toBeNull();
    expect(daemonTarget('not json', token)).toBeNull();
    expect(daemonTarget('{"host":"127.0.0.1","port":4000}', 'short')).toBeNull();
  });

  it('raises no warning below the rules, and one per new finding above them', () => {
    expect(efficiency(session, ctx(40)).findings).toEqual([]);
    expect(efficiency(session, ctx(75)).findings.map((f) => f.text)).toEqual(['Context at 75%, past the 70% prepare threshold']);
    const high = efficiency(session, ctx(88));
    expect(high.findings.map((f) => f.text)).toEqual(['Context at 88%, past the 80% alert threshold']);
    expect(high.advice).toMatch(/^Nothing to do: TokenMind saves a checkpoint and restores the task after compaction\.$/);
    const busy = { ...session, efficiency: { toolCalls: 20, failures: 3, prompts: 2, repeatedReads: [{ file: 'a.ts', count: 3 }] } };
    const a = efficiency(busy, ctx(40));
    expect(a.findings.map((f) => f.id)).toEqual(['repeated_reads', 'failures']);
    expect(efficiency({ ...busy, efficiency: { ...busy.efficiency, failures: 4 } }, ctx(40)).key).toBe(a.key);
    expect(efficiency({ ...busy, efficiency: { ...busy.efficiency, failures: 6 } }, ctx(40)).key).not.toBe(a.key);
    expect(efficiency(session, ctx(null)).findings).toEqual([]);
  });

  it('compacts only with the setting on, at the handoff threshold, once per rise past it', () => {
    const on = { ...session, settings: { ...session.settings, autoCompact: true } };
    expect(autoCompactDecision(session, ctx(85), COMPACT_GATE, 0)).toBe('wait');
    expect(autoCompactDecision(on, ctx(null), COMPACT_GATE, 0)).toBe('wait');
    expect(autoCompactDecision(on, ctx(79), COMPACT_GATE, 0)).toBe('wait');
    expect(autoCompactDecision(on, ctx(80), COMPACT_GATE, 0)).toBe('compact');
    expect(autoCompactDecision(on, ctx(90), { armed: true, retryAt: 1000 }, 999)).toBe('wait');
    expect(autoCompactDecision(on, ctx(90), { armed: false, retryAt: 0 }, 10_000_000)).toBe('wait');
    expect(autoCompactDecision(on, ctx(65), { armed: false, retryAt: 0 }, 0)).toBe('rearm');
    expect(autoCompactDecision(on, ctx(65), COMPACT_GATE, 0)).toBe('wait');
    const high = { ...on, handoff: { state: 'WAITING_SAFE_BOUNDARY', checkpoint: null, suggested: true, restoredFrom: null, compactionRestores: 0 }, efficiency: { ...session.efficiency!, failures: 6 } };
    expect(efficiency(high, ctx(85)).findings.map((f) => f.id)).toEqual(['handoff', 'failures', 'context_high']);
    expect(efficiency(high, ctx(85)).findings[0]!.text).toBe('Checkpoint saved · TokenMind compacts when this turn ends and restores the task');
    expect(startupChecklist({ ...ok, data: on }, ctx(40)).map((i) => i.text)).toContain('Auto compact at 80% on · checkpoint at 70%');
  });

  it('never claims what is not there', () => {
    const items = startupChecklist(ok, ctx(null)).map((i) => i.text);
    expect(items).toContain('Memory restore: none injected');
    const empty = startupChecklist({ ...ok, data: { ...ok.data!, memory: { ...ok.data!.memory, total: 0 } } }, ctx(null)).map((i) => i.text);
    expect(empty).toContain('Memory restore: nothing stored yet · ask Claude to record a decision, or add one in the dashboard');
    expect(items).toContain('Task restore after compaction on · checkpoint at 70%');
    expect(items.join(' ')).not.toMatch(/restored|enabled/i);
    expect(bandLine(ok, ctx(null))).toBe('TokenMind · crm · #2 · ctx unknown / 80% · ev 9');
    expect(bandLine({ ...ok, daemon: 'down', data: null }, ctx(10))).toMatch(/disconnected/);
  });

  it('round-trips the doctor report through the transcript text', () => {
    const d = summarizeDoctor({ ranAt: 'x', results: [
      { id: 'a', title: 'A', status: 'pass', message: 'ok' },
      { id: 'b', title: 'B', status: 'fail', message: 'broken', fix: 'do x' },
      { id: 'c', title: 'C', status: 'skip', message: 'later' },
    ] });
    const parsed = parseDoctorText(doctorText(d));
    expect(parsed).toEqual({ pass: 1, warn: 0, fail: 1, skip: 1, rows: [
      { status: 'pass', text: 'A: ok' },
      { status: 'fail', text: 'B: broken', fix: 'do x' },
      { status: 'skip', text: 'C: later' },
    ] });
    expect(parseDoctorText('something else')).toBeNull();
  });

  it('shows the manifest version and the credit', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../plugins/claude-code/.claude-plugin/plugin.json', import.meta.url), 'utf8')) as { version: string; author: { name: string } };
    expect(VERSION).toBe(manifest.version);
    expect(CREDIT).toBe(`Developed by ${manifest.author.name}`);
  });

  it("writes token figures as Claude Code's Context panel does", () => {
    expect([compactTokens(637), compactTokens(10_000), compactTokens(202_852), compactTokens(400_000), compactTokens(1_000_000)]).toEqual(['637', '10K', '202.9K', '400K', '1M']);
    expect(shareOf(140_800, 400_000)).toBe('35.2%');
    expect(shareOf(5, null)).toBe('–');
  });

  it('measures context against the breakdown window when Claude Code gives one, else the model window', () => {
    const plain = contextFromUsage({ context: { window: 1_000_000, tokens: 202_852, percent: 20 } }, 1);
    expect(plain).toMatchObject({ percent: 20, window: 1_000_000, measuredAgainst: 'model', parts: [] });
    const withBreakdown = contextFromUsage(
      {
        context: {
          window: 1_000_000,
          tokens: 202_852,
          percent: 20,
          breakdown: {
            totalTokens: 202_900,
            rawMaxTokens: 400_000,
            percentage: 51,
            categories: [
              { id: 'skills', name: 'Skills', tokens: 10_000, color: 'inactive', kind: 'used' },
              { id: 'messages', name: 'Messages', tokens: 140_800, color: 'permission', kind: 'used' },
              { id: 'free_space', name: 'Free space', tokens: 164_100, color: 'inactive', kind: 'free' },
              { id: 'autocompact_buffer', name: 'Autocompact buffer', tokens: 33_000, color: 'inactive', kind: 'buffer' },
            ],
          },
        },
        cost: { usd: 1.5 },
      },
      1,
    );
    expect(withBreakdown).toMatchObject({ percent: 51, tokens: 202_900, window: 400_000, costUsd: 1.5, measuredAgainst: 'compaction' });
    expect(withBreakdown.parts.map((p) => p.name)).toEqual(['Messages', 'Skills']);
    expect(contextFromUsage({ context: { window: 1_000_000 } }, 1)).toMatchObject({ percent: null, measuredAgainst: null });
  });
});
