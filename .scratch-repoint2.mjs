import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
const apply = process.argv.includes('--apply');
const slug = (h) => h.replace(/`/g, '').toLowerCase().replace(/[^a-z0-9 _-]/g, '').replace(/ /g, '-');
const OLD = ['chat-delivery','chat-gateway','social-service','reels','media-service','media-streaming-upload','lives','call-service','core-service','nestjs-framework'];
const pages = readdirSync('docs/wiki/services').filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
const heads = {};
for (const p of pages) heads[p] = readFileSync(`docs/wiki/services/${p}.md`, 'utf8').split('\n').filter((l) => /^#{1,6} /.test(l)).map((l) => slug(l.replace(/^#+ /, '')));
// heading text (old) -> [page, heading] for headings that no longer exist verbatim
const MANUAL = [
  [/^Serving a segment$/, 'lives-viewers', 'The segment fetch is the same request for every viewer'],
  [/^Live chat( and floating reactions)?$/, 'lives-chat', 'How it works today'],
  [/^Moderation$/, 'lives-moderation', 'The cut'],
  [/^The API contract$/, 'lives', 'The API'],
  [/^The adversarial review$/, 'lives-chat', 'The seal (C12) and what it does not protect'],
  [/^Slice 4$/, 'media-state-postgres', 'Moving the state to Postgres (owner, 2026-12-05)'],
  [/^Slice 3: the upload sessions$/, 'media-state-postgres', 'Moving the state to Postgres (owner, 2026-12-05)'],
  [/^Slice 2: the upload ledger$/, 'media-state-postgres', 'Moving the state to Postgres (owner, 2026-12-05)'],
  [/^Slice 5$/, 'media-state-postgres', 'Slice 5: the flip (built 2026-12-07)'],
  [/^Moving the state to Postgres$/, 'media-state-postgres', 'Moving the state to Postgres (owner, 2026-12-05)'],
  [/^The writer flip$/, 'media-segmented-format', 'The writer switch'],
  [/^A reported chat line is kept until handled$/, 'lives-moderation', 'A reported chat line'],
  [/^Mentions in the live chat$/, 'lives-chat', 'Mentions'],
  [/^One lifetime$/, 'core-service', 'Tokens and sessions'],
];
const find = (text, preferred) => {
  const s = slug(text);
  const hit = (p) => heads[p].some((h) => h === s || h.startsWith(s));
  if (hit(preferred)) return [preferred, null];
  const p = pages.find(hit);
  return [p ?? null, null];
};
const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\0').filter((f) => f && !f.endsWith('.md') && !f.endsWith('.sql') && !/\.(png|jpg|jpeg|gif|webp|woff2?|ico|lock|svg|mp3|mp4|ogg|wav|zip|jar)$/.test(f));
const re = new RegExp(`docs/wiki/services/(${OLD.join('|')})\\.md(#[A-Za-z0-9_-]+)?((?:[^"\\n]|\\n[ \\t]*[*#/\\\\]*[ \\t]*){0,60}?)"((?:[^"\\n]|\\n[ \\t]*[*#/\\\\]*[ \\t]*){3,100}?)"`, 'g');
let cites = 0, changed = 0; const touched = new Set(), unresolved = [];
for (const f of files) {
  let t; try { t = readFileSync(f, 'utf8'); } catch { continue; }
  if (!t.includes('docs/wiki/services/')) continue;
  const n = t.replace(re, (m, page, anc, mid, headRaw) => {
    cites++;
    const head = headRaw.replace(/\n[ \t]*[*#/\\]*[ \t]*/g, ' ').trim();
    if (anc) return m;
    for (const [rx, np, nh] of MANUAL) if (rx.test(head) && (page === 'lives' || page === 'media-service' || page === 'core-service')) { if (np === page && nh === head) return m; changed++; touched.add(f); return m.replace(`services/${page}.md`, `services/${np}.md`).replace(headRaw, nh); }
    const [np] = find(head, page);
    if (!np) { unresolved.push(`${f} ${page} "${head}"`); return m; }
    if (np === page) return m;
    changed++; touched.add(f);
    return m.replace(`services/${page}.md`, `services/${np}.md`);
  });
  if (apply && n !== t) writeFileSync(f, n);
}
console.log({ cites, changed, files: touched.size }); console.log(unresolved.join('\n'));
