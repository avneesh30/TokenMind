import type { DaemonClient } from '@tokenmind/core';
import { currentProject } from './project.ts';

type Out = (human: string, data: unknown) => void;
/** `readHidden` reads one line from the terminal without showing it (absent when stdin is not a terminal). */
type Tty = { stdin: boolean; stdout: boolean; readHidden?: (prompt: string) => Promise<string> };

export const SECRET_USAGE = `Usage: tokenmind secret <command> [ref]
  get <ref>       Print a hidden value into a pipe or $(...), for a command to use. Refuses a terminal.
  reveal <ref>    Show a hidden value on your own terminal. Refuses a pipe, so a tool cannot read it.
  list            The values Secret Shield hid in this project: number, kind and use count, never the value
  add [kind]      Teach it a value it missed: type it on your terminal (not shown); hidden from then on in this project
  forget <ref>    Delete one hidden value; \`forget --all\` deletes every one in this project
A ref is the number in a placeholder: ⟦secret:openai_key#3⟧, openai_key#3, #3 or 3.`;

/** The number in `⟦secret:kind#3⟧`, `kind#3`, `#3` or `3`. Session-only refs (`#s1`) have none. */
export function parseRef(ref: string | undefined): number | null {
  // A kind is followed by `#`: without it, `16` would read as kind `1`, number 6.
  const m = /^(?:⟦secret:)?(?:[a-z0-9_]{1,40}#|#)?(\d{1,6})⟧?$/.exec((ref ?? '').trim());
  return m ? Number(m[1]) : null;
}

const NO_PROJECT = 'No attached TokenMind project contains this folder, so it has no hidden values.';
const SESSION_ONLY = 'That value was hidden for one session only (the folder was not attached then), so it was never stored. Nothing can read it back.';

export async function secretCmd(client: DaemonClient, sub: string | undefined, ref: string | undefined, all: boolean, out: Out, tty: Tty, write: (s: string) => void): Promise<number> {
  if (sub !== 'get' && sub !== 'reveal' && sub !== 'list' && sub !== 'forget' && sub !== 'add') return (console.error(SECRET_USAGE), 1);
  const project = await currentProject(client);
  if (!project) return (console.error(NO_PROJECT), 1);

  if (sub === 'list') {
    const r = await client.request<{ values: Array<{ n: number; kind: string; category: string; uses: number; lastUsedAt: string | null; createdAt: string }>; keyStore: string }>('GET', `/api/v1/shield/values?projectId=${project.id}`);
    if (!r.ok) return (console.error(`TokenMind: the service answered HTTP ${r.status}.`), 1);
    const rows = r.body.values;
    const lines = rows.length
      ? rows.map((v) => `  #${String(v.n).padEnd(4)} ${v.kind.padEnd(28)} ${v.category.padEnd(7)} used ${v.uses}×`)
      : ['  nothing hidden yet'];
    out([`Secret Shield · ${project.displayName} · ${rows.length} hidden value(s), encrypted with the ${r.body.keyStore}`, ...lines].join('\n'), { project, values: rows, keyStore: r.body.keyStore });
    return 0;
  }

  if (sub === 'add') {
    // Typed by the person on their own terminal: the value never passes through Claude or a command line.
    const kind = (ref ?? 'secret').trim().toLowerCase();
    if (!/^[a-z0-9_]{1,40}$/.test(kind)) return (console.error('A kind is lower-case letters, digits and _ (e.g. smtp_password).'), 1);
    if (!tty.stdin || !tty.readHidden) return (console.error('tokenmind secret add reads the value from your terminal only, so it never appears in a command or a pipe.'), 2);
    const value = (await tty.readHidden(`Value to hide as ${kind} (not shown): `)).trim();
    if (value.length < 4) return (console.error('Nothing hidden: give at least 4 characters.'), 1);
    const r = await client.request<{ refs: Array<{ n: number; isNew: boolean }> }>('POST', '/api/v1/shield/register', { body: { cwd: project.rootPath, values: [{ value, kind, category: 'secret' }] } });
    if (!r.ok || !r.body.refs[0]) return (console.error(`TokenMind: the service answered HTTP ${r.status}.`), 1);
    const n = r.body.refs[0].n;
    out(`${r.body.refs[0].isNew ? 'Hidden' : 'Already hidden'} as ⟦secret:${kind}#${n}⟧. Claude Code hides it in this project from the next prompt or tool output on.`, { project, n, kind, isNew: r.body.refs[0].isNew });
    return 0;
  }

  if (sub === 'forget') {
    if (/#s\d/.test(ref ?? '')) return (console.error(SESSION_ONLY), 1);
    const n = all ? null : parseRef(ref);
    if (!all && n === null) return (console.error(SECRET_USAGE), 1);
    const r = await client.request<{ forgotten: number }>('DELETE', `/api/v1/shield/values?projectId=${project.id}${n === null ? '' : `&n=${n}`}`);
    if (!r.ok) return (console.error(`TokenMind: the service answered HTTP ${r.status}.`), 1);
    out(`Forgot ${r.body.forgotten} hidden value(s).`, r.body);
    return 0;
  }

  if (/#s\d/.test(ref ?? '')) return (console.error(SESSION_ONLY), 1);
  const n = parseRef(ref);
  if (n === null) return (console.error(SECRET_USAGE), 1);
  // `get` feeds a command, never a screen; `reveal` shows a person, never a pipe a tool reads.
  if (sub === 'get' && tty.stdout) return (console.error('tokenmind secret get prints only into a pipe or $(...). To see the value yourself, run: tokenmind secret reveal ' + n), 2);
  if (sub === 'reveal' && !(tty.stdout && tty.stdin)) return (console.error('tokenmind secret reveal shows the value on a terminal only. A command reads it with $(tokenmind secret get ' + n + ').'), 2);
  const r = await client.request<{ kind: string; value: string }>('POST', '/api/v1/shield/reveal', { body: { projectId: project.id, n } });
  if (r.status === 404) return (console.error(`No hidden value #${n} in ${project.displayName}.`), 1);
  if (!r.ok) return (console.error(`TokenMind: the service answered HTTP ${r.status}.`), 1);
  if (sub === 'get') write(r.body.value);
  else write(`${r.body.kind} #${n}: ${r.body.value}\n`);
  return 0;
}

/** One line from the terminal with nothing shown as it is typed (Ctrl+C gives up). */
export function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    process.stderr.write(prompt);
    let value = '';
    const done = (err?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.off('data', onData);
      process.stderr.write('\n');
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString('utf8')) {
        if (ch === '\r' || ch === '\n') return done();
        if (ch === '\u0003') return done(new Error('cancelled'));
        if (ch === '\u007f' || ch === '\b') value = value.slice(0, -1);
        else if (ch >= ' ') value += ch;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on('data', onData);
  });
}
