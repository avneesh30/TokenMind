import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeSettingsPath, statusLineCommand, type RuntimePaths } from '@tokenmind/core';

/** Scripts shipped in the plugin; installed copies live in the data dir so plugin updates don't break the path. */
const PLUGIN_SCRIPTS = fileURLToPath(new URL('../../../plugins/claude-code/scripts/', import.meta.url));
const FILES = ['statusline.mjs', 'lib.mjs'];

interface StatusLineSetting {
  type?: string;
  command?: string;
  padding?: number;
  refreshInterval?: number;
  [k: string]: unknown;
}

export interface StatusLinePlan {
  settingsPath: string;
  current: StatusLineSetting | null;
  next: StatusLineSetting | null;
  /** Existing user command kept and run before TokenMind's line. */
  composedWith: string | null;
  installed: boolean;
  action: 'install' | 'already_installed' | 'uninstall' | 'not_installed';
}

const ourCommand = statusLineCommand;
const isOurs = (s: StatusLineSetting | null, paths: RuntimePaths) => !!s?.command && s.command === ourCommand(paths);

async function readSettings(file: string): Promise<{ data: Record<string, unknown>; indent: number; exists: boolean }> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { data: {}, indent: 2, exists: false };
    throw err;
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${file} is not valid JSON; not touching it.`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(`${file} is not a JSON object; not touching it.`);
  const indent = /\n( +)"/.exec(text)?.[1]?.length ?? 2;
  return { data: data as Record<string, unknown>, indent, exists: true };
}

export async function planStatusLine(paths: RuntimePaths, mode: 'install' | 'uninstall', env = process.env): Promise<StatusLinePlan> {
  const settingsPath = claudeSettingsPath(env);
  const { data } = await readSettings(settingsPath);
  const current = (data.statusLine as StatusLineSetting | undefined) ?? null;
  const installed = isOurs(current, paths);
  if (mode === 'install') {
    if (installed) return { settingsPath, current, next: current, composedWith: await previousCommand(paths), installed, action: 'already_installed' };
    const composedWith = current?.command ?? null;
    const next: StatusLineSetting = { type: 'command', command: ourCommand(paths), padding: current?.padding ?? 0 };
    if (current?.refreshInterval !== undefined) next.refreshInterval = current.refreshInterval;
    return { settingsPath, current, next, composedWith, installed, action: 'install' };
  }
  if (!installed) return { settingsPath, current, next: current, composedWith: null, installed, action: 'not_installed' };
  const prev = await readPrevious(paths);
  return { settingsPath, current, next: prev?.setting ?? null, composedWith: null, installed, action: 'uninstall' };
}

async function readPrevious(paths: RuntimePaths): Promise<{ command?: string; setting?: StatusLineSetting | null } | null> {
  try {
    return JSON.parse(await readFile(path.join(paths.dataDir, 'statusline.json'), 'utf8')) as { command?: string; setting?: StatusLineSetting | null };
  } catch {
    return null;
  }
}

async function previousCommand(paths: RuntimePaths): Promise<string | null> {
  return (await readPrevious(paths))?.command ?? null;
}

async function writeJsonAtomic(file: string, data: unknown, indent: number): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tokenmind-${process.pid}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, indent)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

/**
 * Apply a plan. Changes the user's Claude Code settings, so the CLI only calls this with --yes.
 * A backup of the settings file is written first; only the statusLine key is changed.
 */
export async function applyStatusLine(paths: RuntimePaths, plan: StatusLinePlan): Promise<{ backup: string | null }> {
  if (plan.action !== 'install' && plan.action !== 'uninstall') return { backup: null };
  const { data, indent, exists } = await readSettings(plan.settingsPath);
  // Re-check: the file must still hold what the plan saw.
  if (JSON.stringify(data.statusLine ?? null) !== JSON.stringify(plan.current)) throw new Error('Claude Code settings changed since the plan was made; run the command again.');
  let backup: string | null = null;
  if (exists) {
    await mkdir(path.join(paths.dataDir, 'backups'), { recursive: true, mode: 0o700 });
    backup = path.join(paths.dataDir, 'backups', `claude-settings.${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await copyFile(plan.settingsPath, backup);
  }
  if (plan.action === 'install') {
    await mkdir(path.join(paths.dataDir, 'bin'), { recursive: true, mode: 0o700 });
    for (const f of FILES) await copyFile(path.join(PLUGIN_SCRIPTS, f), path.join(paths.dataDir, 'bin', f));
    await writeJsonAtomic(path.join(paths.dataDir, 'statusline.json'), { command: plan.composedWith, setting: plan.current }, 2);
    data.statusLine = plan.next;
  } else {
    if (plan.next) data.statusLine = plan.next;
    else delete data.statusLine;
    await rm(path.join(paths.dataDir, 'statusline.json'), { force: true });
  }
  await writeJsonAtomic(plan.settingsPath, data, indent);
  return { backup };
}

/** Refresh the installed copies after a TokenMind update (no settings change). */
export async function refreshInstalledScripts(paths: RuntimePaths): Promise<void> {
  for (const f of FILES) await copyFile(path.join(PLUGIN_SCRIPTS, f), path.join(paths.dataDir, 'bin', f));
}

export function describePlan(p: StatusLinePlan): string {
  const show = (s: StatusLineSetting | null) => (s ? JSON.stringify(s) : '(none)');
  switch (p.action) {
    case 'already_installed':
      return `The TokenMind status line is already installed in ${p.settingsPath}.${p.composedWith ? ` It also runs your previous command: ${p.composedWith}` : ''}`;
    case 'not_installed':
      return `The TokenMind status line is not installed in ${p.settingsPath}. Nothing to remove.`;
    case 'install':
      return [
        `This changes the statusLine setting in ${p.settingsPath} (a backup is saved first; nothing else in the file changes).`,
        `  now:   ${show(p.current)}`,
        `  after: ${show(p.next)}`,
        p.composedWith ? `Your current status line command keeps running; its output is shown first, then the TokenMind line.` : 'You have no status line now; TokenMind adds one.',
      ].join('\n');
    case 'uninstall':
      return [`This restores the statusLine setting in ${p.settingsPath}.`, `  now:   ${show(p.current)}`, `  after: ${show(p.next)}`].join('\n');
  }
}
