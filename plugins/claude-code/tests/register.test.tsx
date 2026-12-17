import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionContextBreakdown } from 'claude-code'

// Hooks registered here stand for the engine and the outside world: no real files, network or daemon.
const TOKEN = 'a'.repeat(64)
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const SESSION = {
  project: { id: 'p1', displayName: 'crm' },
  session: { id: 's1', sequence: 3, state: 'ACTIVE', startSource: 'startup', eventCount: 42, lastEventAt: '2026-12-13T10:00:00.000Z', matchedBy: 'session_id' },
  memory: { total: 5, pinned: 1, injectedTokens: 0 },
  settings: { prepareThreshold: 70, handoffThreshold: 80, autoHandoff: false },
  handoff: { state: 'ACTIVE', checkpoint: null as { id: string; createdAt: string } | null, suggested: false, restoredFrom: null as { id: string; createdAt: string } | null, compactionRestores: 0 },
  efficiency: { toolCalls: 12, failures: 0, prompts: 4, repeatedReads: [] as Array<{ file: string; count: number }> },
}

type World = { compacts?: Array<string | undefined>; compactAnswer?: 'ok' | 'busy' | 'skip'; daemon: 'up' | 'down'; session?: typeof SESSION; percent?: number; fetched: string[]; doctor?: unknown; opened?: string[]; surfaces?: Array<'desktop' | 'terminal'>; noCli?: boolean; pathCli?: boolean; posted?: Array<Record<string, unknown>>; handoffPosts?: Array<{ url: string; body: unknown }>; handoffAnswer?: { message?: string } | null; toasts?: string[]; breakdown?: SessionContextBreakdown; costUsd?: number; ran?: Array<{ argv: readonly string[]; env?: Record<string, string> }>; registered?: Array<{ cwd: string; values: Array<{ value: string; kind: string; category: string }> }>; stored?: string[]; known?: Array<{ n: number; kind: string; category: string; value: string }> }

function world(on: On, w: World) {
  mock.env(on, { HOME: '/Users/me' })
  const clock = mock.clock(on)
  on('session.compact', (_, e) => {
    if (w.compactAnswer === 'busy') throw new Error('a turn is running')
    w.compacts?.push(e.instructions)
    return w.compactAnswer === 'skip' ? { skip: 'blocked by a hook' } : { messages: [{ role: 'user' as const, text: 'Summary of the conversation.', toolUses: [] }] }
  })
  on('session.machine', () => ({ value: { sysname: 'Darwin', release: '24.0.0', machine: 'arm64', packageManagers: [], runtimes: ['node'] } }))
  on('session.cwd', () => ({ value: '/w/crm' }))
  on('session.id', () => ({ value: 'cc-1' }))
  on('session.usage', (_, e) => {
    const context = { window: 1_000_000, ...(w.percent === undefined ? {} : { percent: w.percent, tokens: w.percent * 10_000 }) }
    return { value: { startedAt: 0, context: e?.breakdown && w.breakdown ? { ...context, breakdown: w.breakdown } : context, rateLimits: [], ...(w.costUsd === undefined ? {} : { cost: { usd: w.costUsd } }) } }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', (_, e) => {
    w.opened?.push(e.placement ?? 'dock')
    return { value: { isPlaced: true } }
  })
  on('process.run', (_, e) => {
    if (e.argv[0] === 'tokenmind' && !w.pathCli) throw new Error('spawn tokenmind ENOENT')
    w.ran?.push({ argv: e.argv, env: e.init?.env })
    return { value: { exitCode: 0, stdout: `ran ${e.argv.slice(2).join(' ')}\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('session.surfaces', () => ({ value: w.surfaces ?? [] }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.complete', () => ({ text: '' }))
  on('fs.read', (_, e) => {
    if (e.path.endsWith('/assets/logo-128.png')) return { value: { base64: PNG_1PX } }
    if (w.daemon === 'down') throw new Error('ENOENT')
    if (e.path === '/Users/me/Library/Application Support/TokenMind/daemon.json') return { value: JSON.stringify({ host: '127.0.0.1', port: 47821, ...(w.noCli ? {} : { cliPath: '/opt/tokenmind/apps/cli/src/main.ts' }) }) }
    if (e.path === '/Users/me/Library/Application Support/TokenMind/auth-token') return { value: TOKEN }
    throw new Error(`unexpected read ${e.path}`)
  })
  on('http.fetch', (_, e) => {
    if (e.url.startsWith('http://127.0.0.1:47821/api/v1/sessions/s1/handoff')) {
      w.handoffPosts?.push({ url: e.url, body: JSON.parse(String(e.init?.body ?? '{}')) })
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ checkpointId: 'ck1', state: 'WAITING_SAFE_BOUNDARY', message: 'TokenMind: checkpoint saved. Run /clear in this session.', cancelled: true }) } }
    }
    if (e.url === 'http://127.0.0.1:47821/api/v1/telemetry/context') {
      w.posted?.push(JSON.parse(String(e.init?.body ?? '{}')))
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ recorded: true, known: true, handoff: w.handoffAnswer ?? null }) } }
    }
    if (e.url === 'http://127.0.0.1:47821/api/v1/shield/register') {
      const body = JSON.parse(String(e.init?.body ?? '{}')) as { cwd: string; values: Array<{ value: string; kind: string; category: string }> }
      w.registered?.push(body)
      const stored = (w.stored ??= [])
      const refs = body.values.map((v) => {
        if (!stored.includes(v.value)) stored.push(v.value)
        return { n: stored.indexOf(v.value) + 1, kind: v.kind, isNew: true }
      })
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ projectId: 'p1', refs }) } }
    }
    if (e.url.startsWith('http://127.0.0.1:47821/api/v1/shield/known?') && w.known) {
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ projectId: 'p1', values: w.known }) } }
    }
    if (e.url === 'http://127.0.0.1:47821/api/v1/shield/mask') {
      const body = JSON.parse(String(e.init?.body ?? '{}')) as { texts: string[] }
      const texts = body.texts.map((t) => (w.stored ?? []).reduce((acc, v, i) => acc.split(v).join(`⟦secret:stored#${i + 1}⟧`), t))
      return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ texts, hidden: 0 }) } }
    }
    w.fetched.push(e.url)
    if (e.init?.headers?.authorization !== `Bearer ${TOKEN}`) return { value: { status: 401, ok: false, headers: {}, text: '{}' } }
    if (e.url.startsWith('http://127.0.0.1:47821/api/v1/ui/session?')) return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(w.session ?? SESSION) } }
    if (e.url === 'http://127.0.0.1:47821/api/v1/integration/diagnostics') return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(w.doctor) } }
    return { value: { status: 404, ok: false, headers: {}, text: '{}' } }
  })
  return clock
}

const BAND_PROPS = { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 3, bodyColumns: 100, scroll: { offset: 0, bodyRows: 3 }, view: {} }
const PANE = { plugin: 'tokenmind', component: 'Pane', requestId: 'tokenmind' } as const
const paneProps = (placement: 'dock' | 'widget') => ({ title: 'TokenMind', isFocused: false, bodyColumns: 48, placement, scroll: { offset: 0, bodyRows: 30 }, view: {} })

test('the panel shows real project, session, context and memory figures on every surface', async ($, on) => {
  const w: World = { daemon: 'up', percent: 12, fetched: [] }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  expect(w.fetched[0]).toContain('cwd=%2Fw%2Fcrm')
  expect(w.fetched[0]).toContain('claudeSessionId=cc-1')

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface, props: paneProps('dock') })
    expect((await ui.find({ type: 'Text', text: /Session #3$/ }))?.text).toMatch(/Session #3$/)
    expect(await ui.find({ type: 'Text', text: /^12% used$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Checkpoint at 70% · task restored after compaction$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Handoff$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^Watching · restores after compaction$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^5 stored · none injected$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Memory restore: none injected/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /⚠/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('the widget is the glance alone', async ($, on) => {
  world(on, { daemon: 'up', percent: 12, fetched: [] })
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps('widget') })
  expect(await ui.find({ type: 'Text', text: /^12% used$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Startup$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^Session$/ })).toBeUndefined()
  await ui.unmount()
})

test('before the first reply the context is unknown, never a made-up number', async ($, on) => {
  world(on, { daemon: 'up', fetched: [] })
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect(await ui.find({ type: 'Text', text: /^Context unknown$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /% used/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /waiting for the first reply/ })).toBeDefined()
  await ui.unmount()
})

test('a stopped daemon reads as disconnected and nothing else is claimed', async ($, on) => {
  world(on, { daemon: 'down', percent: 30, fetched: [] })
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect(await ui.find({ type: 'Text', text: /^● Disconnected$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /tokenmind daemon start/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Memory:/ })).toBeUndefined()
  await ui.unmount()
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'terminal', props: BAND_PROPS })
  expect(await band.find({ type: 'Text', text: /TokenMind · disconnected/ })).toBeDefined()
  await band.unmount()
})

test('repeated reads and failures raise the efficiency warning from recorded events', async ($, on) => {
  const session = { ...SESSION, efficiency: { toolCalls: 30, failures: 4, prompts: 6, repeatedReads: [{ file: '/w/crm/src/auth/login.ts', count: 5 }] } }
  world(on, { daemon: 'up', percent: 75, session, fetched: [] })
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect(await ui.find({ type: 'Text', text: /^⚠ …\/auth\/login.ts read 5 times unchanged/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /4 failed tool calls/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Context at 75%, past the 70% prepare threshold/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Reuse what was already read/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^30 · 4 failed$/ })).toBeDefined()
  await ui.unmount()
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'desktop', props: BAND_PROPS })
  expect(await band.find({ type: 'Text', text: /⚠ …\/auth\/login.ts read 5 times/ })).toBeDefined()
  await band.press({ key: 'tm-hide' })
  expect(await band.find({ type: 'Text', text: /TokenMind ·/ })).toBeUndefined()
  await band.unmount()
})

test('the check command shows honest counts, to the person only, and draws as a card', async ($, on) => {
  const doctor = {
    ranAt: '2026-12-13T10:00:00.000Z',
    results: [
      { id: 'daemon', title: 'Daemon', status: 'pass', message: 'running' },
      { id: 'plugin.installed', title: 'Plugin installed', status: 'warn', message: 'not installed', fix: 'See README' },
      { id: 'checkpoint.engine', title: 'Checkpoint engine', status: 'skip', message: 'Checkpoints arrive in Phase 5' },
    ],
  }
  world(on, { daemon: 'up', fetched: [], doctor })
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const out = await $.command.run({ command: 'tokenmind-check', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  expect(out.isTextDisplayOnly).toBe(true)
  expect(out.text?.split('\n')[0]).toBe('TokenMind check · 1 pass · 1 warn · 0 fail · 1 skip (later phases) · 0 model tokens')

  for (const surface of ['terminal', 'desktop'] as const) {
    const card = await $.ui.mount({ plugin: 'tokenmind', component: 'CommandOutput', surface, props: { command: 'tokenmind-check', args: '', text: out.text ?? '', isErrored: false } })
    expect(await card.find({ type: 'Text', text: /^Plugin installed: not installed$/ })).toBeDefined()
    expect(await card.find({ type: 'Text', text: /fix: See README/ })).toBeDefined()
    expect(await card.find({ type: 'Text', text: /^1\/2 pass · 1 skip \(later phases\)$/ })).toBeDefined()
    expect(await card.find({ type: 'Text', text: /Additional model tokens: 0/ })).toBeDefined()
    await card.unmount()
  }
})

test('the desktop app: an SDK start draws nothing until the app attaches, then goes live once', async ($, on) => {
  const w: World = { daemon: 'up', percent: 12, fetched: [], opened: [] }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: null, isInteractive: false })
  expect(w.fetched).toEqual([])
  expect(w.opened).toEqual([])

  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(w.fetched.length).toBe(1)
  expect(w.opened).toEqual(['widget'])
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'desktop', props: BAND_PROPS })
  expect(await band.find({ type: 'Text', text: /TokenMind · crm · #3 · ctx 12% \/ 80%/ })).toBeDefined()
  await band.unmount()

  // A reconnect refreshes but does not open the widget again.
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(w.opened).toEqual(['widget'])
})

test('a reload with the desktop app already attached goes live at once', async ($, on) => {
  const w: World = { daemon: 'up', fetched: [], opened: [], surfaces: ['desktop'] }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: null, isInteractive: false })
  expect(w.fetched.length).toBe(1)
  expect(w.opened).toEqual(['widget'])
})

const RUN = { args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } } as const

test('CLI commands run the recorded TokenMind CLI for this folder, shown to the person only', async ($, on) => {
  const w: World = { daemon: 'up', fetched: [], ran: [] }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const status = await $.command.run({ ...RUN, command: 'tokenmind-status' })
  expect(status).toMatchObject({ text: 'ran status', isTextDisplayOnly: true })
  expect(w.ran?.[0]).toEqual({ argv: ['node', '/opt/tokenmind/apps/cli/src/main.ts', 'status'], env: { TOKENMIND_PROJECT_DIR: '/w/crm', TOKENMIND_CLAUDE_SESSION_ID: 'cc-1' } })

  const mem = await $.command.run({ ...RUN, command: 'tokenmind-memory', args: '  auth flow ; rm -rf / ' })
  expect(mem.text).toBe('ran memory search auth flow ; rm -rf /')
  expect(w.ran?.[1]?.argv.slice(2)).toEqual(['memory', 'search', 'auth flow ; rm -rf /'])

  expect((await $.command.run({ ...RUN, command: 'tokenmind-memory', args: '   ' })).text).toBe('Usage: /tokenmind-memory <words to search>')
  expect(w.ran?.length).toBe(2)

  await $.command.run({ ...RUN, command: 'tokenmind-handoff' })
  await $.command.run({ ...RUN, command: 'tokenmind-handoff', args: ' cancel ' })
  await $.command.run({ ...RUN, command: 'tokenmind-checkpoint' })
  await $.command.run({ ...RUN, command: 'tokenmind-continuation' })
  expect(w.ran?.slice(2).map((r) => r.argv.slice(2))).toEqual([['handoff'], ['handoff', 'cancel'], ['checkpoint'], ['continuation']])
  expect((await $.command.run({ ...RUN, command: 'tokenmind-handoff', args: 'now please' })).text).toBe('Usage: /tokenmind-handoff [cancel]')
  expect(w.ran?.length).toBe(6)
})

test('the panel button prepares a /clear handoff for this session, then offers to cancel it', async ($, on) => {
  const handoffPosts: Array<{ url: string; body: unknown }> = []
  const w: World = { daemon: 'up', percent: 40, fetched: [], posted: [], handoffPosts }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect((await pane.find({ key: 'tm-handoff' }))?.props.label).toBe('Prepare /clear handoff')
  await pane.press({ key: 'tm-handoff' })
  expect(handoffPosts).toEqual([{ url: 'http://127.0.0.1:47821/api/v1/sessions/s1/handoff', body: { projectId: 'p1' } }])
  await pane.unmount()

  w.session = { ...SESSION, handoff: { state: 'WAITING_SAFE_BOUNDARY', checkpoint: { id: 'ck1', createdAt: '2026-12-13T10:00:00.000Z' }, suggested: true, restoredFrom: null, compactionRestores: 0 } }
  await $.command.run({ ...RUN, command: 'tokenmind' })
  const again = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect((await again.find({ key: 'tm-handoff' }))?.props.label).toBe('Cancel handoff')
  await again.press({ key: 'tm-handoff' })
  expect(handoffPosts[1]?.url).toBe('http://127.0.0.1:47821/api/v1/sessions/s1/handoff/cancel')
})

test('without a recorded CLI the commands say how to fix it and run nothing', async ($, on) => {
  const w: World = { daemon: 'up', fetched: [], ran: [], noCli: true }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  expect((await $.command.run({ ...RUN, command: 'tokenmind-sessions' })).text).toMatch(/not installed\. Install it once with `npm install -g tokenmind`/)
  expect(w.ran).toEqual([])
})

test('the logo draws as a picture on the desktop and a mark elsewhere, with the credit', async ($, on) => {
  world(on, { daemon: 'up', percent: 12, fetched: [] })
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  for (const placement of ['dock', 'widget'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps(placement) })
    expect(await ui.find({ type: 'Image' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Developed by Avneesh/ })).toBeDefined()
    await ui.unmount()
  }
  const term = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect(await term.find({ type: 'Image' })).toBeUndefined()
  expect(await term.find({ type: 'Text', text: /^◆$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /^TokenMind \d+\.\d+\.\d+ · Developed by Avneesh$/ })).toBeDefined()
  await term.unmount()
})

test('a hidden band comes back from the panel button or from /tokenmind', async ($, on) => {
  world(on, { daemon: 'up', percent: 12, fetched: [], opened: [] })
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'desktop', props: BAND_PROPS })
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps('dock') })
  expect(await pane.find({ key: 'tm-show-band' })).toBeUndefined()
  await band.press({ key: 'tm-hide' })
  expect(await band.find({ type: 'Text', text: /TokenMind ·/ })).toBeUndefined()
  expect(await pane.find({ type: 'Text', text: /band above the prompt is hidden/ })).toBeDefined()
  await pane.press({ key: 'tm-show-band' })
  expect(await band.find({ type: 'Text', text: /TokenMind ·/ })).toBeDefined()
  expect(await pane.find({ key: 'tm-show-band' })).toBeUndefined()

  await band.press({ key: 'tm-hide' })
  const out = await $.command.run({ ...RUN, command: 'tokenmind' })
  expect(out.text).toMatch(/The band above the prompt is shown again\.$/)
  expect(await band.find({ type: 'Text', text: /TokenMind ·/ })).toBeDefined()
  expect((await $.command.run({ ...RUN, command: 'tokenmind' })).text).not.toMatch(/shown again/)
  await pane.unmount()
  await band.unmount()
})

test('the band and the right-click menu each open the panel', async ($, on) => {
  const w: World = { daemon: 'up', percent: 12, fetched: [], opened: [] }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  w.opened!.length = 0
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'desktop', props: BAND_PROPS })
  await band.press({ key: 'tm-open' })
  expect(w.opened).toEqual(['dock'])
  await band.unmount()
  const menu = await $.ui.mount({ plugin: 'tokenmind', component: 'ContextMenu', surface: 'desktop', props: {} })
  expect(await menu.find({ type: 'Text', text: /context, memory, checks/ })).toBeDefined()
  await menu.press({ key: 'tm-open-menu' })
  expect(w.opened).toEqual(['dock', 'dock'])
  await menu.unmount()
})

test('context is measured as Claude Code\'s own panel measures it: the auto-compact window, by category', async ($, on) => {
  const cat = (id: string, name: string, tokens: number, color: string, kind = 'used') => ({ id, name, tokens, color, kind, isDeferred: kind === 'deferred' })
  const breakdown = {
    totalTokens: 202_900, maxTokens: 400_000, rawMaxTokens: 400_000, percentage: 51, autocompactSource: 'model',
    categories: [
      cat('messages', 'Messages', 140_800, 'permission'),
      cat('mcp_tools', 'MCP tools', 19_800, 'warning'),
      cat('system_prompt', 'System prompt', 10_300, 'promptBorder'),
      cat('free_space', 'Free space', 164_100, 'inactive', 'free'),
      cat('mcp_tools_deferred', 'MCP tools (deferred)', 195_500, 'inactive', 'deferred'),
    ],
    gridRows: [], model: 'm', memoryFiles: [], mcpTools: [], agents: [], isAutoCompactEnabled: true, apiUsage: null,
  }
  // the status line says 20% of a 1M model window; the breakdown, as the app shows, 51% of 400K
  world(on, { daemon: 'up', percent: 20, fetched: [], breakdown: breakdown as unknown as SessionContextBreakdown, costUsd: 57.26 })
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps('dock') })
  expect(await ui.find({ type: 'Text', text: /^51% used$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^202\.9K \/ 400K$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Checkpoint at 70% of the auto-compact window · task restored after compaction$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Messages$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^140\.8K$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^35\.2%$/ })).toBeDefined()
  // free space and deferred tools are not parts of what is used
  expect(await ui.find({ type: 'Text', text: /^Free space$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /deferred/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^~\$57\.26$/ })).toBeDefined()
  await ui.unmount()
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'desktop', props: BAND_PROPS })
  expect(await band.find({ type: 'Text', text: /ctx 51% \/ 80%/ })).toBeDefined()
  await band.unmount()
})

test('with nothing recorded, the commands use the npm package\'s tokenmind command on PATH', async ($, on) => {
  const w: World = { daemon: 'up', fetched: [], ran: [], noCli: true, pathCli: true }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const out = await $.command.run({ ...RUN, command: 'tokenmind-sessions' })
  expect(out.isTextDisplayOnly).toBe(true)
  expect(w.ran?.[0]?.argv).toEqual(['tokenmind', 'sessions'])
  expect(w.ran?.[0]?.env).toEqual({ TOKENMIND_PROJECT_DIR: '/w/crm', TOKENMIND_CLAUDE_SESSION_ID: 'cc-1' })
})

test('sends the context figure to the service, toasts its /clear suggestion, and shows the handoff in band and panel', async ($, on) => {
  const toasts: string[] = []
  const w: World = {
    daemon: 'up', percent: 84, fetched: [], posted: [],
    handoffAnswer: { message: 'TokenMind: context at 84% (handoff at 80%). A checkpoint of this task is saved. Run /clear to continue in a fresh context.' },
    session: { ...SESSION, handoff: { state: 'WAITING_SAFE_BOUNDARY', checkpoint: { id: 'ck1', createdAt: '2026-12-13T10:00:00.000Z' }, suggested: true, restoredFrom: null, compactionRestores: 0 } },
  }
  world(on, w)
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text ?? e))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  expect(w.posted?.[0]).toMatchObject({ claudeSessionId: 'cc-1', percent: 84, measuredAgainst: 'model' })
  expect(toasts.some((t) => t.includes('Run /clear to continue in a fresh context'))).toBe(true)

  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'terminal', props: BAND_PROPS })
  expect(await band.find({ type: 'Text', text: /⚠ Checkpoint saved · restored after compaction, or run \/clear for a fresh context/ })).toBeDefined()
  await band.unmount()
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect(await pane.find({ type: 'Text', text: /^Checkpoint saved at \d\d:\d\d · restored after compaction, or \/clear for a fresh context$/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^Checkpoint saved · restores after compaction$/ })).toBeDefined()
})

const TURN = { turnId: 't1', answer: 'done', durationMs: 10, isAborted: false, reason: 'answer' } as const

test('with auto compact on, the conversation is compacted once when a turn ends past the threshold, then re-armed below it', async ($, on) => {
  const toasts: string[] = []
  const w: World = { daemon: 'up', percent: 84, fetched: [], compacts: [], session: { ...SESSION, settings: { ...SESSION.settings, autoCompact: true } as typeof SESSION.settings } }
  const clock = world(on, w)
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text ?? e))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  await $.turn.complete({ ...TURN, agentId: 'sub-1' })
  await clock.advance(2000)
  expect(w.compacts).toEqual([])

  await $.turn.complete(TURN)
  expect(w.compacts).toEqual([])
  await clock.advance(1500)
  expect(w.compacts).toHaveLength(1)
  expect(w.compacts![0]).toMatch(/^Keep the current task/)
  expect(toasts).toContain('TokenMind compacted the conversation at 84% · the task is restored right after')

  // Still high after it: no second compaction until the context has fallen below the prepare threshold.
  await clock.advance(10 * 60_000)
  await $.turn.complete(TURN)
  await clock.advance(1500)
  expect(w.compacts).toHaveLength(1)
  w.percent = 30
  await $.turn.complete(TURN)
  w.percent = 86
  await $.turn.complete(TURN)
  await clock.advance(1500)
  expect(w.compacts).toHaveLength(2)
})

test('auto compact retries after a busy moment, reports a skip, and does nothing when the setting is off', async ($, on) => {
  const toasts: string[] = []
  const w: World = { daemon: 'up', percent: 90, fetched: [], compacts: [], compactAnswer: 'busy', session: { ...SESSION, settings: { ...SESSION.settings, autoCompact: true } as typeof SESSION.settings } }
  const clock = world(on, w)
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text ?? e))
    return { value: undefined }
  })
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  await $.turn.complete(TURN)
  await clock.advance(1500)
  expect(w.compacts).toEqual([])
  w.compactAnswer = 'skip'
  await $.turn.complete(TURN)
  await clock.advance(1500)
  expect(w.compacts).toEqual([])
  await clock.advance(30_000)
  await $.turn.complete(TURN)
  await clock.advance(1500)
  expect(w.compacts).toHaveLength(1)
  expect(toasts).toContain('TokenMind: compaction at 90% was skipped · blocked by a hook')

  w.session = SESSION
  w.compactAnswer = 'ok'
  await clock.advance(60 * 60_000)
  w.percent = 20
  await $.turn.complete(TURN)
  w.percent = 95
  await $.turn.complete(TURN)
  await clock.advance(1500)
  expect(w.compacts).toHaveLength(1)
})

test('the panel says how often the task came back after compaction', async ($, on) => {
  const w: World = { daemon: 'up', percent: 30, fetched: [], session: { ...SESSION, handoff: { state: 'ACTIVE', checkpoint: null, suggested: false, restoredFrom: null, compactionRestores: 2 } } }
  world(on, w)
  await $.session.start({ cwd: '/w/crm', surface: 'terminal', isInteractive: true })
  const pane = await $.ui.mount({ ...PANE, surface: 'terminal', props: paneProps('dock') })
  expect(await pane.find({ type: 'Text', text: /^Task restored after 2 compactions · checkpoint at 70%$/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /^Restored after 2 compactions$/ })).toBeDefined()
})

// ---------- Secret Shield ----------
const TYPED = { wait: false, origin: { kind: 'composer' } } as const

function shieldWorld(on: On, w: World, toasts: string[], seen: string[], bashOut = 'API_TOKEN=abcd1234efgh\n') {
  world(on, w)
  on('ui.toast', (_, e) => {
    toasts.push(String(e.text ?? e))
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    seen.push(e.text)
    return { text: e.text }
  })
  on('tool.call', (_, e) => (e.tool === 'Bash' ? { result: { stdout: bashOut, stderr: '', interrupted: false } } : { result: { type: 'create', filePath: '.env', content: '' } }) as never)
}

test('Secret Shield hides a pasted value and tool output from the model, and refuses a write that holds a placeholder', async ($, on) => {
  const toasts: string[] = []
  const seen: string[] = []
  const w: World = { daemon: 'up', percent: 10, fetched: [], registered: [] }
  shieldWorld(on, w, toasts, seen)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })

  await $.prompt.submit({ ...TYPED, text: 'deploy with DB_PASSWORD=pa55-word-xyz please' })
  expect(seen.at(-1)).toBe('deploy with DB_PASSWORD=⟦secret:db_password#1⟧ please')
  expect(w.registered?.[0]).toMatchObject({ cwd: '/w/crm', values: [{ value: 'pa55-word-xyz', kind: 'db_password', category: 'secret' }] })
  expect(toasts.some((t) => t.includes('hid 1 secret value in your prompt'))).toBe(true)

  // The same value later in a tool's output keeps its number; a new one gets the next.
  const ran = (await $.tool.call({ tool: 'Bash', command: 'cat .env' } as never)) as { result?: { stdout: string } }
  expect(ran.result?.stdout).toBe('API_TOKEN=⟦secret:api_token#2⟧\n')
  expect(toasts.some((t) => t.includes('in Bash output'))).toBe(true)

  const write = (await $.tool.call({ tool: 'Write', file_path: '.env', content: 'DB_PASSWORD=⟦secret:db_password#1⟧' } as never)) as { deny?: string }
  expect(write.deny).toContain('would replace the real value')
  const cmd = (await $.tool.call({ tool: 'Bash', command: 'psql -p ⟦secret:db_password#1⟧' } as never)) as { deny?: string }
  expect(cmd.deny).toContain('$(tokenmind secret get db_password#1)')

  const pane = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps('dock') })
  expect(await pane.find({ type: 'Text', text: 'on · hid 2 secret this session' })).toBeDefined()
})

test('Secret Shield masks a value that `tokenmind secret get` printed, with every value the service stores', async ($, on) => {
  const toasts: string[] = []
  const seen: string[] = []
  const w: World = { daemon: 'up', percent: 10, fetched: [], registered: [], stored: ['stored-elsewhere-77'] }
  shieldWorld(on, w, toasts, seen, 'stored-elsewhere-77')
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const ran = (await $.tool.call({ tool: 'Bash', command: 'echo $(tokenmind secret get key#1)' } as never)) as { result?: { stdout: string } }
  expect(ran.result?.stdout).toBe('⟦secret:stored#1⟧')
})

test('Secret Shield keeps working without the service, with session-only numbers, and does nothing when it is off', async ($, on) => {
  const toasts: string[] = []
  const seen: string[] = []
  const w: World = { daemon: 'down', percent: 10, fetched: [] }
  shieldWorld(on, w, toasts, seen)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: 'my PAN is ABCPE1234F' })
  expect(seen.at(-1)).toBe('my PAN is ⟦secret:pan#s1⟧')
  const cmd = (await $.tool.call({ tool: 'Bash', command: 'echo ⟦secret:pan#s1⟧' } as never)) as { deny?: string }
  expect(cmd.deny).toContain('this session only')
})

test('Secret Shield set off in TokenMind settings leaves prompts and tool output as they are', async ($, on) => {
  const toasts: string[] = []
  const seen: string[] = []
  const shieldOff = { enabled: false, categories: { secret: true, pii: true, pfi: true, phi: true }, onError: 'block' as const, customPatterns: [] }
  const w: World = { daemon: 'up', percent: 10, fetched: [], registered: [], session: { ...SESSION, settings: { ...SESSION.settings, shield: shieldOff } as typeof SESSION.settings } }
  shieldWorld(on, w, toasts, seen)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  await $.prompt.submit({ ...TYPED, text: 'DB_PASSWORD=pa55-word-xyz' })
  expect(seen.at(-1)).toBe('DB_PASSWORD=pa55-word-xyz')
  const ran = (await $.tool.call({ tool: 'Bash', command: 'cat .env' } as never)) as { result?: { stdout: string } }
  expect(ran.result?.stdout).toBe('API_TOKEN=abcd1234efgh\n')
  expect(w.registered).toEqual([])
  const pane = await $.ui.mount({ ...PANE, surface: 'desktop', props: paneProps('dock') })
  expect(await pane.find({ type: 'Text', text: 'off' })).toBeDefined()
})

test('Secret Shield hides a pasted password with no label, and what an earlier session hid, and lets an example placeholder through', async ($, on) => {
  const toasts: string[] = []
  const seen: string[] = []
  const w: World = { daemon: 'up', percent: 10, fetched: [], registered: [], known: [{ n: 9, kind: 'smtp_password', category: 'secret', value: 'Earlier9hidden-val' }] }
  shieldWorld(on, w, toasts, seen, 'log: auth with Earlier9hidden-val ok')
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })

  await $.prompt.submit({ ...TYPED, text: 'smtp login is admin, pass below\nqX7mvbrtplwz' })
  expect(seen.at(-1)).toBe('smtp login is admin, pass below\n⟦secret:token#1⟧')

  const ran = (await $.tool.call({ tool: 'Bash', command: 'tail mail.log' } as never)) as { result?: { stdout: string } }
  expect(ran.result?.stdout).toBe('log: auth with ⟦secret:smtp_password#9⟧ ok')

  const example = `expect(x).toBe('⟦secret:other_key#77⟧')`
  const write = (await $.tool.call({ tool: 'Write', file_path: 'a.test.ts', content: example } as never)) as { deny?: string; result?: unknown }
  expect(write.deny).toBeUndefined()
  const real = (await $.tool.call({ tool: 'Bash', command: 'echo ⟦secret:smtp_password#9⟧' } as never)) as { deny?: string }
  expect(real.deny).toContain('smtp_password#9')
})

function trimWorld(on: On, w: World, writes: Array<{ path: string; text: string }>, out: { stdout: string; isError?: boolean }, toolOutput?: Record<string, unknown>) {
  world(on, { ...w, session: { ...SESSION, settings: { ...SESSION.settings, ...(toolOutput ? { toolOutput } : {}) } as typeof SESSION.settings } })
  on('session.info', () => ({ value: { transcriptPath: '/Users/me/.claude/projects/-w-crm/cc-1.jsonl', scratchpadDir: '/tmp/s/pad' } }) as never)
  on('fs.write', (_, e) => {
    writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('tool.call', () => (out.isError ? { isError: true, result: out.stdout, text: out.stdout } : { result: { stdout: out.stdout, stderr: '', interrupted: false } }) as never)
}

const LONG = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')} ${'x'.repeat(40)}`).join('\n')
const TRIM_ON = { enabled: true, thresholdChars: 4000, headChars: 1000, tailChars: 1000 }

test('long command output: the model reads its first and last lines, and the whole of it is saved to a file it can read', async ($, on) => {
  const writes: Array<{ path: string; text: string }> = []
  trimWorld(on, { daemon: 'up', percent: 10, fetched: [] }, writes, { stdout: LONG }, TRIM_ON)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const ran = (await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)) as { result?: { stdout: string } }
  const text = ran.result!.stdout
  expect(text.length).toBeLessThan(2600)
  expect(text.startsWith('line 000')).toBe(true)
  expect(text.trimEnd().endsWith(`line 399 ${'x'.repeat(40)}`)).toBe(true)
  expect(text).toMatch(/\[TokenMind left out [\d,]+ characters \([\d,]+ lines\) from the middle of this output\. All of it is in \/tmp\/s\/pad\/tokenmind-output\/bash-\d+-\d+\.txt/)
  expect(writes).toHaveLength(1)
  expect(writes[0]!.path).toMatch(/^\/tmp\/s\/pad\/tokenmind-output\/bash-/)
  expect(writes[0]!.text).toBe(LONG)
  expect(text).toContain(writes[0]!.path)
})

test('long output is left whole when shortening is off (the default), for errors, and below the threshold', async ($, on) => {
  const writes: Array<{ path: string; text: string }> = []
  const out = { stdout: LONG, isError: false }
  trimWorld(on, { daemon: 'up', percent: 10, fetched: [] }, writes, out)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const off = (await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)) as { result?: { stdout: string } }
  expect(off.result!.stdout).toBe(LONG)
  expect(writes).toEqual([])
})

test('a failed command keeps its whole output even with shortening on', async ($, on) => {
  const writes: Array<{ path: string; text: string }> = []
  trimWorld(on, { daemon: 'up', percent: 10, fetched: [] }, writes, { stdout: LONG, isError: true }, TRIM_ON)
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const failed = (await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)) as { isError?: boolean; text?: string; result?: unknown }
  expect(failed.isError).toBe(true)
  expect(JSON.stringify(failed)).not.toContain('TokenMind left out')
  expect(writes).toEqual([])
})

test('after a break longer than the cache lifetime, the band says what the next message re-writes and how to start small', async ($, on) => {
  const clock = world(on, { daemon: 'up', percent: 30, fetched: [] })
  let usage: Record<string, unknown> | null = null
  on('turn.step', async function* () {
    yield* []
    return { turnId: 't1', index: 0, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage } as never
  })
  const step = async (agentId?: string) => {
    const s = $.turn.step({ turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 4, ...(agentId ? { agentId } : {}) })
    for await (const _ of s) void _
    return s.result
  }
  await $.session.start({ cwd: '/w/crm', surface: 'desktop', isInteractive: true })
  const band = await $.ui.mount({ plugin: 'tokenmind', component: 'AbovePrompt', surface: 'desktop', props: BAND_PROPS })

  usage = { input_tokens: 5, output_tokens: 2000, cache_read_input_tokens: 290_000, cache_creation_input_tokens: 8000, ephemeral_1h_input_tokens: 8000, model: 'claude-opus-5-5' }
  await step()
  // A subagent's request does not move the main conversation's clock.
  usage = { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 9000, ephemeral_5m_input_tokens: 9000, model: 'claude-haiku-5-5' }
  await step('sub-1')

  await clock.advance(59 * 60_000)
  expect(await band.find({ type: 'Text', text: /Cache expired/ })).toBeUndefined()
  await clock.advance(3 * 60_000)
  expect(await band.find({ type: 'Text', text: /⏸ Cache expired \(idle 1h 2m\): your next message re-writes ~300k tokens · to start small, run \/tokenmind-handoff, then \/clear/ })).toBeDefined()

  // The next request warms the cache again: the hint goes.
  usage = { input_tokens: 5, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 300_000, ephemeral_1h_input_tokens: 300_000, model: 'claude-opus-5-5' }
  await step()
  expect(await band.find({ type: 'Text', text: /Cache expired/ })).toBeUndefined()
  await band.unmount()
})
