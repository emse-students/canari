/**
 * CanaQuiz character contact sheets: every configuration of the drawing in one picture, so the art
 * is judged by eye and not only by a test (docs/wiki/frontend/modules/canaquiz.md, "Characters").
 *
 *   bun tools/canaquiz-character-sheets/sheets.mjs <outDir> [label]
 *
 * It draws with the real `characterSvg` and the real `--color-cq-*` tokens read from `app.css`, in
 * light and dark, and screenshots each sheet with a headless Chrome it starts on its own throwaway
 * profile and stops itself (never the user's browser). Output is PNGs named `<label>-<sheet>-<theme>.png`;
 * nothing is written inside the repository.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultChrome } from '../headless-chrome/chrome.mjs';

import { root } from './load.mjs';
const outDir = resolve(process.argv[2] ?? join(root, '..', 'canaquiz-sheets'));
const label = process.argv[3] ?? 'sheet';
// Optional: `only=hair-hat,moods` limits the sheets, `scale=2` enlarges every cell (to inspect a detail).
const opts = Object.fromEntries(process.argv.slice(4).map((a) => a.split('=')));
const scale = Number(opts.scale ?? 1);
const only = opts.only ? opts.only.split(',') : null;
mkdirSync(outDir, { recursive: true });

const { characterSvg, CHARACTER_SIZES, DEFAULT_CHARACTER } = await import('./load.mjs');

const css = readFileSync(join(root, 'frontend/src/app.css'), 'utf8');
const tokens = [...css.matchAll(/^\s*(--color-cq-[a-z0-9-]+:[^;]+;)/gm)].map((x) => x[1]).join('\n');

const HAIRS = ['bald', 'fringe', 'mohawk', 'afro', 'pigtails', 'long', 'tuft'];
const HATS = ['none', 'kepi', 'top', 'crown', 'viking', 'toque', 'party', 'beanie', 'propeller', 'wizard', 'tricorn', 'flowers', 'cowboy'];
const OUTFITS = ['uniform', 'sailor', 'tuxedo', 'hoodie', 'hawaii', 'hero', 'lab', 'armour', 'dino', 'raincoat'];
const ACCS = ['none', 'glasses', 'shades', 'monocle', 'moustache', 'beard', 'eyepatch', 'clown', 'hearts'];
const names = (list, extra) => list.map((n, i) => ({ label: `${i} ${n}`, spec: { [extra]: i } }));

const HEAD = '22 -44 156 190';
const FULL = '22 -44 156 228';

/** One grid: rows x columns of the base spec patched by the row and the column. */
function grid({ title, rows, cols, base = {}, crop = FULL, w: w0 = 78, mood = 'happy', showCol = true }) {
  const w = Math.round(w0 * scale);
  const h = Math.round((w * Number(crop.split(' ')[3])) / 156);
  const cell = (r, c) => {
    const spec = { ...DEFAULT_CHARACTER, ...base, ...r.spec, ...c.spec };
    const svg = characterSvg(spec, mood).replace('viewBox="22 -44 156 228"', `viewBox="${crop}"`);
    return `<div class="cell" style="width:${w}px;height:${h}px">${svg}</div>`;
  };
  const head = showCol ? `<div class="row"><div class="lab"></div>${cols.map((c) => `<div class="clab" style="width:${w}px">${c.label}</div>`).join('')}</div>` : '';
  const body = rows.map((r) => `<div class="row"><div class="lab">${r.label}</div>${cols.map((c) => cell(r, c)).join('')}</div>`).join('');
  return { title, html: `<h1>${title}</h1>${head}${body}`, width: 110 + cols.length * (w + 4) + 20, height: 70 + (showCol ? 20 : 0) + rows.length * (h + 4) };
}

const range = (n) => Array.from({ length: n }, (_, i) => i);
const sheets = [
  ['hair-hat', grid({ title: 'every hair (rows) x every hat (cols), brown hair', rows: names(HAIRS, 'hair'), cols: names(HATS, 'hat'), base: { hairColor: 1, outfit: 2 }, crop: HEAD, w: 86 })],
  ['hair-hat-orange', grid({ title: 'every hair x every hat, orange hair', rows: names(HAIRS, 'hair'), cols: names(HATS, 'hat'), base: { hairColor: 3, outfit: 3, skin: 2 }, crop: HEAD, w: 86 })],
  ['hair-accessory', grid({ title: 'every hair (rows) x every accessory (cols)', rows: names(HAIRS, 'hair'), cols: names(ACCS, 'accessory'), base: { hairColor: 3, outfit: 3 }, crop: HEAD, w: 96 })],
  ['hat-accessory-afro', grid({ title: 'every hat (rows) x every accessory (cols), afro', rows: names(HATS, 'hat'), cols: names(ACCS, 'accessory'), base: { hair: 3, hairColor: 1 }, crop: HEAD, w: 80 })],
  ['hat-accessory-long', grid({ title: 'every hat x every accessory, long hair', rows: names(HATS, 'hat'), cols: names(ACCS, 'accessory'), base: { hair: 5, hairColor: 2 }, crop: HEAD, w: 80 })],
  ['outfit-color', grid({ title: 'every outfit (rows) x every outfit colour (cols)', rows: names(OUTFITS, 'outfit'), cols: range(CHARACTER_SIZES.outfitColor).map((i) => ({ label: 'colour ' + i, spec: { outfitColor: i } })), base: { hair: 1, hairColor: 1 }, w: 110 })],
  ['outfit-hat-color', grid({ title: 'every outfit x every outfit colour, with the beanie (hat takes colour)', rows: names(OUTFITS, 'outfit'), cols: range(CHARACTER_SIZES.outfitColor).map((i) => ({ label: 'colour ' + i, spec: { outfitColor: i, hat: 7 } })), base: { hair: 1, hairColor: 1 }, w: 110 })],
  ['haircolor-skin', grid({ title: 'every hair colour (rows) x every skin (cols), fringe', rows: range(8).map((i) => ({ label: 'colour ' + i, spec: { hairColor: i } })), cols: range(8).map((i) => ({ label: 'skin ' + i, spec: { skin: i } })), base: { hair: 1, outfit: 3 }, crop: HEAD, w: 96 })],
  ['haircolor-skin-afro-beard', grid({ title: 'every hair colour x every skin, afro and beard', rows: range(8).map((i) => ({ label: 'colour ' + i, spec: { hairColor: i } })), cols: range(8).map((i) => ({ label: 'skin ' + i, spec: { skin: i } })), base: { hair: 3, accessory: 5, outfit: 3 }, crop: HEAD, w: 96 })],
  ['moods', grid({ title: 'four moods (cols) on sample characters (rows)', rows: [0, 1, 2, 3, 4, 5].map((i) => ({ label: 'sample ' + i, spec: { hair: i + 1, hat: [0, 1, 7, 12, 0, 9][i], accessory: [0, 1, 0, 4, 8, 0][i], outfit: i, hairColor: i, skin: i } })), cols: ['happy', 'joy', 'think', 'worried'].map((mm) => ({ label: mm, spec: {} })), w: 110, mood: 'happy' })],
];
// Moods differ per column, which a single `mood` cannot say: a dedicated sheet.
{
  const w = 110;
  const rows = [0, 1, 2, 3, 4, 5].map((i) => ({ hair: i + 1, hat: [0, 1, 7, 12, 0, 9][i], accessory: [0, 1, 0, 4, 8, 0][i], outfit: i, hairColor: i, skin: i }));
  const moods = ['happy', 'joy', 'think', 'worried'];
  const h = Math.round((w * 228) / 156);
  const html = `<h1>four moods (cols) on sample characters (rows)</h1>` + rows.map((r, ri) => `<div class="row"><div class="lab">sample ${ri}</div>${moods.map((mm) => `<div class="cell" style="width:${w}px;height:${h}px">${characterSvg({ ...DEFAULT_CHARACTER, ...r }, mm)}</div>`).join('')}</div>`).join('');
  sheets[sheets.length - 1] = ['moods', { title: 'moods', html, width: 110 + 4 * (w + 4) + 20, height: 70 + rows.length * (h + 4) }];
}
// The small sizes of a game (a phone lobby chip, a projector tile).
{
  const samples = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ ...DEFAULT_CHARACTER, hair: (i % 6) + 1, hat: [0, 1, 7, 12, 3, 9, 6, 8][i], accessory: [0, 1, 0, 4, 2, 5, 8, 3][i], outfit: i, hairColor: i, skin: i % 5, outfitColor: i % 6 }));
  const sizes = [24, 32, 48, 64, 96];
  const html = `<h1>small sizes (width px)</h1>` + sizes.map((s) => `<div class="row"><div class="lab">${s}px</div>${samples.map((sp) => `<div class="cell" style="width:${s}px;height:${Math.round((s * 228) / 156)}px;margin-right:8px">${characterSvg(sp, 'happy')}</div>`).join('')}</div>`).join('');
  sheets.push(['small', { title: 'small', html, width: 110 + samples.length * 110, height: 60 + sizes.reduce((a, s) => a + Math.round((s * 228) / 156) + 8, 0) }]);
}

// `specs='[{"hair":1,"hat":7}]'` adds a sheet of just those characters, large, to inspect a cell.
if (opts.specs) {
  const w = Math.round(220 * scale);
  const specs = JSON.parse(opts.specs);
  const h = Math.round((w * Number((opts.crop ?? HEAD).split(" ")[3])) / 156);
  const html = `<h1>custom</h1><div class="row">${specs.map((sp) => `<div class="cell" style="width:${w}px;height:${h}px">${characterSvg({ ...DEFAULT_CHARACTER, ...sp }, 'happy').replace('viewBox="22 -44 156 228"', `viewBox="${opts.crop ?? HEAD}"`)}</div>`).join('')}</div>`;
  sheets.push(['custom', { title: 'custom', html, width: 20 + specs.length * (w + 8), height: h + 40 }]);
}

const page = (s, theme) => `<!doctype html><meta charset="utf-8"><style>
:root{${tokens}}
body{margin:0;padding:8px;font:11px sans-serif;background:${theme === 'dark' ? '#121212' : '#ffffff'};color:${theme === 'dark' ? '#ddd' : '#222'}}
h1{font-size:13px;margin:0 0 6px}.row{display:flex;align-items:flex-end}.lab{width:110px;flex:none;font-size:11px}
.clab{flex:none;margin-right:4px;font-size:10px;overflow:hidden;white-space:nowrap}.cell{flex:none;margin:0 4px 4px 0;background:${theme === 'dark' ? '#1c1c1c' : '#f0f2f5'};border-radius:6px}
.cell svg{display:block;width:100%;height:100%}.cq-prop{animation:none}</style><body>${s.html}`;

let failures = 0;
const profile = join(outDir, '.chrome-profile');
for (const [name, s] of sheets) {
  if (only && !only.includes(name)) continue;
  for (const theme of ['light', 'dark']) {
    const file = join(outDir, `${label}-${name}-${theme}.html`);
    writeFileSync(file, page(s, theme));
    const png = join(outDir, `${label}-${name}-${theme}.png`);
    // Chrome is started on its own throwaway profile and has exited when spawnSync returns.
    const r = spawnSync(defaultChrome(), ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, '--no-first-run', `--window-size=${s.width},${s.height + 40}`, '--hide-scrollbars', `--screenshot=${png}`, 'file:///' + file.replace(/\\/g, '/')], { stdio: 'ignore', timeout: 60000 });
    rmSync(file);
    if (r.status !== 0) failures++;
    console.log(r.status === 0 ? 'ok' : 'FAILED', png);
  }
}
rmSync(profile, { recursive: true, force: true });
if (failures > 0) {
  console.error(`${failures} sheets could not be rendered`);
  process.exit(1);
}
