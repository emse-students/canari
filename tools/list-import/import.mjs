#!/usr/bin/env bun
/**
 * One-off import of historical campaign lists, through the REAL HTTP API (see README.md for why).
 *
 *   bun tools/list-import/import.mjs --input lists.tsv --logos ./logos --base https://<host> \
 *       --bde-slug <slug> --bds-slug <slug> --bda-slug <slug> --dry-run
 *   ... same arguments, with --confirm-plan <hash printed by the dry-run>
 *
 * The planning is `plan.mjs` (pure, tested). This file only reads the server, prints the plan and,
 * on a confirmed pass, performs the writes row by row, catching and logging each row.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { BUREAUX, parseTsv, planRows, planText } from './plan.mjs';

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_MIMES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

/** A refusal or failure of one API call, carrying its status so the caller can classify it. */
export class HttpError extends Error {
  constructor(status, method, path, body) {
    super(`${method} ${path} -> ${status} ${String(body).slice(0, 300)}`);
    this.status = status;
  }
}

const stamp = () => new Date().toISOString();

/**
 * Builds the API client. `fetchImpl` and `readToken` are injected so a test can drive the whole
 * execution without a network. The token is re-read per request: an access token is short-lived,
 * and the operator may refresh the file it lives in while a long pass runs.
 */
export function makeClient({ base, readToken, fetchImpl = fetch, log }) {
  return async function api(method, path, { json, form } = {}) {
    const headers = { Authorization: `Bearer ${readToken()}` };
    let body;
    if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) body = form;
    for (let attempt = 1; ; attempt++) {
      log(`[http] ${method} ${path}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
      const res = await fetchImpl(`${base}${path}`, { method, headers, body });
      if (res.status === 429 && attempt < 4) {
        const wait = Math.min(Number(res.headers.get('retry-after')) || 5, 60);
        log(`[http] 429 on ${method} ${path}, waiting ${wait}s`);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new HttpError(res.status, method, path, text);
      return text ? JSON.parse(text) : null;
    }
  };
}

/** Resolves each bureau the input uses (plus the BDE, which governs every list) by slug. */
export async function resolveBureaux(api, rows, slugs, log) {
  const used = new Set(['BDE', ...rows.filter((r) => r.action === 'create').map((r) => r.bureau)]);
  for (const r of rows) if (r.bureau) used.add(r.bureau);
  const out = {};
  for (const b of BUREAUX.filter((x) => used.has(x))) {
    const slug = slugs[b];
    if (!slug) throw new Error(`the input uses bureau ${b}: pass --${b.toLowerCase()}-slug`);
    log(`[resolve] ${b} by slug ${slug}`);
    const a = await api('GET', `/api/associations/slug/${encodeURIComponent(slug)}`);
    if (a?.type !== 'association')
      throw new Error(`slug ${slug} is a ${a?.type}, a bureau must be an association`);
    out[b] = { id: a.id, slug: a.slug, name: a.name };
  }
  return out;
}

/** Checks every logo file the plan will upload: present, a supported type, within the 2 MB ceiling. */
export function logoProblems(steps, logosDir) {
  const problems = [];
  for (const s of steps.filter((x) => x.logoPath)) {
    const full = resolve(logosDir, s.logoPath);
    if (!full.startsWith(resolve(logosDir) + sep)) {
      problems.push(`line ${s.line}: logo ${s.logoPath} leaves the logos directory`);
      continue;
    }
    if (!LOGO_MIMES[extname(full).toLowerCase()]) {
      problems.push(`line ${s.line}: logo ${s.logoPath} is not png, jpg or webp`);
      continue;
    }
    try {
      const size = statSync(full).size;
      if (size > LOGO_MAX_BYTES)
        problems.push(`line ${s.line}: logo ${s.logoPath} is ${size} bytes, over 2 MB`);
      if (size === 0) problems.push(`line ${s.line}: logo ${s.logoPath} is empty`);
    } catch {
      problems.push(`line ${s.line}: logo file ${s.logoPath} not found`);
    }
  }
  return problems;
}

/** The first 16 hex digits of the sha256 of the printed plan: what the operator gives back. */
export const planHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

async function uploadLogo(api, id, logosDir, logoPath) {
  const full = resolve(logosDir, logoPath);
  const form = new FormData();
  form.append(
    'file',
    new Blob([readFileSync(full)], { type: LOGO_MIMES[extname(full).toLowerCase()] }),
    'logo'
  );
  return api('POST', `/api/associations/${id}/logo`, { form });
}

/**
 * Performs one planned step. Each phase of a create logs on its own, so a failure halfway names the
 * id the half-made list already has (a rerun then reports it, see README "Recovering").
 */
export async function executeStep(api, step, ctx, log) {
  if (step.kind === 'create') {
    const created = await api('POST', '/api/associations', {
      json: {
        name: step.name,
        type: 'list',
        ...(step.promo !== null ? { promo: step.promo } : {}),
        parentAssociationId: ctx.bureaux.BDE.id,
      },
    });
    log(`[create] line ${step.line} created ${created.id} slug ${created.slug}`);
    try {
      if (step.logoPath) {
        await uploadLogo(api, created.id, ctx.logosDir, step.logoPath);
        log(`[logo] line ${step.line} logo attached to ${created.id}`);
      }
      if (step.bureau !== 'BDE') {
        await api('PUT', `/api/associations/spaces/dependencies/${created.id}`, {
          json: {
            parentAssociationId: ctx.bureaux.BDE.id,
            displayParentAssociationId: ctx.bureaux[step.bureau].id,
          },
        });
        log(`[label] line ${step.line} ${created.id} shown under ${ctx.bureaux[step.bureau].slug}`);
      }
    } catch (e) {
      e.halfMadeId = created.id;
      throw e;
    }
  } else if (step.kind === 'attach-logo') {
    await uploadLogo(api, step.id, ctx.logosDir, step.logoPath);
    log(`[logo] line ${step.line} logo attached to existing ${step.id}`);
  } else if (step.kind === 'set-promo') {
    await api('PATCH', `/api/associations/${step.id}`, { json: { promo: step.to } });
    log(`[promo] line ${step.line} ${step.id}: ${step.from ?? 'none'} -> ${step.to ?? 'none'}`);
  }
}

/**
 * The whole run. Returns the process exit code: 0 clean, 1 a row failed or a problem stopped it,
 * 2 bad arguments. `deps` lets a test inject the client, the clock-free log and the file reader.
 */
export async function run(argv, deps = {}) {
  const log = deps.log ?? ((m) => console.log(`${stamp()} ${m}`));
  const { values } = parseArgs({
    args: argv,
    options: {
      input: { type: 'string' },
      logos: { type: 'string', default: '.' },
      base: { type: 'string' },
      'bde-slug': { type: 'string' },
      'bds-slug': { type: 'string' },
      'bda-slug': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'confirm-plan': { type: 'string' },
    },
  });
  log(`[run] start dry-run=${values['dry-run']} input=${values.input}`);
  if (!values.input || !values.base) {
    log('[run] --input and --base are required');
    return 2;
  }
  if (!values['dry-run'] && !values['confirm-plan']) {
    log('[run] a real pass needs --confirm-plan <hash from a dry-run of the same input>');
    return 2;
  }
  const readToken =
    deps.readToken ??
    (() => {
      const t = process.env.CANARI_ADMIN_TOKEN_FILE
        ? readFileSync(process.env.CANARI_ADMIN_TOKEN_FILE, 'utf8').trim()
        : process.env.CANARI_ADMIN_TOKEN?.trim();
      if (!t) throw new Error('set CANARI_ADMIN_TOKEN or CANARI_ADMIN_TOKEN_FILE');
      return t;
    });
  const api = deps.api ?? makeClient({ base: values.base.replace(/\/$/, ''), readToken, log });

  const parsed = parseTsv(readFileSync(values.input, 'utf8'));
  if (parsed.errors.length > 0) {
    for (const e of parsed.errors) log(`[input] ERROR ${e}`);
    return 1;
  }
  const slugs = { BDE: values['bde-slug'], BDS: values['bds-slug'], BDA: values['bda-slug'] };
  let bureaux;
  let lists;
  try {
    bureaux = await resolveBureaux(api, parsed.rows, slugs, log);
    lists = await api('GET', '/api/associations?type=list&scope=all');
    log(`[read] ${lists.length} lists on the server`);
  } catch (e) {
    log(`[run] ERROR reading the server: ${e.message}`);
    return 1;
  }
  const { steps, problems } = planRows(parsed.rows, lists, bureaux);
  problems.push(...logoProblems(steps, values.logos));
  const text = planText(steps, bureaux);
  const hash = planHash(text);
  process.stdout.write(`\n${text}\n`);
  const counts = (k) => steps.filter((s) => s.kind === k).length;
  log(
    `[plan] create=${counts('create')} attach-logo=${counts('attach-logo')} set-promo=${counts('set-promo')} skip=${counts('skip')} problems=${problems.length}`
  );
  for (const p of problems) log(`[plan] PROBLEM ${p}`);
  if (problems.length > 0) {
    log('[run] refused: nothing was written (a problem stops the whole run before any write)');
    return 1;
  }
  log(`[plan] hash ${hash}`);
  if (values['dry-run']) {
    log('[run] dry-run: nothing was written');
    return 0;
  }
  if (values['confirm-plan'] !== hash) {
    log(
      `[run] refused: --confirm-plan ${values['confirm-plan']} is not the hash of this plan (${hash}); the server or the input changed since the dry-run`
    );
    return 1;
  }

  const ctx = { bureaux, logosDir: values.logos };
  const done = { created: 0, logos: 0, promos: 0, skipped: 0, failed: 0 };
  for (const step of steps) {
    log(`[row] line ${step.line} ${step.kind} ${JSON.stringify(step.name ?? '')}`);
    if (step.kind === 'skip') {
      log(`[row] line ${step.line} skipped: ${step.reason}`);
      done.skipped++;
      continue;
    }
    try {
      await executeStep(api, step, ctx, log);
      if (step.kind === 'create') done.created++;
      else if (step.kind === 'attach-logo') done.logos++;
      else done.promos++;
    } catch (e) {
      done.failed++;
      log(
        `[row] line ${step.line} FAILED${e.halfMadeId ? ` (list ${e.halfMadeId} was created, finish it by hand)` : ''}: ${e.message}`
      );
      if (e instanceof HttpError && (e.status === 401 || e.status === 403)) {
        log(
          '[run] the account or its token is refused: stopping, every later row would fail the same way'
        );
        break;
      }
    }
  }
  log(
    `[summary] created=${done.created} logos=${done.logos} promos=${done.promos} skipped=${done.skipped} failed=${done.failed}`
  );
  return done.failed > 0 ? 1 : 0;
}

if (import.meta.main) {
  process.exit(await run(process.argv.slice(2)));
}
