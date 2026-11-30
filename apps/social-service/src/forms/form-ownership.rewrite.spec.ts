import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { managesForm, rewritesForm, type MayAct } from './form-ownership';

/**
 * Decision 8 of `docs/wiki/moderation-authority.md` (owner, 2026-11-15): REWRITING a form (its text,
 * questions, images) is the organiser's own; REGULATING it (close, delete, read the answers) keeps
 * the platform admin and the parent BDE's super-admin. A fake `mayAct` with the REAL three tiers, so
 * the spec pins which tier each question reads, not a stub of the answer.
 */
describe('rewritesForm and managesForm - the two halves of the form write gate', () => {
  const ASSO = 'asso-1';
  const MEMBER = 'u-member';
  const SUPER = 'u-parent-super-admin';
  const ADMIN = 'u-platform-admin';
  const OWNER = 'u-owner';

  const mayAct: MayAct = jest.fn(async (userId, associationId, flag, opts) => {
    if (opts?.isGlobalAdmin) return true;
    if (!opts?.withoutGoverningBde && userId === SUPER) return true;
    return (
      associationId === ASSO && userId === MEMBER && flag === AssociationPermissionFlag.MANAGE_FORMS
    );
  });

  const assoForm = { associationId: ASSO, ownerId: 'u-creator' };
  const personalForm = { associationId: null, ownerId: OWNER };

  it('lets the organiser`s MANAGE_FORMS member rewrite and regulate', async () => {
    await expect(rewritesForm(assoForm, { userId: MEMBER }, mayAct)).resolves.toBe(true);
    await expect(
      managesForm(assoForm, { userId: MEMBER, isGlobalAdmin: false }, mayAct)
    ).resolves.toBe(true);
  });

  it('refuses the parent super-admin a rewrite and keeps its regulation', async () => {
    await expect(rewritesForm(assoForm, { userId: SUPER }, mayAct)).resolves.toBe(false);
    await expect(
      managesForm(assoForm, { userId: SUPER, isGlobalAdmin: false }, mayAct)
    ).resolves.toBe(true);
  });

  it('refuses the platform admin a rewrite of either kind of form and keeps its regulation', async () => {
    await expect(rewritesForm(assoForm, { userId: ADMIN }, mayAct)).resolves.toBe(false);
    await expect(rewritesForm(personalForm, { userId: ADMIN }, mayAct)).resolves.toBe(false);
    await expect(
      managesForm(personalForm, { userId: ADMIN, isGlobalAdmin: true }, mayAct)
    ).resolves.toBe(true);
  });

  it('lets a personal form`s owner rewrite it, and nobody else', async () => {
    await expect(rewritesForm(personalForm, { userId: OWNER }, mayAct)).resolves.toBe(true);
    await expect(rewritesForm(personalForm, { userId: MEMBER }, mayAct)).resolves.toBe(false);
  });

  it('refuses the creator who does not hold the flag, and an anonymous caller', async () => {
    await expect(rewritesForm(assoForm, { userId: 'u-creator' }, mayAct)).resolves.toBe(false);
    await expect(rewritesForm(assoForm, undefined, mayAct)).resolves.toBe(false);
  });
});
