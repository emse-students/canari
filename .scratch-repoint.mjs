import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const apply = process.argv.includes('--apply');
const slug = (h) => h.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`/g, '').toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
const OLD = ['chat-delivery','chat-gateway','social-service','reels','media-service','media-streaming-upload','lives','call-service','core-service','nestjs-framework'];
const pages = readdirSync('docs/wiki/services').filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
const heads = {};
for (const p of pages) heads[p] = readFileSync(`docs/wiki/services/${p}.md`, 'utf8').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, '')));
const find = (text, preferred) => {
  const s = slug(text);
  const hit = (p) => heads[p].some((h) => h === s || h.startsWith(s) || (s.length > 12 && s.startsWith(h.replace(/-\d{4}-\d{2}-\d{2}.*$/, '')) && h.length > 8));
  if (hit(preferred)) return preferred;
  return pages.find(hit) ?? null;
};
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter((f) => f && !f.endsWith('.md') && !f.endsWith('.sql') && !/\.(png|jpg|jpeg|gif|webp|woff2?|ico|lock|svg|mp3|mp4|ogg|wav|zip|jar)$/.test(f));
let changed = 0, cites = 0; const unresolved = []; const touched = new Set();
const re = new RegExp(`(docs/wiki/services/)(${OLD.join('|')})(\\.md)(#[A-Za-z0-9_-]+)?([^"\\n]{0,40}?)(")([^"\\n]{3,90})(")`, 'g');
for (const f of files) {
  let t; try { t = readFileSync(f, 'utf8'); } catch { continue; }
  if (!t.includes('docs/wiki/services/')) continue;
  const n = t.replace(re, (m, pre, page, ext, anc, mid, q1, head, q2) => {
    cites++;
    if (anc) { const a = anc.slice(1); const np = pages.find((p) => heads[p].includes(a)); if (np && np !== page) { changed++; touched.add(f); return `${pre}${np}${ext}${anc}${mid}${q1}${head}${q2}`; } if (!np) unresolved.push(`${f} ${page}${anc}`); return m; }
    const np = find(head, page);
    if (!np) { unresolved.push(`${f} ${page} "${head}"`); return m; }
    if (np === page) return m;
    changed++; touched.add(f);
    return `${pre}${np}${ext}${mid}${q1}${head}${q2}`;
  });
  if (apply && n !== t) writeFileSync(f, n);
}
console.log({ cites, changed, files: touched.size });
console.log(unresolved.join('\n'));
