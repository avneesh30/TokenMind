import { describe, expect, it } from 'vitest';
import { analyzeTranscript } from '../../packages/metrics/src/ledger.ts';
import { DEFAULT_TRIM, outputDir, TRIM_MARKER, trimmable, trimSettings, trimText } from '../../plugins/claude-code/hooks/trim.ts';

const LINES = Array.from({ length: 300 }, (_, i) => `row ${i} ${'y'.repeat(30)}`).join('\n');

describe('shortening long command output', () => {
  it('is off by default and keeps settings in range', () => {
    expect(trimSettings(undefined)).toEqual(DEFAULT_TRIM);
    expect(DEFAULT_TRIM.enabled).toBe(false);
    expect(trimSettings({ enabled: true, thresholdChars: 10, headChars: 1e9, tailChars: -5 })).toMatchObject({ enabled: true, thresholdChars: 2000 });
    const s = trimSettings({ enabled: true, thresholdChars: 4000, headChars: 3000, tailChars: 3000 });
    expect(s.headChars + s.tailChars).toBeLessThanOrEqual(3000);
  });

  it('keeps whole first and last lines and says how much it left out and where all of it is', () => {
    const s = trimSettings({ enabled: true, thresholdChars: 3000, headChars: 800, tailChars: 800 });
    const t = trimText(LINES, s, '/pad/out.txt')!;
    const [head, rest] = t.text.split(`${TRIM_MARKER} `);
    expect(head!.startsWith('row 0 ')).toBe(true);
    expect(head!.endsWith('\n')).toBe(true);
    expect(rest).toContain('All of it is in /pad/out.txt');
    expect(t.text.endsWith(`row 299 ${'y'.repeat(30)}`)).toBe(true);
    expect(t.text.length).toBeLessThan(2000);
    const tail = t.text.slice(t.text.indexOf('\n', head!.length) + 1);
    expect(head!.length + t.cutChars + tail.length).toBe(LINES.length);
    expect(LINES.startsWith(head!) && LINES.endsWith(tail)).toBe(true);
    expect(trimText('short', s, '/pad/out.txt')).toBeNull();
  });

  it('leaves alone what Claude Code already saved, images, background and interrupted commands', () => {
    const base = { stdout: LINES, stderr: '', interrupted: false };
    expect(trimmable(base)).toBe(true);
    for (const extra of [{ persistedOutputPath: '/x' }, { stdoutHoldsOutputEnd: true }, { isImage: true }, { backgroundTaskId: 'b1' }, { interrupted: true }]) expect(trimmable({ ...base, ...extra })).toBe(false);
    expect(trimmable('text')).toBe(false);
  });

  it('saves to the scratchpad, else beside the transcript', () => {
    expect(outputDir({ scratchpadDir: '/tmp/pad/', transcriptPath: '/c/p/s.jsonl' })).toBe('/tmp/pad/tokenmind-output');
    expect(outputDir({ transcriptPath: '/c/p/s.jsonl' })).toBe('/c/p/s/tool-results');
    expect(outputDir({})).toBeNull();
  });

  it('the token ledger counts what was left out, from the note in the transcript', () => {
    const t = trimText(LINES, trimSettings({ enabled: true, thresholdChars: 3000, headChars: 800, tailChars: 800 }), '/pad/out.txt')!;
    const l = analyzeTranscript([
      JSON.stringify({ type: 'assistant', message: { id: 'm1', usage: { input_tokens: 1 }, content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
      JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: t.text }] }] } }),
    ]);
    expect(l.trimmed).toEqual({ outputs: 1, charsLeftOut: t.cutChars });
  });
});
