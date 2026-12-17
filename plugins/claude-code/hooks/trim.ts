/**
 * Long command output, shortened before the model reads it (off by default).
 *
 * Every character a command prints stays in the conversation and is sent again with each later
 * request until a compaction. Above a threshold the model gets the first and last lines, and a
 * note naming the file that holds all of it, so nothing is lost: it can read the rest when needed.
 * Claude Code does the same on its own above ~30,000 characters (`persistedOutputPath`); this
 * lowers that point. Errors are never shortened.
 */

export type TrimSettings = { enabled: boolean; thresholdChars: number; headChars: number; tailChars: number };

export const DEFAULT_TRIM: TrimSettings = { enabled: false, thresholdChars: 8000, headChars: 2500, tailChars: 2500 };

/** The service's `toolOutput` settings, or the defaults (services older than 0.3.4 send none). */
export function trimSettings(v: unknown): TrimSettings {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const n = (k: keyof TrimSettings, min: number, max: number) => {
    const x = o[k];
    return typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : (DEFAULT_TRIM[k] as number);
  };
  const s = { enabled: o.enabled === true, thresholdChars: n('thresholdChars', 2000, 30_000), headChars: n('headChars', 200, 10_000), tailChars: n('tailChars', 200, 10_000) };
  // Keep at least a quarter of the threshold out, or shortening saves too little to be worth a file.
  if (s.headChars + s.tailChars > s.thresholdChars * 0.75) {
    const scale = (s.thresholdChars * 0.75) / (s.headChars + s.tailChars);
    s.headChars = Math.floor(s.headChars * scale);
    s.tailChars = Math.floor(s.tailChars * scale);
  }
  return s;
}

/** The marker the note starts with; `tokenmind ledger` counts shortened outputs by it. */
export const TRIM_MARKER = '[TokenMind left out';

export type Trimmed = { text: string; cutChars: number; cutLines: number };

/** First and last whole lines of `text`, with a note between, or null when it is short enough. */
export function trimText(text: string, s: TrimSettings, file: string): Trimmed | null {
  if (text.length <= s.thresholdChars) return null;
  let head = text.slice(0, s.headChars);
  const headEnd = head.lastIndexOf('\n');
  if (headEnd > s.headChars / 2) head = head.slice(0, headEnd + 1);
  let tail = text.slice(text.length - s.tailChars);
  const tailStart = tail.indexOf('\n');
  if (tailStart >= 0 && tailStart < s.tailChars / 2) tail = tail.slice(tailStart + 1);
  const middle = text.slice(head.length, text.length - tail.length);
  const cutLines = middle.split('\n').length - 1;
  const note = `${TRIM_MARKER} ${middle.length.toLocaleString('en-US')} characters (${cutLines.toLocaleString('en-US')} lines) from the middle of this output. All of it is in ${file}: read that file, with offset and limit, if the part left out matters.]`;
  return { text: `${head}${head.endsWith('\n') ? '' : '\n'}${note}\n${tail}`, cutChars: middle.length, cutLines };
}

/** Whether a Bash result can be shortened here: plain text output that Claude Code did not save already. */
export function trimmable(result: unknown): result is { stdout: string; stderr: string } & Record<string, unknown> {
  if (!result || typeof result !== 'object') return false;
  const r = result as Record<string, unknown>;
  if (typeof r.stdout !== 'string' || typeof r.stderr !== 'string') return false;
  return !(r.isImage || r.persistedOutputPath || r.stdoutHoldsOutputEnd || r.backgroundTaskId || r.interrupted);
}

/** Where the full output goes: the session's scratchpad, else a folder beside its transcript. */
export function outputDir(info: { scratchpadDir?: string; transcriptPath?: string }): string | null {
  if (info.scratchpadDir) return `${info.scratchpadDir.replace(/\/+$/, '')}/tokenmind-output`;
  if (info.transcriptPath?.endsWith('.jsonl')) return `${info.transcriptPath.slice(0, -'.jsonl'.length)}/tool-results`;
  return null;
}
