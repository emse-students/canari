/// <reference types="jest" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EntityManager } from 'typeorm';
import { MAIL_CLASSES, readMailAccess } from './mail-access';

/** Who may use the Gravatar relay: the Mail switch on, and a stored class that admits (D14, C33). */
describe('readMailAccess', () => {
  const manager = (row: Record<string, unknown> | undefined) => {
    const query = jest.fn().mockResolvedValue(row ? [row] : []);
    return { manager: { query } as unknown as EntityManager, query };
  };

  it('equals libs/contracts/mail-domains.json, the classes every other side is held to', () => {
    const contract = JSON.parse(
      readFileSync(join(__dirname, '../../../../libs/contracts/mail-domains.json'), 'utf8')
    ) as { classes: Record<string, string> };
    expect([...MAIL_CLASSES].sort()).toEqual([...new Set(Object.values(contract.classes))].sort());
  });

  it('opens for a student or a staff account while mail_mode is on', async () => {
    for (const mailClass of MAIL_CLASSES) {
      const { manager: m, query } = manager({ mailMode: 'on', mailClass });
      await expect(readMailAccess(m, 'me')).resolves.toBe('open');
      expect(query.mock.calls[0][1]).toEqual(['me']);
    }
  });

  it('is closed while mail_mode is off, or the row is missing, whatever the class', async () => {
    await expect(
      readMailAccess(manager({ mailMode: 'off', mailClass: 'student' }).manager, 'me')
    ).resolves.toBe('mail-off');
    await expect(readMailAccess(manager(undefined).manager, 'me')).resolves.toBe('mail-off');
  });

  it('refuses NULL, the stored "none" fact and any unknown value', async () => {
    for (const mailClass of [null, 'none', 'admin', 1]) {
      await expect(
        readMailAccess(manager({ mailMode: 'on', mailClass }).manager, 'me')
      ).resolves.toBe('no-class');
    }
  });
});
