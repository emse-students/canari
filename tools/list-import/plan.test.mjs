import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeStep, logoProblems, planHash, run } from './import.mjs';
import { COLUMNS, bureauIdOf, foldName, parseTsv, planRows, planText } from './plan.mjs';

// Fictional lists and ids only: the repository is public.
const BUREAUX = {
  BDE: { id: 'bde-id', slug: 'bde-x', name: 'BDE X' },
  BDS: { id: 'bds-id', slug: 'bds-x', name: 'BDS X' },
  BDA: { id: 'bda-id', slug: 'bda-x', name: 'BDA X' },
};
const header = COLUMNS.join('\t');
const tsv = (...lines) => [header, ...lines].join('\n');
const list = (over) => ({
  id: 'l1',
  name: 'Liste Aurore',
  promo: 2019,
  parentAssociationId: 'bde-id',
  displayParentAssociationId: null,
  logoMediaId: null,
  ...over,
});

describe('parseTsv', () => {
  test('reads a create and a set-promo row, ignoring comments and blank lines', () => {
    const { rows, errors } = parseTsv(
      tsv(
        '# a comment',
        '',
        'create\tBDS\t2019\tListe Aurore\taurore.png\t\t',
        'set-promo\t\t2020\t\t\tListe Zenith\t2019'
      )
    );
    expect(errors).toEqual([]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      action: 'create',
      bureau: 'BDS',
      promo: 2019,
      logoPath: 'aurore.png',
    });
    expect(rows[1]).toMatchObject({
      action: 'set-promo',
      promo: 2020,
      currentName: 'Liste Zenith',
      currentPromo: 2019,
    });
  });

  test('an empty promo is null, a parody list', () => {
    const { rows } = parseTsv(tsv('create\tBDE\t\tListe Parodie\t\t\t'));
    expect(rows[0].promo).toBeNull();
  });

  test('every bad row is reported, not only the first', () => {
    const { errors } = parseTsv(
      tsv(
        'create\tXYZ\t2019\tA\t\t\t',
        'create\tBDE\t19\tB\t\t\t',
        'create\tBDE\t2019\t\t\t\t',
        'drop\tBDE\t\tC\t\t\t',
        'set-promo\t\t2020\t\t\t\t'
      )
    );
    expect(errors).toHaveLength(5);
  });

  test('a wrong header is refused', () => {
    expect(parseTsv('action\tname\n').errors[0]).toContain('header must be exactly');
  });
});

describe('planRows - create', () => {
  const create = (name, promo, bureau, logo = '') => ({
    line: 2,
    action: 'create',
    bureau,
    promo,
    name,
    logoPath: logo,
    currentName: '',
    currentPromo: null,
  });

  test('a new list is created, labelled under its bureau, with its logo', () => {
    const { steps, problems } = planRows([create('Liste Nova', 2021, 'BDA', 'n.png')], [], BUREAUX);
    expect(problems).toEqual([]);
    expect(steps[0].kind).toBe('create');
    expect(steps[0].writes).toHaveLength(3);
    expect(steps[0].writes[2]).toContain('label=bda-x');
  });

  test('a BDE list takes no label write', () => {
    const { steps } = planRows([create('Liste Nova', 2021, 'BDE')], [], BUREAUX);
    expect(steps[0].writes).toHaveLength(1);
  });

  test('the same (name, promo, bureau) already on the server is skipped, never duplicated', () => {
    const existing = list({ displayParentAssociationId: 'bds-id' });
    const { steps, problems } = planRows(
      [create('  liste   AURORE ', 2019, 'BDS')],
      [existing],
      BUREAUX
    );
    expect(problems).toEqual([]);
    expect(steps[0]).toMatchObject({ kind: 'skip', id: 'l1' });
  });

  test('an existing list missing its logo gets only the logo write', () => {
    const existing = list({ displayParentAssociationId: 'bds-id' });
    const { steps } = planRows([create('Liste Aurore', 2019, 'BDS', 'a.png')], [existing], BUREAUX);
    expect(steps[0]).toMatchObject({ kind: 'attach-logo', id: 'l1' });
  });

  test('the same name and promo under another bureau stops the run', () => {
    const { problems } = planRows([create('Liste Aurore', 2019, 'BDS')], [list()], BUREAUX);
    expect(problems[0]).toContain('another bureau');
  });

  test('two rows with the same key stop the run', () => {
    const { problems } = planRows(
      [create('Liste Nova', 2021, 'BDS'), { ...create('liste nova', 2021, 'BDS'), line: 3 }],
      [],
      BUREAUX
    );
    expect(problems[0]).toContain('duplicates line 2');
  });

  test('a different promo is a different list', () => {
    const { steps } = planRows([create('Liste Aurore', 2020, 'BDE')], [list()], BUREAUX);
    expect(steps[0].kind).toBe('create');
  });
});

describe('planRows - set-promo', () => {
  const setPromo = (currentName, currentPromo, promo, bureau = '') => ({
    line: 5,
    action: 'set-promo',
    bureau,
    promo,
    name: '',
    logoPath: '',
    currentName,
    currentPromo,
  });

  test('exactly one match is changed', () => {
    const { steps, problems } = planRows([setPromo('Liste Aurore', 2019, 2020)], [list()], BUREAUX);
    expect(problems).toEqual([]);
    expect(steps[0]).toMatchObject({ kind: 'set-promo', id: 'l1', from: 2019, to: 2020 });
  });

  test('zero matches stops the run', () => {
    const { problems } = planRows([setPromo('Liste Inconnue', 2019, 2020)], [list()], BUREAUX);
    expect(problems[0]).toContain('no list matches');
  });

  test('two matches stop the run, naming both ids', () => {
    const { problems } = planRows(
      [setPromo('Liste Aurore', 2019, 2020)],
      [list(), list({ id: 'l2', displayParentAssociationId: 'bds-id' })],
      BUREAUX
    );
    expect(problems[0]).toContain('2 lists match');
    expect(problems[0]).toContain('l2');
  });

  test('the bureau column tells two homonyms apart', () => {
    const { steps, problems } = planRows(
      [setPromo('Liste Aurore', 2019, 2020, 'BDS')],
      [list(), list({ id: 'l2', displayParentAssociationId: 'bds-id' })],
      BUREAUX
    );
    expect(problems).toEqual([]);
    expect(steps[0].id).toBe('l2');
  });

  test('a rerun is a skip: the old promo is gone but the new one is there', () => {
    const { steps, problems } = planRows(
      [setPromo('Liste Aurore', 2019, 2020)],
      [list({ promo: 2020 })],
      BUREAUX
    );
    expect(problems).toEqual([]);
    expect(steps[0].kind).toBe('skip');
  });

  test('clearing a promo is a write to null', () => {
    const { steps } = planRows([setPromo('Liste Aurore', 2019, null)], [list()], BUREAUX);
    expect(steps[0]).toMatchObject({ kind: 'set-promo', to: null });
  });

  test('two rows may not change the same list', () => {
    const rows = [
      setPromo('Liste Aurore', 2019, 2020),
      { ...setPromo('Liste Aurore', 2019, 2021), line: 6 },
    ];
    expect(
      planRows(rows, [list()], BUREAUX).problems.some((p) => p.includes('already changed'))
    ).toBe(true);
  });
});

describe('helpers', () => {
  test('foldName ignores case, accents form and spacing', () => {
    expect(foldName(' Liste  \u00c9clat ')).toBe(foldName('liste e\u0301clat'));
  });
  test('bureauIdOf prefers the label over the parent', () => {
    expect(bureauIdOf(list({ displayParentAssociationId: 'bds-id' }))).toBe('bds-id');
    expect(bureauIdOf(list())).toBe('bde-id');
  });
  test('the plan text, hence its hash, changes with the plan', () => {
    const a = planRows(
      [
        {
          line: 2,
          action: 'create',
          bureau: 'BDE',
          promo: 2021,
          name: 'L',
          logoPath: '',
          currentName: '',
          currentPromo: null,
        },
      ],
      [],
      BUREAUX
    );
    const b = planRows(
      [
        {
          line: 2,
          action: 'create',
          bureau: 'BDE',
          promo: 2022,
          name: 'L',
          logoPath: '',
          currentName: '',
          currentPromo: null,
        },
      ],
      [],
      BUREAUX
    );
    expect(planHash(planText(a.steps, BUREAUX))).not.toBe(planHash(planText(b.steps, BUREAUX)));
  });
});

describe('logoProblems', () => {
  test('a missing file, a wrong type and an escaping path are all named', () => {
    const dir = mkdtempSync(join(tmpdir(), 'list-import-'));
    writeFileSync(join(dir, 'ok.png'), 'x');
    writeFileSync(join(dir, 'bad.gif'), 'x');
    const steps = ['ok.png', 'missing.png', 'bad.gif', '../escape.png'].map((logoPath, i) => ({
      line: i,
      logoPath,
    }));
    const problems = logoProblems(steps, dir);
    expect(problems).toHaveLength(3);
  });
});

/** A fake server holding lists in memory, answering the routes the tool uses. */
function fakeServer(initial = []) {
  const state = { lists: [...initial], calls: [], seq: 0 };
  const api = async (method, path, opts = {}) => {
    state.calls.push(`${method} ${path}`);
    if (path.startsWith('/api/associations/slug/')) {
      const slug = path.split('/').pop();
      const b = Object.values(BUREAUX).find((x) => x.slug === slug);
      return { ...b, type: 'association' };
    }
    if (path.startsWith('/api/associations?type=list')) return state.lists;
    if (method === 'POST' && path === '/api/associations') {
      const row = {
        id: `new${++state.seq}`,
        slug: `s${state.seq}`,
        name: opts.json.name,
        promo: opts.json.promo ?? null,
        parentAssociationId: opts.json.parentAssociationId,
        displayParentAssociationId: null,
        logoMediaId: null,
      };
      state.lists.push(row);
      return row;
    }
    const id = path.endsWith('/logo') ? path.split('/')[3] : path.split('/').pop();
    const row = state.lists.find((l) => l.id === id);
    if (method === 'POST' && path.endsWith('/logo')) row.logoMediaId = 'media';
    else if (method === 'PUT')
      row.displayParentAssociationId = opts.json.displayParentAssociationId;
    else if (method === 'PATCH') row.promo = opts.json.promo;
    return row;
  };
  return { state, api };
}

describe('run - end to end against a fake server', () => {
  const dir = mkdtempSync(join(tmpdir(), 'list-import-run-'));
  writeFileSync(join(dir, 'a.png'), 'x');
  const input = join(dir, 'in.tsv');
  writeFileSync(
    input,
    tsv('create\tBDS\t2019\tListe Aurore\ta.png\t\t', 'set-promo\t\t2020\t\t\tListe Zenith\t2019')
  );
  const args = (...more) => [
    '--input',
    input,
    '--logos',
    dir,
    '--base',
    'http://x',
    '--bde-slug',
    'bde-x',
    '--bds-slug',
    'bds-x',
    ...more,
  ];
  const seed = () => [list({ id: 'z1', name: 'Liste Zenith', promo: 2019 })];
  const quiet = { log: () => {} };

  test('a dry run writes nothing and a real pass without the hash is refused', async () => {
    const { state, api } = fakeServer(seed());
    expect(await run(args('--dry-run'), { ...quiet, api })).toBe(0);
    expect(
      state.calls.some(
        (c) =>
          c.startsWith('POST /api/associations') || c.startsWith('PUT') || c.startsWith('PATCH')
      )
    ).toBe(false);
    expect(await run(args(), { ...quiet, api })).toBe(2);
  });

  test('a wrong hash is refused before any write', async () => {
    const { state, api } = fakeServer(seed());
    expect(await run(args('--confirm-plan', 'deadbeefdeadbeef'), { ...quiet, api })).toBe(1);
    expect(state.calls.some((c) => c.startsWith('PATCH'))).toBe(false);
  });

  test('the confirmed pass writes, and the second pass writes nothing more', async () => {
    const { state, api } = fakeServer(seed());
    const captured = [];
    const hashOf = async () => {
      const lines = [];
      await run(args('--dry-run'), { log: (m) => lines.push(m), api });
      return lines.find((l) => l.includes('[plan] hash')).split('hash ')[1];
    };
    expect(
      await run(args('--confirm-plan', await hashOf()), { log: (m) => captured.push(m), api })
    ).toBe(0);
    expect(state.lists.find((l) => l.name === 'Liste Aurore')).toMatchObject({
      promo: 2019,
      displayParentAssociationId: 'bds-id',
      logoMediaId: 'media',
    });
    expect(state.lists.find((l) => l.id === 'z1').promo).toBe(2020);
    expect(captured.at(-1)).toContain('created=1 logos=0 promos=1 skipped=0 failed=0');

    const writesBefore = state.calls.filter((c) => !c.startsWith('GET')).length;
    expect(await run(args('--confirm-plan', await hashOf()), { ...quiet, api })).toBe(0);
    expect(state.calls.filter((c) => !c.startsWith('GET')).length).toBe(writesBefore);
    expect(state.lists).toHaveLength(2);
  });

  test('a problem in the plan refuses the whole run, even the rows that were fine', async () => {
    const { state, api } = fakeServer([]);
    expect(await run(args('--dry-run'), { ...quiet, api })).toBe(1);
    expect(state.lists).toHaveLength(0);
  });

  test('a 403 on a row stops the pass instead of repeating it', async () => {
    const { state, api: inner } = fakeServer(seed());
    const { HttpError } = await import('./import.mjs');
    const api = async (m, p, o) => {
      if (m === 'POST' && p === '/api/associations') throw new HttpError(403, m, p, 'no');
      return inner(m, p, o);
    };
    const lines = [];
    const hashLines = [];
    await run(args('--dry-run'), { log: (x) => hashLines.push(x), api });
    const hash = hashLines.find((l) => l.includes('[plan] hash')).split('hash ')[1];
    expect(await run(args('--confirm-plan', hash), { log: (x) => lines.push(x), api })).toBe(1);
    expect(lines.some((l) => l.includes('stopping'))).toBe(true);
    expect(state.calls.some((c) => c.startsWith('PATCH'))).toBe(false);
  });
});

describe('executeStep', () => {
  test('a failure after the create names the half-made list', async () => {
    const calls = [];
    const api = async (method, path) => {
      calls.push(`${method} ${path}`);
      if (method === 'PUT') throw new Error('boom');
      return { id: 'half', slug: 's' };
    };
    const step = { line: 2, kind: 'create', name: 'L', promo: null, bureau: 'BDS', logoPath: '' };
    await expect(
      executeStep(api, step, { bureaux: BUREAUX, logosDir: '.' }, () => {})
    ).rejects.toMatchObject({ halfMadeId: 'half' });
  });
});
