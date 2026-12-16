/**
 * `swallowed.ts` MUST NOT REACH THE PARAGLIDE CATALOGUE. It is imported by the earliest chunks
 * (`routes/+layout.ts`, `hex.ts`, the outbox), and `apiRefusal.ts` pulls every generated message
 * module, so one careless import there put the whole catalogue in front of the first paint
 * (`apiRefusalError.ts` carries the same warning). The class alone, from `apiRefusalError.ts`, is
 * all it needs to read a status. The guard is the static closure, read as text, like
 * `appVersion.importClosure.test.ts`.
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { staticClosure } from '../../test/importClosure';

const lib = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('the static import closure of swallowed.ts', () => {
  it('never contains the message catalogue or the module that imports it', () => {
    const closure = staticClosure(join(lib, 'utils/swallowed.ts'), lib);
    expect(closure).toContain('utils/swallowed.ts');
    expect(closure).toContain('utils/apiRefusalError.ts');
    expect(closure).not.toContain('utils/apiRefusal.ts');
    // The module that imports the catalogue, so the test fails on a checkout where paraglide/ is not generated.
    expect(closure).not.toContain('utils/refusalCodes.ts');
    expect(closure.filter((f) => f.startsWith('paraglide/'))).toEqual([]);
  });
});
