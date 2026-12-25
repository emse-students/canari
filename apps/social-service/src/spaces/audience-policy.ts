import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { hasCampus, type Grid } from '../grid/grid';
import type { SpaceCampus } from './space.entity';

/** The pure shape of a rule, kept apart from `spaces.service.ts` so this file imports nothing of it. */
interface RuleLike {
  formation: string | null;
  campus: string | null;
}

/**
 * THE TYPED REFUSALS OF AN AUDIENCE WRITE (WP-A of the audiences chantier, user 2026-10-07).
 * Classified at the throw: a client reads `code`, never the message.
 */
export const AUDIENCE_ERROR = {
  /** An `everyone` (no-campus) rule on anything but an institution (decision 6). */
  EVERYONE_INSTITUTION_ONLY: 'AUDIENCE_EVERYONE_INSTITUTION_ONLY',
  /** The creator has no campus on their profile: the default cannot be computed (decision 5). */
  CREATOR_CAMPUS_REQUIRED: 'AUDIENCE_CREATOR_CAMPUS_REQUIRED',
  /** A BDE star touching an institution (decision 7). */
  INSTITUTION_ADMIN_ONLY: 'AUDIENCE_INSTITUTION_ADMIN_ONLY',
  /**
   * A BDE star touching a space it does not govern, on the entity's current rules or the new ones.
   * The name predates the per-space bound (2026-11-02) and is kept: clients read it.
   */
  OUTSIDE_BDE_CAMPUS: 'AUDIENCE_OUTSIDE_BDE_CAMPUS',
  /**
   * A BDE star adding or removing a rule that exceeds the spaces it governs - a whole-campus rule
   * over a campus it shares, say (owner, 2026-11-03: "Lire tout, modifier dans ses espaces"). Such
   * a rule is the platform admin's to widen or remove; the star leaves it as it is.
   */
  RULE_BEYOND_BDE_SPACES: 'AUDIENCE_RULE_BEYOND_BDE_SPACES',
  /** Neither a global admin nor the holder of MANAGE_ASSO in any BDE. */
  ADMIN_OR_BDE_REQUIRED: 'AUDIENCE_ADMIN_OR_BDE_REQUIRED',
  /** Rules on two campuses on anything but an institution (decision 3). */
  ONE_CAMPUS_ONLY: 'AUDIENCE_ONE_CAMPUS_ONLY',
  /**
   * A creation under a parent that addresses two campuses, by a creator whose profile names
   * neither: the default cannot pick the campus. A platform admin creates it with a placement.
   */
  DEFAULT_CAMPUS_UNDECIDED: 'AUDIENCE_DEFAULT_CAMPUS_UNDECIDED',
} as const;

/**
 * Does the rule reach EVERY campus? A rule with no campus does, whatever its formation: it is the
 * `everyone` of decision 1 (and a formation across campuses is the multi-campus audience decision 3
 * rules out on one entity). Only an institution may hold one.
 */
export function isEveryoneRule(rule: RuleLike): boolean {
  return rule.campus === null;
}

/**
 * What the TYPE of an entity allows its audience to be, on EVERY audience write and at creation, for
 * a platform admin too - the UI hiding a preset is not the rule, so a hand-written request is
 * refused here. Anything that is not an institution (an association, a list, whatever type comes
 * next) addresses ONE campus:
 * - no `everyone` rule (decision 6);
 * - no rules on two campuses (decision 3: an association present on two campuses is TWO
 *   associations, partners on a shared event - never one entity with a multi-campus audience).
 * An institution may hold both.
 */
export function assertAudienceAllowedForType(type: string, rules: readonly RuleLike[]): void {
  if (type === 'institution') return;
  if (rules.some(isEveryoneRule)) {
    throw new BadRequestException({
      statusCode: 400,
      code: AUDIENCE_ERROR.EVERYONE_INSTITUTION_ONLY,
      message:
        'Only an institution may address everyone; an association or a list addresses a campus.',
    });
  }
  // Past the check above no rule has a null campus; the filter keeps this count right whatever
  // order the two checks are ever put in.
  if (new Set(rules.map((r) => r.campus).filter((c) => c !== null)).size > 1) {
    throw new BadRequestException({
      statusCode: 400,
      code: AUDIENCE_ERROR.ONE_CAMPUS_ONLY,
      message: 'An association or a list addresses one campus; present on two, it is two entities.',
    });
  }
}

/** Do these rules reach more than one campus? Only then is the creator's campus needed to pick one. */
export function spansCampuses(rules: readonly RuleLike[]): boolean {
  return rules.some(isEveryoneRule) || new Set(rules.map((r) => r.campus)).size > 1;
}

/**
 * The default audience of a new association or list: THE SAME AUDIENCE AS ITS PARENT BDE (owner,
 * 2026-12-17, replacing "the spaces the parent governs"). A BDE may address more than it governs -
 * the main BDE reaches its whole campus, the FISA formation included, which another BDE governs -
 * and what is created under it addresses the same people. A copy taken at creation, never a link:
 * changing the parent's audience later rewrites no child (D1, "correlated, never coupled").
 *
 * An association or a list addresses one campus (decision 3), so a parent reaching two hands down
 * its rules on the CREATOR's campus only. A creator whose profile names none of them is refused,
 * typed: the default is never guessed.
 */
export function defaultRulesFromParent<T extends RuleLike>(
  parentRules: readonly T[],
  creatorCampus: string | null,
  grid: Grid
): { formation: T['formation']; campus: T['campus'] }[] {
  const copy = (r: T) => ({ formation: r.formation, campus: r.campus });
  if (!spansCampuses(parentRules)) return parentRules.map(copy);
  const campus = hasCampus(grid, creatorCampus) ? creatorCampus : undefined;
  const ofCampus = campus
    ? parentRules
        .filter((r) => r.campus === null || r.campus === campus)
        .map((r) => ({ formation: r.formation, campus: campus as T['campus'] }))
    : [];
  if (ofCampus.length > 0) return ofCampus;
  throw new BadRequestException({
    statusCode: 400,
    code: AUDIENCE_ERROR.DEFAULT_CAMPUS_UNDECIDED,
    message:
      'This BDE addresses two campuses and your profile names neither: ask a platform admin to create it on the campus it belongs to.',
  });
}

/**
 * The default audience of a new association or list (decision 2): its creator's campus, every
 * formation (`formation` NULL + campus), editable afterwards. A creator with no valid campus is
 * refused with a typed error (decision 5) - the presets are computed from a campus, never guessed.
 */
export function defaultCampusRules(
  campus: string | null,
  grid: Grid
): { formation: null; campus: SpaceCampus }[] {
  if (!campus || !hasCampus(grid, campus)) {
    throw new BadRequestException({
      statusCode: 400,
      code: AUDIENCE_ERROR.CREATOR_CAMPUS_REQUIRED,
      message: 'Complete your profile with a campus before creating an association or a list.',
    });
  }
  return [{ formation: null, campus: campus as SpaceCampus }];
}

/**
 * One opened space as a BDE star sees it: its pair, and whether a BDE in which the star holds
 * MANAGE_ASSO governs it (`BDE_SPACE_STANDINGS_SQL`). Every opened space is listed, governed or
 * not, because a whole-campus rule is judged against all of its campus.
 */
export interface SpaceStanding {
  formation: string;
  campus: string;
  governed: boolean;
}

/**
 * Does `r` stay inside the governed spaces of `spaces`? PER SPACE, the granularity a BDE is
 * designated at (A3), never per campus (2026-11-02): a (formation, campus) rule is inside when
 * that space is governed; a whole-campus rule only when EVERY opened space of the campus is (one
 * campus may hold two BDEs); an `everyone` rule never. A campus with no opened space is outside.
 */
export function ruleInsideGovernedSpaces(r: RuleLike, spaces: readonly SpaceStanding[]): boolean {
  if (r.campus === null) return false;
  const ofCampus = spaces.filter((s) => s.campus === r.campus);
  if (r.formation === null) return ofCampus.length > 0 && ofCampus.every((s) => s.governed);
  return ofCampus.some((s) => s.formation === r.formation && s.governed);
}

/** One key per rule, so two rule sets can be compared as sets. */
function ruleKey(r: RuleLike): string {
  return `${r.formation ?? '*'}|${r.campus ?? '*'}`;
}

/** The rules a write ADDS or REMOVES: the symmetric difference of the two sets. */
export function changedRules(
  current: readonly RuleLike[],
  submitted: readonly RuleLike[]
): RuleLike[] {
  const before = new Set(current.map(ruleKey));
  const after = new Set(submitted.map(ruleKey));
  return [
    ...current.filter((r) => !after.has(ruleKey(r))),
    ...submitted.filter((r) => !before.has(ruleKey(r))),
  ];
}

/**
 * THE BDE STAR'S BOUND: "LIRE TOUT, MODIFIER DANS SES ESPACES" (owner, 2026-11-03, G8).
 *
 * - **Reading** (`assertBdeMayReadAudience`): a star reads the audience of any association or list
 *   of its campus - one with a rule on a campus where it governs a space, or one with no rule - and
 *   a parent reads its own child's wherever it reaches.
 * - **Writing** (here): the star must already GOVERN the entity (`governsEntity`, the governance
 *   predicate `holdsBdeFlagOverSql` at MANAGE_ASSO: MANAGE_ASSO in its PARENT, WP-D2 - never an
 *   institution, never another BDE), so it cannot take an entity over by adding its own space to it.
 *   Then every rule the write ADDS or REMOVES must lie inside the spaces open to THAT parent
 *   (`governorSpaces`, `ENTITY_GOVERNOR_SPACE_STANDINGS_SQL`): the ones it governs and, for its
 *   CHILDREN, the ones its own audience reaches (owner, 2026-12-17: a child is created with its
 *   BDE's audience, so the BDE can narrow it and put it back) - never inside another BDE the same
 *   person also manages. A rule already in force that exceeds them is left as it is: the star can neither remove
 *   nor widen it (`AUDIENCE_RULE_BEYOND_BDE_SPACES`); that is the platform admin's.
 *
 * @param readerSpaces Every space, governed when ANY BDE where the star holds MANAGE_ASSO governs
 *   it (`BDE_SPACE_STANDINGS_SQL`): the read bound.
 * @param governorSpaces Every space, `governed` when the entity's own governing BDE may write there
 *   (see above) and the star holds MANAGE_ASSO in it: the write bound.
 */
export function assertBdeMayWriteAudience(
  type: string,
  readerSpaces: readonly SpaceStanding[],
  governorSpaces: readonly SpaceStanding[],
  governsEntity: boolean,
  current: readonly RuleLike[],
  submitted: readonly RuleLike[]
): void {
  assertBdeMayReadAudience(type, readerSpaces, current, governsEntity);
  if (!governsEntity) throw outsideBdeCampus();
  const beyond = changedRules(current, submitted).filter(
    (r) => !ruleInsideGovernedSpaces(r, governorSpaces)
  );
  if (beyond.length > 0) {
    throw new ForbiddenException({
      statusCode: 403,
      code: AUDIENCE_ERROR.RULE_BEYOND_BDE_SPACES,
      message:
        "A BDE adds or removes rules inside its own spaces only; a wider rule is the platform admin's.",
    });
  }
}

/** Is `r` on a campus where the star governs at least one space? */
function ruleOnGovernedCampus(r: RuleLike, spaces: readonly SpaceStanding[]): boolean {
  return r.campus !== null && spaces.some((s) => s.governed && s.campus === r.campus);
}

/**
 * The BDE star's READ bound ("Lire tout", owner 2026-11-03): any association or list of its campus,
 * whether or not its rules exceed the star's spaces - the editor shows those rules read-only. An
 * institution stays the platform admin's; a reader governing no space is no star. The PARENT of the
 * entity (`governsEntity`, WP-D2) reads it wherever its rules lie: a child the platform admin sent
 * to another campus is still its parent's to see. The parent may ADD rules inside its own spaces; a
 * rule outside them stays the platform admin's to remove (`AUDIENCE_RULE_BEYOND_BDE_SPACES`).
 */
export function assertBdeMayReadAudience(
  type: string,
  spaces: readonly SpaceStanding[],
  current: readonly RuleLike[],
  governsEntity = false
): void {
  if (type === 'institution') {
    throw new ForbiddenException({
      statusCode: 403,
      code: AUDIENCE_ERROR.INSTITUTION_ADMIN_ONLY,
      message: 'Only a global admin sets the audience of an institution.',
    });
  }
  if (!spaces.some((s) => s.governed)) {
    throw new ForbiddenException({
      statusCode: 403,
      code: AUDIENCE_ERROR.ADMIN_OR_BDE_REQUIRED,
      message: 'Global admin or MANAGE_ASSO in a BDE required.',
    });
  }
  if (
    !governsEntity &&
    current.length > 0 &&
    !current.some((r) => ruleOnGovernedCampus(r, spaces))
  ) {
    throw outsideBdeCampus();
  }
}

function outsideBdeCampus(): ForbiddenException {
  return new ForbiddenException({
    statusCode: 403,
    code: AUDIENCE_ERROR.OUTSIDE_BDE_CAMPUS,
    message: 'A BDE sets the audience of the associations and lists it governs only.',
  });
}
