import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
const slug = (h) => h.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*_~]/g, (c) => (c === '_' ? '_' : '')).toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter((f) => f && !f.endsWith('.md') && !/\.(png|jpg|jpeg|gif|webp|woff2?|ico|lock|svg|mp3|mp4|ogg|wav|zip|jar)$/.test(f));
const cache = {};
const anchors = (p) => (cache[p] ??= new Set(readFileSync(p, 'utf8').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, '')))));
const bad = [];
for (const f of files) {
  let t; try { t = readFileSync(f, 'utf8'); } catch { continue; }
  if (!t.includes('wiki/') ) continue;
  t.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/docs\/wiki\/([A-Za-z0-9_\/.-]+?\.md)(?:#([A-Za-z0-9_-]+))?/g)) {
      const p = 'docs/wiki/' + m[1];
      if (!existsSync(p)) { bad.push([f, i + 1, p, m[2] ?? '', 'PAGE']); continue; }
      if (m[2] && !anchors(p).has(m[2])) bad.push([f, i + 1, p, m[2], 'ANCHOR']);
    }
  });
}
console.log(JSON.stringify(bad));
