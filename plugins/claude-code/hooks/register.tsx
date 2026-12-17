import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ToolCallInput, ToolCallResult } from 'claude-code'

import { outputDir, trimmable, trimSettings, trimText } from './trim.ts'
import {
  autoCompactDecision,
  cacheAfter,
  cacheCold,
  coldLine,
  type CacheState,
  COMPACT_COOLDOWN_MS,
  COMPACT_GATE,
  COMPACT_INSTRUCTIONS,
  COMPACT_RETRY_MS,
  handoffLine,
  handoffState,
  memoryInjected,
  bandLine,
  compactTokens,
  contextFromUsage,
  shareOf,
  CREDIT,
  VERSION,
  CLI_COMMANDS,
  cliCommand,
  CLI_NOT_FOUND,
  cliPathFrom,
  cliText,
  contextLabel,
  contextTone,
  daemonTarget,
  dataDir,
  doctorText,
  parseDoctorText,
  efficiency,
  EMPTY_CONTEXT,
  EMPTY_SNAPSHOT,
  startupChecklist,
  summarizeDoctor,
  type CheckRow,
  type CliCommand,
  type ContextReading,
  type DoctorSummary,
  type Snapshot,
  type UiSession,
} from './model'
import {
  addCounts,
  countByCategory,
  describeCounts,
  NO_HIDDEN,
  newFinds,
  replaceStrings,
  placeholderGuard,
  resultStrings,
  ShieldTable,
  shieldDeep,
  shieldRow,
  shieldSettings,
  shieldText,
  type DetectOptions,
  type Find,
  type ShieldSettings,
} from './shield'

/**
 * TokenMind inside Claude Code: a panel (a small widget on the desktop app), a band above the
 * prompt, toasts, and a zero-token check command. Context figures come from Claude Code itself;
 * project, session, memory and efficiency come from the local TokenMind daemon on 127.0.0.1.
 * Nothing here calls a model or adds text to the model's context.
 */

/** The logo's indigo. */
const BRAND = '#4F46E5'
const PANE = 'tokenmind'
const POLL_MS = 5000
const FETCH_TIMEOUT_MS = 1500
const CLI_TIMEOUT_MS = 20000

const snapshot = atom({ plugin: 'tokenmind', key: 'snapshot' } as const, EMPTY_SNAPSHOT, { shape: 'snapshot-1' })
const context = atom({ plugin: 'tokenmind', key: 'context' } as const, EMPTY_CONTEXT, { shape: 'context-1' })
const doctor = atom({ plugin: 'tokenmind', key: 'doctor' } as const, null, { shape: 'doctor-1' })
const bandHidden = atom({ plugin: 'tokenmind', key: 'bandHidden' } as const, false)
const warnedKey = atom({ plugin: 'tokenmind', key: 'warnedKey' } as const, '')
const greeted = atom({ plugin: 'tokenmind', key: 'greeted' } as const, false)
const widgetOpened = atom({ plugin: 'tokenmind', key: 'widgetOpened' } as const, false)
const compactGate = atom({ plugin: 'tokenmind', key: 'compactGate' } as const, COMPACT_GATE)
const shieldHidden = atom({ plugin: 'tokenmind', key: 'shieldHidden' } as const, NO_HIDDEN)
const cache = atom({ plugin: 'tokenmind', key: 'cache' } as const, null as CacheState | null)
const cold = atom({ plugin: 'tokenmind', key: 'cacheCold' } as const, false)

type $T = EngineInterface

async function dataFolder($: $T): Promise<string | null> {
  const env = {
    TOKENMIND_HOME: await $.env.get('TOKENMIND_HOME'),
    HOME: await $.env.get('HOME'),
    XDG_DATA_HOME: await $.env.get('XDG_DATA_HOME'),
    APPDATA: await $.env.get('APPDATA'),
  }
  return dataDir(env, (await $.session.machine()).sysname)
}

async function target($: $T): Promise<{ baseUrl: string; token: string } | null> {
  const dir = await dataFolder($)
  if (!dir) return null
  try {
    const [info, token] = await Promise.all([$.fs.read(`${dir}/daemon.json`), $.fs.read(`${dir}/auth-token`)])
    return daemonTarget(String(info), String(token))
  } catch {
    return null
  }
}

/** Run the TokenMind CLI for this session's folder and return what it printed, for the person only. */
async function runCli($: $T, command: CliCommand, args: string): Promise<string> {
  const argv = command.argv(args)
  if (!Array.isArray(argv)) return argv.usage
  const dir = await dataFolder($)
  let cli: string | null = null
  // install.json survives a stopped daemon; daemon.json is the fallback for an older daemon.
  for (const file of ['install.json', 'daemon.json']) {
    if (cli || !dir) break
    try {
      cli = cliPathFrom(String(await $.fs.read(`${dir}/${file}`)))
    } catch {
      // not there
    }
  }
  const env = { TOKENMIND_PROJECT_DIR: await $.session.cwd(), TOKENMIND_CLAUDE_SESSION_ID: await $.session.id() }
  if (!cli) {
    // Nothing recorded yet: the npm package's `tokenmind` command, if it is on PATH.
    try {
      const r = await $.process.run(['tokenmind', ...argv], { env, timeoutMs: CLI_TIMEOUT_MS })
      return r.exitCode === 127 ? CLI_NOT_FOUND : cliText(r)
    } catch {
      return CLI_NOT_FOUND
    }
  }
  try {
    const r = await $.process.run(['node', cli, ...argv], { env, timeoutMs: CLI_TIMEOUT_MS })
    return cliText(r)
  } catch (err) {
    return `TokenMind: could not run the CLI (${err instanceof Error ? err.message : String(err)}).`
  }
}

async function call($: $T, method: 'GET' | 'POST', path: string, payload: Record<string, unknown> = {}): Promise<{ status: number; body: unknown } | null> {
  const t = await target($)
  if (!t) return null
  try {
    const r = await $.http.fetch(`${t.baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${t.token}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(payload) } : {}),
      timeoutMs: FETCH_TIMEOUT_MS,
    })
    let body: unknown = null
    try {
      body = r.text ? JSON.parse(r.text) : null
    } catch {
      body = null
    }
    return { status: r.status, body }
  } catch {
    return null
  }
}

async function readContext($: $T): Promise<ContextReading> {
  // `summary` is Claude Code's own local estimate (no request, no model tokens): the same window and rows
  // its Context panel shows. Where it is not available, the status-line figures stand.
  const u = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage())
  return contextFromUsage(u, await $.clock.now())
}

let lastSent: { percent: number; at: number } | null = null

/**
 * Sends Claude Code's context figure to the service, which runs the handoff policy on it between turns.
 * Only when it changed, or every minute; the answer may carry the one-time /clear suggestion.
 */
async function sendContext($: $T, id: string, ctx: ContextReading, now: number): Promise<void> {
  if (ctx.percent === null || ctx.measuredAgainst === null) return
  if (lastSent && Math.abs(lastSent.percent - ctx.percent) < 0.5 && now - lastSent.at < 60_000) return
  lastSent = { percent: ctx.percent, at: now }
  const r = await call($, 'POST', '/api/v1/telemetry/context', {
    claudeSessionId: id,
    percent: ctx.percent,
    tokens: ctx.tokens,
    window: ctx.window,
    measuredAgainst: ctx.measuredAgainst,
  })
  const message = (r?.body as { handoff?: { message?: unknown } | null } | undefined)?.handoff?.message
  if (typeof message === 'string') $.ui.toast(message)
}

async function refresh($: $T): Promise<void> {
  const now = await $.clock.now()
  const cwd = await $.session.cwd()
  const id = await $.session.id()
  const ctx = await readContext($)
  await sendContext($, id, ctx, now).catch(() => undefined)
  const r = await call($, 'GET', `/api/v1/ui/session?cwd=${encodeURIComponent(cwd)}&claudeSessionId=${encodeURIComponent(id)}`)
  const next: Snapshot =
    r === null
      ? { daemon: 'down', checkedAt: now, detail: 'TokenMind service not running', data: null }
      : r.status === 200
        ? { daemon: 'ok', checkedAt: now, detail: 'connected', data: r.body as UiSession }
        : r.status === 404
          ? { daemon: 'no_project', checkedAt: now, detail: 'project not attached yet', data: null }
          : { daemon: 'error', checkedAt: now, detail: `TokenMind service answered HTTP ${r.status}`, data: null }
  await update($, snapshot, () => next)
  await update($, context, () => ctx)

  if (!(await read($, greeted)) && next.daemon !== 'unknown') {
    await update($, greeted, () => true)
    $.ui.toast(next.daemon === 'ok' ? `TokenMind active · ${bandLine(next, ctx).replace(/^TokenMind · /, '')}` : bandLine(next, ctx))
  }

  const eff = efficiency(next.data, ctx)
  if (eff.findings.length && eff.key !== (await read($, warnedKey))) {
    await update($, warnedKey, () => eff.key)
    $.ui.toast(`TokenMind efficiency warning: ${eff.findings.map((f) => f.text).join(' · ')}`)
  }
}

/**
 * With the setting `autoCompact` on: at the handoff threshold, compact the conversation between turns, the call
 * `/compact` makes. The SessionStart `compact` hook then gives the session its task back. Claude Code's figure
 * decides it, no model call; once per rise past the threshold.
 */
async function maybeAutoCompact($: $T): Promise<void> {
  const d = (await read($, snapshot)).data
  const ctx = await read($, context)
  const gate = await read($, compactGate)
  const now = await $.clock.now()
  const decision = autoCompactDecision(d, ctx, gate, now)
  if (decision === 'rearm') await update($, compactGate, () => COMPACT_GATE)
  if (decision !== 'compact' || !d || ctx.percent === null) return
  await update($, compactGate, () => ({ armed: true, retryAt: now + COMPACT_RETRY_MS }))
  const percent = ctx.percent
  // This hook runs while the turn is still ending, and a compaction runs only between turns: so just after it.
  $.clock.after(1000, () => void runCompact($, percent))
}

async function runCompact($: $T, percent: number): Promise<void> {
  try {
    const r = await $.session.compact({ instructions: COMPACT_INSTRUCTIONS })
    const at = await $.clock.now()
    await update($, compactGate, () => ({ armed: false, retryAt: at + COMPACT_COOLDOWN_MS }))
    $.ui.toast(r.skip ? `TokenMind: compaction at ${percent}% was skipped · ${r.skip}` : `TokenMind compacted the conversation at ${percent}% · the task is restored right after`)
  } catch {
    // A turn or dialog was under way: still armed, tried again when the next turn ends.
  }
}

/** The panel's handoff button: prepare a /clear handoff now, or cancel the pending one. The result shows as a toast. */
async function toggleHandoff($: $T): Promise<void> {
  const d = (await read($, snapshot)).data
  if (!d?.session) return
  const pending = d.handoff?.suggested || d.handoff?.checkpoint
  const path = `/api/v1/sessions/${d.session.id}/handoff${pending ? '/cancel' : ''}`
  const r = await call($, 'POST', path, { projectId: d.project.id })
  const body = r?.body as { message?: string; cancelled?: boolean; error?: { message?: string } } | null | undefined
  const text = !r
    ? 'TokenMind: the service did not answer.'
    : r.status !== 200
      ? `TokenMind: ${body?.error?.message ?? `the service answered ${r.status}`}`
      : pending
        ? body?.cancelled ? 'TokenMind: handoff cancelled. /clear now starts an empty session.' : 'TokenMind: no handoff to cancel.'
        : (body?.message ?? 'TokenMind: checkpoint saved.')
  try {
    $.ui.toast(text)
  } catch {
    // no toast on this surface
  }
  await refresh($).catch(() => undefined)
}

async function runCheck($: $T): Promise<DoctorSummary | null> {
  const r = await call($, 'POST', '/api/v1/integration/diagnostics')
  if (!r || r.status !== 200) return null
  const d = summarizeDoctor(r.body as { ranAt?: string; results?: CheckRow[] })
  await update($, doctor, () => d)
  return d
}

let poll: { cancel: () => void } | undefined
let coldTimer: { cancel: () => void } | undefined

/** Once a minute: has the prompt cache expired while the session sat idle? Redraws the band when that changes. */
async function checkCold($: $T): Promise<void> {
  const now = await $.clock.now()
  const isCold = cacheCold(await read($, cache), now)
  if (isCold !== (await read($, cold))) await update($, cold, () => isCold)
}
let logo: Promise<string | null> | undefined

/** Open (or bring forward) the TokenMind panel; it docks beside the chat, where the person can move it. */
async function openPanel($: $T): Promise<boolean> {
  const opened = await $.ui.open({ id: PANE, title: 'TokenMind' })
  await refresh($).catch(() => undefined)
  return opened.isPlaced
}

/** The plugin's logo as base64 PNG bytes, read once from the plugin folder; null when unreadable. */
async function logoPng($: $T): Promise<string | null> {
  logo ??= $.fs
    .read(`${$.plugin.root}/assets/logo-128.png`, { as: 'bytes' })
    .then((r) => (typeof r === 'object' && r !== null && 'base64' in r ? r.base64 : null))
    .catch(() => null)
  return logo
}

/** Start live updates once a person can see the session; safe to call again. */
async function goLive($: $T, surface: string | null): Promise<void> {
  // A widget on the desktop app, opened once per session; elsewhere the band and /tokenmind, so nothing opens unasked.
  if (surface === 'desktop' && !(await read($, widgetOpened))) {
    await update($, widgetOpened, () => true)
    void $.ui.open({ id: PANE, title: 'TokenMind', placement: 'widget' })
  }
  await refresh($).catch(() => undefined)
  if (poll) return
  try {
    poll = $.clock.every(POLL_MS, () => void refresh($).catch(() => undefined))
    coldTimer ??= $.clock.every(60_000, () => void checkCold($).catch(() => undefined))
  } catch {
    // No timer: the panel still refreshes after every turn.
  }
}


// ---------- Secret Shield (ADR 0011) ----------
// The values hidden in this session live in this module's memory only, never in $.state; the service keeps
// them encrypted. A reload forgets them here, and the service gives the same value the same number again.
const shieldTable = new ShieldTable()

async function shieldConfig($: $T): Promise<ShieldSettings> {
  return shieldSettings((await read($, snapshot)).data?.settings.shield)
}

const detectOptions = (s: ShieldSettings, pasted = false): DetectOptions => ({ categories: s.categories, custom: s.customPatterns, pasted: pasted && s.pastedRules })

/** Every 10 s at most: takes the values the service stores for this project (hidden in earlier sessions, or
 * added with `tokenmind secret add`), so they stay hidden here too. */
let shieldSyncedAt: number | null = null
async function syncShield($: $T, force = false): Promise<void> {
  const now = await $.clock.now()
  if (!force && shieldSyncedAt !== null && now - shieldSyncedAt < 10_000) return
  shieldSyncedAt = now
  const cwd = await $.session.cwd()
  const r = await call($, 'GET', `/api/v1/shield/known?cwd=${encodeURIComponent(cwd)}`).catch(() => null)
  const values = r?.status === 200 ? (r.body as { values?: Array<{ n: number; kind: string; category: Find['category']; value: string }> } | null)?.values : undefined
  if (values) shieldTable.sync(values)
}

/** Stores new finds with the service so a command can read them back; without it they stay session-only. */
async function storeFinds($: $T, finds: readonly Find[]): Promise<void> {
  if (finds.length === 0) return
  const r = await call($, 'POST', '/api/v1/shield/register', {
    cwd: await $.session.cwd(),
    claudeSessionId: await $.session.id(),
    values: finds.slice(0, 200).map((f) => ({ value: f.value, kind: f.kind, category: f.category })),
  }).catch(() => null)
  const refs = r?.status === 200 ? (r.body as { refs?: Array<{ n: number }> } | null)?.refs : undefined
  finds.forEach((f, i) => shieldTable.add(f, refs?.[i] ? String(refs[i]!.n) : undefined))
}

async function noteHidden($: $T, finds: readonly Find[], where: string): Promise<void> {
  if (finds.length === 0) return
  await update($, shieldHidden, (c) => addCounts(c, finds))
  $.ui.toast(`🔒 TokenMind Shield hid ${describeCounts(countByCategory(finds))} value${finds.length === 1 ? '' : 's'} ${where} · the model reads a placeholder`)
}

/** Masks one text: finds new values, stores them, then swaps every known value for its placeholder. */
async function shieldOne($: $T, text: string, s: ShieldSettings): Promise<{ text: string; found: Find[] }> {
  await syncShield($).catch(() => undefined)
  const opts = detectOptions(s, true)
  const fresh = newFinds(shieldTable, text, opts)
  await storeFinds($, fresh)
  return { text: shieldText(shieldTable, text, opts).text, found: fresh }
}

const SHIELD_BLOCKED = 'TokenMind Shield could not check this prompt for secrets, so it was not sent. Try again, or set the shield to "send unchecked" in TokenMind settings.'

type ToolNext = (e: ToolCallInput) => Promise<ToolCallResult>

/** Secret Shield on a tool call: refuse a placeholder going out, mask what comes back. */
async function shieldToolCall($: $T, e: ToolCallInput, next: ToolNext): Promise<ToolCallResult> {
  const s = await shieldConfig($)
  if (!s.enabled) return next(e)
    const tool = e.tool as string
    // A placeholder in a write or a command would replace or misuse the real value: refuse, never rewrite.
    await syncShield($).catch(() => undefined)
    const guard = placeholderGuard(tool, e, (kind, ref) => shieldTable.knows(kind, ref))
    if (guard) return { deny: guard }
    const r = await next(e)
    if ('deny' in r && r.deny) {
      const masked = shieldTable.mask(r.deny)
      return masked === r.deny ? r : { deny: masked }
    }
    try {
      await syncShield($).catch(() => undefined)
      const opts = detectOptions(s)
      const fresh = newFinds(shieldTable, resultStrings(r.result).join('\n'), opts)
      await storeFinds($, fresh)
      const found: Find[] = []
      let [result, changed] = shieldDeep(shieldTable, r.result, opts, found)
      // `tokenmind secret get` prints a stored value this session may never have seen: mask with every stored one.
      const command = tool === 'Bash' ? String((e as { command?: unknown }).command ?? '') : ''
      if (/\btokenmind\s+secret\b/.test(command)) {
        const texts = resultStrings(result).slice(0, 20)
        const m = texts.length ? await call($, 'POST', '/api/v1/shield/mask', { cwd: await $.session.cwd(), texts }) : null
        const back = (m?.status === 200 ? (m.body as { texts?: string[] } | null)?.texts : undefined) ?? texts
        const swap = new Map(texts.map((t, i) => [t, back[i] ?? t]))
        result = replaceStrings(result, swap)
        changed ||= texts.some((t, i) => back[i] !== t)
      }
      if (!changed) return r
      await noteHidden($, fresh, `in ${tool} output`)
      // An error's result is text the tool's output schema refuses from a hook: refuse with the masked text.
      if (r.isError || typeof r.result === 'string') return { deny: typeof result === 'string' ? result : JSON.stringify(result) }
      return { result } as typeof r
    } catch {
      return s.onError === 'block' ? { deny: `TokenMind Shield could not check the ${tool} result for secrets, so it is withheld. Ask the person to look at it, or to set the shield to "send unchecked".` } : r
    }
}

let trimmedCount = 0

/** Long Bash output: the model reads the first and last lines; the whole of it is saved to a file it can read. */
async function trimToolResult($: $T, e: ToolCallInput, r: ToolCallResult): Promise<ToolCallResult> {
  if (e.tool !== 'Bash' || ('deny' in r && r.deny) || r.isError) return r
  const s = trimSettings((await read($, snapshot)).data?.settings.toolOutput)
  if (!s.enabled || !trimmable(r.result)) return r
  const out = r.result
  if (out.stdout.length <= s.thresholdChars && out.stderr.length <= s.thresholdChars) return r
  try {
    const dir = outputDir(await $.session.info())
    if (!dir) return r
    const file = `${dir}/bash-${await $.clock.now()}-${++trimmedCount}.txt`
    const stdout = trimText(out.stdout, s, file)
    const stderr = trimText(out.stderr, s, file)
    await $.fs.write(file, out.stderr ? `${out.stdout}\n--- stderr ---\n${out.stderr}` : out.stdout)
    return { ...r, result: { ...out, stdout: stdout?.text ?? out.stdout, stderr: stderr?.text ?? out.stderr } } as ToolCallResult
  } catch {
    // Fail open: the model reads the whole output, as without TokenMind.
    return r
  }
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    poll?.cancel()
    poll = undefined
    await $.command.register({ name: 'tokenmind', description: 'Open the TokenMind panel (no model tokens)' })
    await $.command.register({ name: 'tokenmind-check', description: 'Run every TokenMind health check here (no model tokens)' })
    for (const c of CLI_COMMANDS) {
      await $.command.register({ name: c.name, description: c.description, ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}) })
    }
    // The terminal REPL starts interactive. The desktop app runs the session through the SDK
    // (not interactive, no surface yet) and attaches afterwards: see session.attach.
    const surfaces = await $.session.surfaces().catch(() => [] as readonly string[])
    if (e.isInteractive || surfaces.length > 0) await goLive($, e.surface ?? surfaces[0] ?? null)
    return started
  })

  on('session.attach', async ($, e, next) => {
    const attached = await next(e)
    await goLive($, e.surface)
    return attached
  })

  on('session.measure', async ($, e, next) => {
    const reading = await readContext($).catch(async () => contextFromUsage(e, await $.clock.now()))
    await update($, context, () => reading)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    await refresh($).catch(() => undefined)
    // The main conversation only: a subagent's turn ending is not a boundary of this session.
    if (!e.agentId) await maybeAutoCompact($).catch(() => undefined)
    return done
  })


  // ---------- Secret Shield: what the model reads, never what runs ----------
  on('prompt.submit', async ($, e, next) => {
    const s = await shieldConfig($)
    if (!s.enabled || e.command) return next(e)
    let masked: { text: string; found: Find[] }
    try {
      masked = await shieldOne($, e.text, s)
    } catch {
      return s.onError === 'block' ? { drop: SHIELD_BLOCKED } : next(e)
    }
    if (masked.text === e.text) return next(e)
    await noteHidden($, masked.found, 'in your prompt')
    return next({ ...e, text: masked.text })
  })

  on('prompt.attachment', async ($, e, next) => {
    const s = await shieldConfig($)
    if (!s.enabled || typeof e.text !== 'string' || e.text === '') return next(e)
    try {
      const masked = await shieldOne($, e.text, s)
      if (masked.text === e.text) return next(e)
      await noteHidden($, masked.found, 'in an attached file or context')
      return next({ ...e, text: masked.text })
    } catch {
      return s.onError === 'block' ? { text: null } : next(e)
    }
  })

  // Shield first, so a shortened output and the file that keeps all of it hold masked text only.
  on('tool.call', async ($, e, next) => trimToolResult($, e, await shieldToolCall($, e, next)))

  // /tokenmind opens the panel and brings back a band hidden in this session
  // /tokenmind opens the panel and brings back a band hidden in this session
  on('command.run', { command: 'tokenmind' }, async ($) => {
    const wasHidden = await read($, bandHidden)
    if (wasHidden) await update($, bandHidden, () => false)
    const placed = await openPanel($)
    const text = placed ? 'TokenMind panel opened.' : bandLine(await read($, snapshot), await read($, context))
    return { text: wasHidden ? `${text} The band above the prompt is shown again.` : text, isTextDisplayOnly: true }
  })

  on('command.run', { command: 'tokenmind-status' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-status'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-context' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-context'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-sessions' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-sessions'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-logs' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-logs'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-memory' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-memory'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-checkpoint' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-checkpoint'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-handoff' }, async ($, e) => {
    const text = await runCli($, cliCommand('tokenmind-handoff'), e.args)
    await refresh($).catch(() => undefined)
    return { text, isTextDisplayOnly: true }
  })
  on('command.run', { command: 'tokenmind-continuation' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-continuation'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-ledger' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-ledger'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-floor' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-floor'), e.args), isTextDisplayOnly: true }))
  on('command.run', { command: 'tokenmind-dashboard' }, async ($, e) => ({ text: await runCli($, cliCommand('tokenmind-dashboard'), e.args), isTextDisplayOnly: true }))

  on('command.run', { command: 'tokenmind-check' }, async ($) => {
    const d = await runCheck($)
    return {
      text: d ? doctorText(d) : 'TokenMind check: the TokenMind service is not running. Start it with `tokenmind daemon start`.',
      isTextDisplayOnly: true,
    }
  })

  // ---- the check result, drawn as a card where the command's output row sits
  on('ui.render', { component: 'CommandOutput', props: { command: 'tokenmind-check' } }, async ($, e, next) => {
    const parsed = parseDoctorText(e.props.text)
    if (!parsed) return next(e)
    const ui = $.ui.resolve(e)
    const { Box, Text } = ui
    const png = e.surface === 'desktop' ? await logoPng($) : null
    const tone = { pass: 'success', warn: 'warning', fail: 'error', skip: 'subtle' } as const
    const ran = parsed.pass + parsed.warn + parsed.fail
    return (
      <Box flexDirection="column" borderStyle="round" borderColor="subtle" paddingX={1}>
        <Box gap={1} alignItems="center">
          {png && 'Image' in ui ? <ui.Image source={{ png }} columns={4} rows={2} alt=" " /> : <Text color="claude">◆</Text>}
          <Text bold color={BRAND}>TokenMind</Text>
          <Text bold>Check</Text>
          <Text dimColor>v{VERSION}</Text>
        </Box>
        {parsed.rows.map((r) => (
          <Box flexDirection="column">
            <Box justifyContent="space-between">
              <Text wrap="truncate-end">{r.text}</Text>
              <Text color={tone[r.status]}> {r.status.toUpperCase()}</Text>
            </Box>
            {r.fix ? <Text dimColor>  fix: {r.fix}</Text> : null}
          </Box>
        ))}
        <Box justifyContent="space-between" marginTop={1}>
          <Text dimColor>Additional model tokens: 0</Text>
          <Text color={parsed.fail ? 'error' : parsed.warn ? 'warning' : 'success'}>
            {parsed.pass}/{ran} pass · {parsed.skip} skip (later phases)
          </Text>
        </Box>
        <Text dimColor>TokenMind · {CREDIT}</Text>
      </Box>
    )
  })

  // ---- the prompt cache: when the main conversation's last request went out, and for how long the cache keeps it
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)
    const at = await $.clock.now()
    const r = yield* next(e)
    try {
      const c = cacheAfter(at, r.usage, await read($, cache))
      await update($, cache, () => c)
      if (await read($, cold)) await update($, cold, () => false)
    } catch {
      // Only the hint is lost.
    }
    return r
  })

  // ---- the band above the prompt: one line, plus the warning when there is one
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || (await read($, bandHidden))) return next(e)
    const snap = await read($, snapshot)
    if (snap.daemon === 'unknown') return next(e)
    const ctx = await read($, context)
    const eff = efficiency(snap.data, ctx)
    const c = (await read($, cold)) ? await read($, cache) : null
    const coldText = c ? coldLine(c, await $.clock.now(), snap.daemon === 'ok' && !!snap.data?.session) : null
    const { Box, Text, Button } = $.ui.resolve(e)
    return (
      <Box justifyContent="space-between">
        <Box>
          <Text color={snap.daemon === 'ok' ? contextTone(ctx, snap.data) : 'warning'}>● </Text>
          <Text dimColor>{bandLine(snap, ctx)}</Text>
          {coldText ? <Text color="warning">  ⏸ {coldText}</Text> : eff.findings.length ? <Text color="warning">  ⚠ {eff.findings[0]!.text}</Text> : null}
        </Box>
        <Box gap={2}>
          <Button key="tm-open" plain label="panel" onPress={() => void openPanel($)} />
          <Button key="tm-hide" plain label="hide" onPress={() => update($, bandHidden, () => true)} />
        </Box>
      </Box>
    )
  })

  // ---- the desktop app's right-click menu: one row that opens the panel
  on('ui.render', { component: 'ContextMenu' }, ($, e) => {
    const { Button, Text } = $.ui.resolve(e)
    return (
      <Button key="tm-open-menu" onPress={() => void openPanel($)}>
        Open TokenMind panel <Text dimColor>context, memory, checks</Text>
      </Button>
    )
  })

  // ---- the panel: a glance as a widget, the full view docked. Plain rows, a label on the left and its
  // value on the right, sections set apart by space, as Claude Code's own Context panel draws them.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Progress, Button } = ui
    const png = e.surface === 'desktop' ? await logoPng($) : null
    const snap = await read($, snapshot)
    const ctx = await read($, context)
    const d = snap.data
    const tone = contextTone(ctx, d)
    const handoff = d?.settings.handoffThreshold ?? null
    const eff = efficiency(d, ctx)
    const status = snap.daemon === 'ok' ? 'Monitoring' : snap.daemon === 'down' ? 'Disconnected' : 'Waiting'
    const row = (label: string, value: string, color?: string) => (
      <Box justifyContent="space-between">
        <Text dimColor>{label}</Text>
        <Text color={color}>{value}</Text>
      </Box>
    )
    const used = ctx.percent === null ? 'Context unknown' : `${ctx.percent}% used`
    const ofWindow = ctx.tokens !== null && ctx.window ? `${compactTokens(ctx.tokens)} / ${compactTokens(ctx.window)}` : ''

    const header = (
      <Box flexDirection="column">
        <Box justifyContent="space-between" alignItems="center">
          <Box gap={1} alignItems="center">
            {png && 'Image' in ui ? <ui.Image source={{ png }} columns={4} rows={2} alt=" " /> : <Text color={BRAND}>◆</Text>}
            <Text bold>TokenMind</Text>
            <Text dimColor>v{VERSION}</Text>
          </Box>
          <Text color={snap.daemon === 'ok' ? 'success' : 'warning'}>● {status}</Text>
        </Box>
        <Text dimColor>
          {d ? `${d.project.displayName} · ${d.session ? `Session #${d.session.sequence}` : 'No session yet'}` : snap.detail}
        </Text>
      </Box>
    )

    const meter = (
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Text bold color={ctx.percent === null ? 'subtle' : undefined}>{used}</Text>
          <Text dimColor>{ofWindow}</Text>
        </Box>
        {ctx.percent === null ? (
          <Text dimColor>Appears after Claude's first reply.</Text>
        ) : ctx.parts.length && ctx.window ? (
          <Box height={1} width="100%" backgroundColor="subtle">
            {ctx.parts.map((p) => (
              <Box height={1} width={`${Math.max(1, Math.round((p.tokens / ctx.window!) * 100))}%`} backgroundColor={p.color} />
            ))}
          </Box>
        ) : (
          <Progress label="Context" value={Math.min(ctx.percent, 100)} max={100} valueText={contextLabel(ctx, handoff)} color={tone} />
        )}
        {d && ctx.percent !== null ? (() => {
          const line = handoffLine(d, ctx)
          return line.tone ? <Text color={line.tone}>{line.text}</Text> : <Text dimColor>{line.text}</Text>
        })() : null}
      </Box>
    )

    const warning = eff.findings.length ? (
      <Box flexDirection="column">
        {eff.findings.map((f) => (
          <Text color="warning">⚠ {f.text}</Text>
        ))}
        {eff.advice ? <Text dimColor>{eff.advice}</Text> : null}
      </Box>
    ) : snap.daemon !== 'ok' ? (
      <Text color="warning">● {snap.detail}</Text>
    ) : null

    const glance = (
      <Box flexDirection="column" gap={1}>
        {header}
        {meter}
        {warning}
      </Box>
    )
    if (e.props.placement === 'widget') {
      return (
        <Box flexDirection="column" gap={1}>
          {glance}
          <Text dimColor>{CREDIT}</Text>
        </Box>
      )
    }

    const check = await read($, doctor)
    const hidden = await read($, bandHidden)
    const items = startupChecklist(snap, ctx)
    const section = (title: string) => <Text bold>{title}</Text>
    return (
      <Box flexDirection="column" gap={1}>
        {glance}

        {ctx.parts.length ? (
          <Box flexDirection="column">
            {ctx.parts.slice(0, 6).map((p) => (
              <Box justifyContent="space-between">
                <Box gap={1}>
                  <Text color={p.color}>■</Text>
                  <Text>{p.name}</Text>
                </Box>
                <Box gap={2}>
                  <Text dimColor>{compactTokens(p.tokens)}</Text>
                  <Text>{shareOf(p.tokens, ctx.window)}</Text>
                </Box>
              </Box>
            ))}
          </Box>
        ) : null}

        <Box flexDirection="column">
          {section('Session')}
          {row('Events recorded', d?.session ? String(d.session.eventCount) : '–')}
          {row('Tool calls', d?.efficiency ? `${d.efficiency.toolCalls}${d.efficiency.failures ? ` · ${d.efficiency.failures} failed` : ''}` : '–', d?.efficiency?.failures ? 'warning' : undefined)}
          {row('Prompts', d?.efficiency ? String(d.efficiency.prompts) : '–')}
          {ctx.costUsd === null ? null : row('Cost (estimate)', `~$${ctx.costUsd.toFixed(2)}`)}
          {row('Memory', d ? `${d.memory.total} stored · ${memoryInjected(d.memory)}` : '–')}
          {row('Secret Shield', shieldRow(shieldSettings(d?.settings.shield), await read($, shieldHidden)))}
          {row('Handoff', d ? handoffState(d) : '–', d?.handoff?.suggested ? 'warning' : undefined)}
          {d?.session && d.handoff ? (
            <Box>
              <Button
                key="tm-handoff"
                label={d.handoff.suggested || d.handoff.checkpoint ? 'Cancel handoff' : 'Prepare /clear handoff'}
                onPress={() => void toggleHandoff($)}
              />
            </Box>
          ) : null}
        </Box>

        <Box flexDirection="column">
          {section('Startup')}
          {items.map((it) => (
            <Text color={it.ok === true ? undefined : it.ok === false ? 'error' : 'subtle'}>
              <Text color={it.ok === true ? 'success' : it.ok === false ? 'error' : 'subtle'}>{it.ok === true ? '✓' : it.ok === false ? '✗' : '–'}</Text> {it.text}
            </Text>
          ))}
        </Box>

        <Box flexDirection="column">
          <Box justifyContent="space-between" alignItems="center">
            {section('Checks')}
            <Button key="tm-run-check" label="Run checks" onPress={() => void runCheck($)} />
          </Box>
          {check ? (
            <Text color={check.fail ? 'error' : check.warn ? 'warning' : 'success'}>
              {check.pass} pass · {check.warn} warn · {check.fail} fail · {check.skip} skip (later phases)
            </Text>
          ) : (
            <Text dimColor>Not run yet. /tokenmind-check shows every check.</Text>
          )}
        </Box>

        {hidden ? (
          <Box justifyContent="space-between" alignItems="center">
            <Text dimColor>The band above the prompt is hidden in this session.</Text>
            <Button key="tm-show-band" label="Show band" onPress={() => void update($, bandHidden, () => false)} />
          </Box>
        ) : null}

        <Box justifyContent="space-between" flexWrap="wrap">
          <Text dimColor>TokenMind {VERSION} · {CREDIT}</Text>
          <Text dimColor>local-first · 0 model tokens</Text>
        </Box>
      </Box>
    )
  })
}
