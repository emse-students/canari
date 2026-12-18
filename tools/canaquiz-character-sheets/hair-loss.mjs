/**
 * Does a hat ever remove hair? For every hair x hat, rasterises the character twice with the hair
 * in a colour nothing else uses - bare headed, and with the hat - and compares them. The hat's own
 * silhouette is measured separately (the same two drawings with the hair made invisible), so the
 * hair that SHOULD still show is "the bare-headed hair outside the hat's silhouette". The share of
 * those pixels missing with the hat is the loss; anything over the threshold is listed and the run
 * fails, except the declared exceptions below.
 *
 *   bun tools/canaquiz-character-sheets/hair-loss.mjs
 *
 * Runs a headless Chrome of its own on a throwaway profile, exits when it has the answer.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultChrome } from '../headless-chrome/chrome.mjs';
import { CHARACTER_SIZES, DEFAULT_CHARACTER, characterSvg, root } from './load.mjs';

/** The share of a hair's visible pixels a hat may take beyond its own silhouette (anti-aliasing). */
const THRESHOLD = 0.02;
const HAIRS = ['bald', 'fringe', 'mohawk', 'afro', 'pigtails', 'long', 'tuft'];
const HATS = ['none', 'kepi', 'top hat', 'crown', 'viking', 'toque', 'party', 'beanie', 'propeller', 'wizard', 'tricorn', 'flowers', 'cowboy'];
/** The declared exceptions: hair that stands up (the mohawk's crest, the tuft) lies flat under a hat; nothing else is pressed. */
const PRESSES = new Set(['2:*', '6:*']);
const CRESTED = new Set(['crown', 'flowers']);
const exempt = (hair, hat) =>
  PRESSES.has(`${hair}:*`) ? !(hair === 2 && CRESTED.has(HATS[hat])) : PRESSES.has(`${hair}:${HATS[hat]}`);

// A fresh directory of our own: the only thing this script ever deletes, on every exit path.
const work = mkdtempSync(join(tmpdir(), 'canaquiz-hair-loss-'));
const finish = (code) => {
  rmSync(work, { recursive: true, force: true });
  process.exit(code);
};
const css = readFileSync(join(root, 'frontend/src/app.css'), 'utf8');
const tokens = Object.fromEntries([...css.matchAll(/^\s*(--color-cq-[a-z0-9-]+):\s*([^;]+);/gm)].map((x) => [x[1], x[2].trim()]));
const resolveTokens = (svg, hair) =>
  svg.replace(/var\((--color-cq-[a-z0-9-]+)\)/g, (_m, name) => {
    if (name === '--color-cq-hair-0') return hair;
    if (name === '--color-cq-hair-edge') return 'rgb(0 0 0 / 0)';
    return tokens[name] ?? 'red';
  });
const draw = (spec, hair) => resolveTokens(characterSvg({ ...DEFAULT_CHARACTER, hairColor: 0, ...spec }, 'happy'), hair);

const jobs = [];
for (let hair = 1; hair < CHARACTER_SIZES.hair; hair++)
  for (let hat = 1; hat < CHARACTER_SIZES.hat; hat++)
    jobs.push({
      hair,
      hat,
      bare: draw({ hair }, '#ff00ff'),
      hatted: draw({ hair, hat }, '#ff00ff'),
      bareInvisible: draw({ hair }, 'rgb(0 0 0 / 0)'),
      hattedInvisible: draw({ hair, hat }, 'rgb(0 0 0 / 0)'),
    });
writeFileSync(
  join(work, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>loading</title><pre id="out"></pre><script>
const jobs = ${JSON.stringify(jobs)};
const W = 312, H = 456;
const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
const ctx = canvas.getContext('2d', { willReadFrequently: true });
async function raster(svg) {
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg.replace('<svg ', '<svg width="' + W + '" height="' + H + '" '));
  await img.decode();
  ctx.clearRect(0, 0, W, H); ctx.drawImage(img, 0, 0);
  return ctx.getImageData(0, 0, W, H).data;
}
const magenta = (d, i) => d[i] > 200 && d[i + 2] > 200 && d[i + 1] < 90 && d[i + 3] > 200;
(async () => {
  const rows = [];
  for (const j of jobs) {
    const [bare, hatted, m0, m1] = [await raster(j.bare), await raster(j.hatted), await raster(j.bareInvisible), await raster(j.hattedInvisible)];
    let expected = 0, lost = 0;
    for (let i = 0; i < bare.length; i += 4) {
      if (!magenta(bare, i)) continue;
      const hat = Math.abs(m1[i] - m0[i]) + Math.abs(m1[i + 1] - m0[i + 1]) + Math.abs(m1[i + 2] - m0[i + 2]) + Math.abs(m1[i + 3] - m0[i + 3]) > 40;
      if (hat) continue;
      expected++;
      if (!magenta(hatted, i)) lost++;
    }
    rows.push({ hair: j.hair, hat: j.hat, expected, lost });
  }
  document.getElementById('out').textContent = 'RESULT' + JSON.stringify(rows) + 'END';
  document.title = 'done';
})();
</script>`
);
const profile = join(work, 'profile');
const r = spawnSync(
  defaultChrome(),
  ['--headless=new', '--disable-gpu', `--user-data-dir=${profile}`, '--no-first-run', '--virtual-time-budget=120000', '--dump-dom', 'file:///' + join(work, 'index.html').replace(/\\/g, '/')],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 180000 }
);
const m = /RESULT(\[.*?\])END/s.exec(r.stdout ?? '');
if (!m) {
  console.error('the browser gave no answer', r.status, (r.stderr ?? '').slice(0, 300));
  finish(2);
}
let failed = 0;
for (const row of JSON.parse(m[1])) {
  const share = row.expected === 0 ? 0 : row.lost / row.expected;
  const name = `${HAIRS[row.hair]} x ${HATS[row.hat]}`;
  if (share > THRESHOLD) {
    const ex = exempt(row.hair, row.hat);
    console.log(`${ex ? 'declared' : 'LOSS    '} ${name}: ${(share * 100).toFixed(1)}% of the visible hair lost (${row.lost}/${row.expected})`);
    if (!ex) failed++;
  }
}
console.log(failed === 0 ? 'no hat removes hair beyond the declared exceptions' : `${failed} combinations lose hair`);
finish(failed === 0 ? 0 : 1);
