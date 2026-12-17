import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
const slug = (h) => h.replace(/`/g, '').toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
const pages = readdirSync('docs/wiki/services').filter((f) => f.endsWith('.md'));
const H = {}; for (const p of pages) H[p] = readFileSync('docs/wiki/services/' + p, 'utf8').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => l.replace(/^#+ /, ''));
const out = execFileSync('git', ['grep', '-h', '-A1', '-E', 'docs/wiki/services/[a-z-]+\\.md', '--', '*.sql'], { encoding: 'utf8' });
const flat = out.replace(/\n-- ?/g, ' ');
const seen = new Set();
for (const m of flat.matchAll(/docs\/wiki\/services\/([a-z-]+)\.md[,(#]*\s*\(?"([^"]{3,90})"/g)) {
  const [_, page, head] = m; const key = page + head; if (seen.has(key)) continue; seen.add(key);
  const s = slug(head);
  const hit = pages.find((p) => H[p].some((h) => slug(h).startsWith(s) || slug(h) === s));
  const words = head.toLowerCase().split(/\W+/).filter((w) => w.length > 4);
  const txt = hit ? null : pages.map((p) => [p, words.filter((w) => readFileSync('docs/wiki/services/' + p, 'utf8').toLowerCase().includes(w)).length]).sort((a, b) => b[1] - a[1])[0];
  console.log(`${page} | ${head} | ${hit ?? 'NOHEAD -> guess ' + txt.join(':')}`);
}
