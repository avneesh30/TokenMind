import { performance } from 'node:perf_hooks';
import { PLUGIN_CHECKS } from './plugin-checks.ts';
import { CHECKS, Shared, type Check, type CheckResult, type CheckStatus, type DoctorContext } from './checks.ts';

export interface DoctorReport {
  ranAt: string;
  ok: boolean;
  summary: Record<CheckStatus, number>;
  results: CheckResult[];
}

/** Run every check locally. Makes no model calls and changes nothing. */
export async function runDoctor(ctx: DoctorContext, checks: Check[] = [...CHECKS, ...PLUGIN_CHECKS]): Promise<DoctorReport> {
  const shared = new Shared(ctx);
  const results: CheckResult[] = [];
  for (const check of checks) {
    const t0 = performance.now();
    let outcome;
    try {
      outcome = await check.run(ctx, shared);
    } catch (err) {
      outcome = { status: 'fail' as const, message: `Check crashed: ${(err as Error).message}` };
    }
    results.push({ id: check.id, title: check.title, ...outcome, durationMs: Math.round(performance.now() - t0) });
  }
  const summary: Record<CheckStatus, number> = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const r of results) summary[r.status]++;
  return { ranAt: new Date().toISOString(), ok: summary.fail === 0, summary, results };
}

const MARK: Record<CheckStatus, string> = { pass: '✓ pass', warn: '! warn', fail: '✗ fail', skip: '– skip' };

export function formatDoctor(report: DoctorReport): string {
  const width = Math.max(...report.results.map((r) => r.title.length));
  const lines = ['TokenMind doctor', ''];
  for (const r of report.results) {
    lines.push(`  ${MARK[r.status]}  ${r.title.padEnd(width)}  ${r.message}`);
    if (r.fix && (r.status === 'fail' || r.status === 'warn')) lines.push(`  ${' '.repeat(8)}${' '.repeat(width)}  fix: ${r.fix}`);
  }
  const s = report.summary;
  lines.push('', `${s.pass} pass · ${s.warn} warn · ${s.fail} fail · ${s.skip} skip (skipped checks belong to later phases)`);
  return lines.join('\n');
}
