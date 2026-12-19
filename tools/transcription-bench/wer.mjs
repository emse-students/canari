// bun wer.mjs <results dir> [--collapse] : WER per run, pooled and per set, plus speed.
// --collapse applies the app's own loop remover (collapseRepetitions) to every hypothesis first.
import { readdirSync, readFileSync } from 'node:fs';
import { collapseRepetitions } from '../../frontend/src/lib/transcription/repetition.ts';
const COLLAPSE = process.argv.includes('--collapse');
const U = [
  'zero',
  'un',
  'deux',
  'trois',
  'quatre',
  'cinq',
  'six',
  'sept',
  'huit',
  'neuf',
  'dix',
  'onze',
  'douze',
  'treize',
  'quatorze',
  'quinze',
  'seize',
  'dix sept',
  'dix huit',
  'dix neuf',
];
const T = [
  '',
  '',
  'vingt',
  'trente',
  'quarante',
  'cinquante',
  'soixante',
  'soixante',
  'quatre vingt',
  'quatre vingt',
];
function below100(n) {
  if (n < 20) return U[n];
  const t = Math.floor(n / 10),
    u = n % 10;
  if (t === 7 || t === 9) return T[t] + ' ' + U[10 + u];
  if (u === 0) return T[t] + (t === 8 ? 's' : '');
  return T[t] + (u === 1 && t < 8 ? ' et un' : ' ' + U[u]);
}
function num(n) {
  if (n < 100) return below100(n);
  if (n < 1000) {
    const h = Math.floor(n / 100),
      r = n % 100;
    return (h === 1 ? 'cent' : U[h] + ' cent') + (r ? ' ' + below100(r) : '');
  }
  if (n < 1e6) {
    const k = Math.floor(n / 1000),
      r = n % 1000;
    return (k === 1 ? 'mille' : num(k) + ' mille') + (r ? ' ' + num(r) : '');
  }
  return String(n);
}
export function norm(s) {
  s = s
    .toLowerCase()
    .replace(/(\d)[\s\u202f\u00a0](\d{3})/g, '$1$2')
    .replace(/\d+/g, (m) => ' ' + num(+m) + ' ');
  s = s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  return s.split(/\s+/).filter(Boolean);
}
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(
        d[i - 1][j] + 1,
        d[i][j - 1] + 1,
        d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
  return d[a.length][b.length];
}
const dir = process.argv[2];
const rows = [];
for (const f of readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const r = JSON.parse(readFileSync(dir + '/' + f, 'utf8'));
  const agg = {};
  for (const c of r.clips) {
    const ref = norm(c.ref),
      hyp = norm(COLLAPSE ? collapseRepetitions(c.hyp) : c.hyp);
    const e = lev(ref, hyp);
    for (const k of ['all', c.set]) {
      const a = (agg[k] ??= { e: 0, n: 0, sec: 0, ms: 0, k: 0, maxRtf: 0 });
      a.e += e;
      a.n += ref.length;
      a.sec += c.sec;
      a.ms += c.ms;
      a.k++;
      a.maxRtf = Math.max(a.maxRtf, c.ms / 1000 / c.sec);
    }
  }
  const w = (k) => (agg[k] ? ((100 * agg[k].e) / agg[k].n).toFixed(1) : '-');
  const a = agg.all;
  rows.push(
    `${(r.name + (COLLAPSE ? '+collapse' : '')).padEnd(46)} clips=${a.k} WER all ${w('all')}% mls ${w('mls')}% fleurs ${w('fleurs')}% | RTF ${(a.ms / 1000 / a.sec).toFixed(2)} meanClip ${(a.ms / a.k / 1000).toFixed(1)}s load ${(r.loadMs / 1000).toFixed(1)}s iso=${r.crossOriginIsolated}`
  );
}
console.log(rows.join('\n'));
