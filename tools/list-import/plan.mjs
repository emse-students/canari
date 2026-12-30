/**
 * The planning half of the list import: pure functions, no network, no file system. Everything the
 * tool decides (what to create, what to skip, what to refuse) is decided HERE, from the parsed input
 * and the lists the server already holds, so a test proves it and the dry-run prints it.
 *
 * Model (docs/wiki/frontend/modules/associations.md, "Promo lists"): a list is an `associations` row
 * of `type = 'list'`. `parentAssociationId` is the GOVERNING BDE; `displayParentAssociationId` is the
 * label of the bureau (BDS or BDA) the list is SHOWN under, null for a BDE list. The bureau a list
 * belongs to is therefore `displayParentAssociationId ?? parentAssociationId`.
 */

/** The bureaux a list can be shown under. */
export const BUREAUX = ['BDE', 'BDS', 'BDA'];

/** The actions a row may carry. */
export const ACTIONS = ['create', 'set-promo'];

/** The header the input TSV must carry, in this order. */
export const COLUMNS = [
  'action',
  'bureau',
  'promo',
  'name',
  'logo_path',
  'current_name',
  'current_promo',
];

/**
 * Folds a list name for comparison: NFC, trimmed, inner whitespace collapsed, case folded. Two names
 * that differ only by case or spacing are the same list to a human, and to the server's slug.
 */
export function foldName(name) {
  return String(name ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Parses a promo cell: empty is "no promo" (null), otherwise an integer in the server's 1900-2100
 * range. Anything else throws, so a typo stops the dry-run instead of reaching a write.
 */
export function parsePromo(cell, where) {
  const text = String(cell ?? '').trim();
  if (text === '') return null;
  if (!/^\d{4}$/.test(text)) throw new Error(`${where}: promo "${text}" is not a four-digit year`);
  const year = Number(text);
  if (year < 1900 || year > 2100) throw new Error(`${where}: promo ${year} is outside 1900-2100`);
  return year;
}

/**
 * Parses the input TSV. `#` lines and blank lines are ignored; the first remaining line is the
 * header and must equal {@link COLUMNS}. Returns `{ rows, errors }`: every problem is collected, so
 * one dry-run names all of them.
 */
export function parseTsv(text) {
  const errors = [];
  const rows = [];
  const lines = String(text)
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line, i) => ({ line, no: i + 1 }))
    .filter(({ line }) => line.trim() !== '' && !line.trimStart().startsWith('#'));
  if (lines.length === 0) return { rows, errors: ['the input holds no header and no row'] };
  const header = lines[0].line.split('\t').map((c) => c.trim());
  if (header.join('\t') !== COLUMNS.join('\t')) {
    return { rows, errors: [`header must be exactly: ${COLUMNS.join(' <TAB> ')}`] };
  }
  for (const { line, no } of lines.slice(1)) {
    const cells = line.split('\t');
    const where = `line ${no}`;
    if (cells.length > COLUMNS.length) {
      errors.push(`${where}: ${cells.length} columns, expected ${COLUMNS.length}`);
      continue;
    }
    const cell = (name) => (cells[COLUMNS.indexOf(name)] ?? '').trim();
    try {
      const action = cell('action');
      if (!ACTIONS.includes(action))
        throw new Error(`${where}: action "${action}" is not create or set-promo`);
      const bureau = cell('bureau').toUpperCase();
      if (bureau !== '' && !BUREAUX.includes(bureau))
        throw new Error(`${where}: bureau "${bureau}" is not BDE, BDS or BDA`);
      const row = {
        line: no,
        action,
        bureau,
        promo: parsePromo(cell('promo'), where),
        name: cell('name'),
        logoPath: cell('logo_path'),
        currentName: cell('current_name'),
        currentPromo: parsePromo(cell('current_promo'), where),
      };
      if (action === 'create') {
        if (row.name === '') throw new Error(`${where}: create needs a name`);
        if (row.name.length > 100) throw new Error(`${where}: name is longer than 100 characters`);
        if (row.bureau === '') throw new Error(`${where}: create needs a bureau`);
        if (row.currentName !== '' || cells[COLUMNS.indexOf('current_promo')]?.trim()) {
          throw new Error(`${where}: current_name and current_promo belong to set-promo only`);
        }
      } else {
        if (row.currentName === '') throw new Error(`${where}: set-promo needs current_name`);
        if (row.logoPath !== '') throw new Error(`${where}: set-promo takes no logo_path`);
      }
      rows.push(row);
    } catch (e) {
      errors.push(e.message);
    }
  }
  return { rows, errors };
}

/** The bureau a stored list belongs to: the label when it has one, else the governing parent. */
export function bureauIdOf(list) {
  return list.displayParentAssociationId ?? list.parentAssociationId ?? null;
}

const describe = (name, promo) => `"${name}" (${promo ?? 'no promo'})`;

/**
 * Plans every row against the lists the server holds.
 *
 * @param rows        parsed rows ({@link parseTsv})
 * @param lists       the server's lists: `{ id, name, promo, parentAssociationId,
 *                    displayParentAssociationId, logoMediaId }`
 * @param bureaux     `{ BDE: {id, slug, name}, BDS: {...}, BDA: {...} }` (only those the input uses)
 * @returns `{ steps, problems }`. A problem is a reason the WHOLE run must not write anything: the
 *          caller refuses to execute while `problems` is non-empty (all-or-nothing before any write).
 *          Each step is `{ line, kind, ... }` with kind `create`, `attach-logo`, `skip` or
 *          `set-promo`; `writes` lists the HTTP calls the step will make, in order.
 */
export function planRows(rows, lists, bureaux) {
  const steps = [];
  const problems = [];
  const seenCreate = new Map();

  for (const row of rows) {
    const where = `line ${row.line}`;
    if (row.action === 'create') {
      const bureau = bureaux[row.bureau];
      if (!bureau) {
        problems.push(`${where}: bureau ${row.bureau} was not resolved to an association`);
        continue;
      }
      const key = `${foldName(row.name)}|${row.promo ?? ''}|${row.bureau}`;
      if (seenCreate.has(key)) {
        problems.push(
          `${where}: duplicates line ${seenCreate.get(key)} (same name, promo and bureau)`
        );
        continue;
      }
      seenCreate.set(key, row.line);
      const sameKey = lists.filter(
        (l) => foldName(l.name) === foldName(row.name) && (l.promo ?? null) === row.promo
      );
      const inBureau = sameKey.filter((l) => bureauIdOf(l) === bureau.id);
      const elsewhere = sameKey.filter((l) => bureauIdOf(l) !== bureau.id);
      if (inBureau.length > 1) {
        problems.push(
          `${where}: ${inBureau.length} lists already match ${describe(row.name, row.promo)} in ${row.bureau}`
        );
        continue;
      }
      if (inBureau.length === 1) {
        const existing = inBureau[0];
        if (row.logoPath !== '' && !existing.logoMediaId) {
          // The list exists but its logo never landed (an interrupted earlier run): finish that
          // one write, which is idempotent because the column it fills is empty.
          steps.push({
            line: row.line,
            kind: 'attach-logo',
            id: existing.id,
            name: row.name,
            logoPath: row.logoPath,
            writes: [`POST /api/associations/${existing.id}/logo`],
          });
        } else {
          steps.push({
            line: row.line,
            kind: 'skip',
            reason: 'already exists',
            id: existing.id,
            name: row.name,
          });
        }
        continue;
      }
      if (elsewhere.length > 0) {
        // Same name and promo under another bureau: either a different list that happens to share
        // its name, or this very list half-made by an interrupted run. A person decides.
        problems.push(
          `${where}: ${describe(row.name, row.promo)} already exists under another bureau (id ${elsewhere.map((l) => l.id).join(', ')}); remove the row or fix that list first`
        );
        continue;
      }
      const writes = [
        `POST /api/associations (type=list, promo=${row.promo ?? 'none'}, parent=${bureaux.BDE?.slug ?? 'BDE'})`,
      ];
      if (row.logoPath !== '') writes.push('POST /api/associations/<new id>/logo');
      if (row.bureau !== 'BDE')
        writes.push(`PUT /api/associations/spaces/dependencies/<new id> (label=${bureau.slug})`);
      steps.push({
        line: row.line,
        kind: 'create',
        name: row.name,
        promo: row.promo,
        bureau: row.bureau,
        logoPath: row.logoPath,
        writes,
      });
    } else {
      const matches = lists.filter(
        (l) =>
          foldName(l.name) === foldName(row.currentName) &&
          (l.promo ?? null) === row.currentPromo &&
          (row.bureau === '' || bureauIdOf(l) === bureaux[row.bureau]?.id)
      );
      if (matches.length === 1) {
        const target = matches[0];
        if ((target.promo ?? null) === row.promo) {
          steps.push({
            line: row.line,
            kind: 'skip',
            reason: 'promo already set',
            id: target.id,
            name: target.name,
          });
        } else {
          steps.push({
            line: row.line,
            kind: 'set-promo',
            id: target.id,
            name: target.name,
            from: target.promo ?? null,
            to: row.promo,
            writes: [`PATCH /api/associations/${target.id} {promo: ${row.promo ?? 'null'}}`],
          });
        }
        continue;
      }
      if (matches.length === 0) {
        // A rerun finds nothing at the OLD promo: that is done, not lost, when exactly one list
        // already carries the NEW promo under the same name.
        const done = lists.filter(
          (l) =>
            foldName(l.name) === foldName(row.currentName) &&
            (l.promo ?? null) === row.promo &&
            (row.bureau === '' || bureauIdOf(l) === bureaux[row.bureau]?.id)
        );
        if (done.length === 1 && row.promo !== row.currentPromo) {
          steps.push({
            line: row.line,
            kind: 'skip',
            reason: 'promo already set',
            id: done[0].id,
            name: done[0].name,
          });
          continue;
        }
        problems.push(`${where}: no list matches ${describe(row.currentName, row.currentPromo)}`);
        continue;
      }
      problems.push(
        `${where}: ${matches.length} lists match ${describe(row.currentName, row.currentPromo)} (ids ${matches.map((l) => l.id).join(', ')}); add the bureau column to tell them apart or fix the data`
      );
    }
  }

  // Two set-promo rows must never claim the same list.
  const claimed = new Map();
  for (const step of steps.filter((s) => s.kind === 'set-promo')) {
    if (claimed.has(step.id))
      problems.push(
        `line ${step.line}: list ${step.id} is already changed by line ${claimed.get(step.id)}`
      );
    else claimed.set(step.id, step.line);
  }
  return { steps, problems };
}

/**
 * A stable hash input for the dry-run output: the lines the dry-run prints, joined. The real pass
 * recomputes it from a FRESH plan and refuses when the operator's hash differs, so the pass can only
 * do what the operator read.
 */
export function planText(steps, bureaux) {
  const header = Object.entries(bureaux)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `bureau ${k} = ${v.slug} (${v.id})`);
  const body = steps.map((s) => {
    const label = `line ${s.line} ${s.kind}${s.id ? ` ${s.id}` : ''}${s.bureau ? ` [${s.bureau}]` : ''} ${JSON.stringify(s.name ?? '')}`;
    const detail = s.kind === 'skip' ? ` -> ${s.reason}` : '';
    const writes = (s.writes ?? []).map((w) => `\n    ${w}`).join('');
    return `${label}${detail}${writes}`;
  });
  return [...header, ...body].join('\n') + '\n';
}
