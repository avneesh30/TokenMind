/**
 * Render TokenMind's brand images from their sources, with every value read from the project's own files:
 *
 * - the logo (plugins/claude-code/assets/logo.svg) as the plugin icon (1024 px), the small logo the
 *   in-Claude-Code UI draws (128 px) and the README logo;
 * - the README banner (docs/images/banner.png): the logo's colours on a solid night-indigo ground, with a
 *   hexagon figure of the parts TokenMind links;
 * - the README badges (docs/images/badges/*.svg): version, Claude Code and Node.js minimums, author.
 *
 *   pnpm docs:brand
 *
 * Nothing here states a count, rank or popularity: those belong to live sources once the project is published.
 * Uses the installed Google Chrome through Playwright, as the screenshot script does.
 */
import { chromium, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const at = (rel: string): string => path.join(ROOT, rel);
const INDIGO = '#4F46E5';

type Manifest = { version: string; author?: { name: string }; engines?: { 'claude-code'?: string } };
const manifest = JSON.parse(await readFile(at('plugins/claude-code/.claude-plugin/plugin.json'), 'utf8')) as Manifest;
const rootPkg = JSON.parse(await readFile(at('package.json'), 'utf8')) as { engines?: { node?: string } };
const minimum = (range: string | undefined): string => (range ?? '').replace(/^>=\s*/, '') || 'unknown';
const facts = {
  version: manifest.version,
  author: manifest.author?.name ?? 'unknown',
  claudeCode: minimum(manifest.engines?.['claude-code']),
  node: minimum(rootPkg.engines?.node),
};

const BADGES: Array<{ file: string; label: string; value: string; color: string }> = [
  { file: 'version', label: 'plugin', value: `v${facts.version}`, color: INDIGO },
  { file: 'claude-code', label: 'Claude Code', value: `${facts.claudeCode}+`, color: '#D97706' },
  { file: 'node', label: 'Node.js', value: `${facts.node}+`, color: '#15803D' },
  { file: 'local-first', label: 'data', value: 'local-first', color: '#0F766E' },
  { file: 'monitoring', label: 'monitoring', value: '0 model tokens', color: '#7C3AED' },
  { file: 'author', label: 'developed by', value: facts.author, color: '#1F2937' },
];

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A flat two-part badge; text widths are measured in the browser so the SVG fits its words. */
async function badge(page: Page, id: string, label: string, value: string, color: string): Promise<string> {
  const [lw, vw] = await page.evaluate(([a, b]) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = '11px Verdana';
    const label = Math.ceil(ctx.measureText(a!).width);
    ctx.font = 'bold 11px Verdana';
    return [label, Math.ceil(ctx.measureText(b!).width)];
  }, [label, value]);
  const pad = 8;
  const L = lw + pad * 2;
  const V = vw + pad * 2;
  const W = L + V;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="22" role="img" aria-label="${esc(label)}: ${esc(value)}">
  <title>${esc(label)}: ${esc(value)}</title>
  <clipPath id="tm-${id}"><rect width="${W}" height="22" rx="4"/></clipPath>
  <g clip-path="url(#tm-${id})"><rect width="${L}" height="22" fill="#374151"/><rect x="${L}" width="${V}" height="22" fill="${color}"/></g>
  <g fill="#fff" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" text-rendering="geometricPrecision">
    <text x="${pad}" y="15" textLength="${lw}">${esc(label)}</text>
    <text x="${L + pad}" y="15" textLength="${vw}" font-weight="bold">${esc(value)}</text>
  </g>
</svg>
`;
}

/** A pointy-top hexagon, the logo's shape, used as a node of the banner's figure. */
function hex(cx: number, cy: number, r: number, fill: string, stroke: string): string {
  const pts = Array.from({ length: 6 }, (_, k) => {
    const a = ((60 * k - 90) * Math.PI) / 180;
    return `${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`;
  }).join(' ');
  return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="3" stroke-linejoin="round"/>`;
}

const NIGHT = '#1E1B4B';
const SPARK = '#FACC15';

function bannerHtml(logoSvg: string): string {
  // TokenMind in the middle, the parts it links around it: what each one is, never a figure.
  const cx = 250;
  const cy = 190;
  const nodes: Array<[number, number, string, string]> = [
    [cx - 170, cy - 92, 'Claude Code', 'hooks · UI'],
    [cx + 170, cy - 92, 'Memory', 'SQLite'],
    [cx - 170, cy + 92, 'Dashboard', 'local web'],
    [cx + 170, cy + 92, 'CLI · MCP', 'commands'],
  ];
  const lines = nodes.map(([x, y]) => `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#6366F1" stroke-width="3" stroke-dasharray="2 9" stroke-linecap="round"/>`).join('');
  const outer = nodes
    .map(([x, y, name, sub]) => `${hex(x, y, 64, '#312E81', '#A5B4FC')}
      <text x="${x}" y="${y - 2}" class="n">${esc(name)}</text><text x="${x}" y="${y + 20}" class="s">${esc(sub)}</text>`)
    .join('');
  const center = `${hex(cx, cy, 84, SPARK, SPARK)}<text x="${cx}" y="${cy - 4}" class="c">TokenMind</text><text x="${cx}" y="${cy + 20}" class="cs">local service</text>`;
  const logo = logoSvg.replace('width="1024" height="1024"', 'width="88" height="88"');
  return `<!doctype html><html><head><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1280px; height: 440px; background: ${NIGHT}; color: #FFFFFF; font-family: -apple-system, 'SF Pro Display', 'Helvetica Neue', Arial, sans-serif; overflow: hidden; }
  .left { position: absolute; left: 64px; top: 64px; width: 640px; }
  .brand { display: flex; align-items: center; gap: 22px; }
  h1 { font-size: 72px; font-weight: 800; letter-spacing: -2px; }
  h1 span { color: ${SPARK}; }
  .tag { margin-top: 22px; font-size: 26px; font-weight: 500; color: #C7D2FE; }
  .pills { margin-top: 30px; display: flex; gap: 12px; flex-wrap: wrap; }
  .pill { border: 2px solid #6366F1; border-radius: 999px; padding: 7px 16px; font-size: 16px; font-weight: 600; color: #E0E7FF; }
  .pill b { color: ${SPARK}; }
  .by { position: absolute; left: 64px; bottom: 40px; font-size: 16px; color: #A5B4FC; letter-spacing: 0.5px; }
  .by b { color: #FFFFFF; }
  svg.fig { position: absolute; right: 40px; top: 30px; }
  .n { font: 700 16px -apple-system, 'Helvetica Neue', Arial, sans-serif; fill: #FFFFFF; text-anchor: middle; }
  .s { font: 500 13px -apple-system, 'Helvetica Neue', Arial, sans-serif; fill: #A5B4FC; text-anchor: middle; }
  .c { font: 800 21px -apple-system, 'Helvetica Neue', Arial, sans-serif; fill: ${NIGHT}; text-anchor: middle; }
  .cs { font: 600 14px -apple-system, 'Helvetica Neue', Arial, sans-serif; fill: #312E81; text-anchor: middle; }
  </style></head><body>
    <div class="left">
      <div class="brand">${logo}<h1>Token<span>Mind</span></h1></div>
      <div class="tag">Context, memory and sessions for Claude Code, kept on your own machine.</div>
      <div class="pills">
        <div class="pill"><b>●</b> Local-first</div>
        <div class="pill"><b>0</b> model tokens to monitor</div>
        <div class="pill">Claude Code <b>${esc(facts.claudeCode)}+</b></div>
      </div>
    </div>
    <div class="by">Developed by <b>${esc(facts.author)}</b> · plugin v${esc(facts.version)} · Node ${esc(facts.node)}+</div>
    <svg class="fig" width="500" height="380" viewBox="0 0 500 380">${lines}${outer}${center}</svg>
  </body></html>`;
}

const svg = await readFile(at('plugins/claude-code/assets/logo.svg'), 'utf8');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const [size, rel] of [
    [1024, 'plugins/claude-code/.claude-plugin/icon.png'],
    [128, 'plugins/claude-code/assets/logo-128.png'],
    [256, 'docs/images/logo.png'],
  ] as const) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('width="1024" height="1024"', `width="${size}" height="${size}"`)}</body></html>`);
    await page.screenshot({ path: at(rel), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    await page.close();
    console.log(`${rel} · ${size}×${size}`);
  }

  const banner = await browser.newPage({ viewport: { width: 1280, height: 440 }, deviceScaleFactor: 2 });
  await banner.setContent(bannerHtml(svg));
  await banner.screenshot({ path: at('docs/images/banner.png') });
  await banner.close();
  console.log('docs/images/banner.png · 2560×880');

  await mkdir(at('docs/images/badges'), { recursive: true });
  const page = await browser.newPage();
  for (const b of BADGES) {
    await writeFile(at(`docs/images/badges/${b.file}.svg`), await badge(page, b.file, b.label, b.value, b.color));
    console.log(`docs/images/badges/${b.file}.svg · ${b.label}: ${b.value}`);
  }
  await page.close();
} finally {
  await browser.close();
}
