import { CAMPUSES, type Campus, type Formation } from '$lib/profile/miconnectProfile';
import { formationsOfCampus } from '$lib/grid/campusGrid.svelte';
import type { AudienceRule } from './api';

/** One formation x campus pair, the unit an audience is made of. */
export type Cell = `${Formation}|${Campus}`;

const key = (formation: Formation, campus: Campus): Cell => `${formation}|${campus}`;

/**
 * Every pair that exists, read from the grid the platform admin edits (WP-D1b): a formation is a pair
 * only on the campuses it is attached to. A function, not a constant, because the grid arrives (and
 * changes) while the app runs.
 */
export function allCells(): Cell[] {
  return CAMPUSES.flatMap((c) => campusCells(c));
}

/**
 * The pairs a rule set reaches. A `null` side is "any", so `(null, campus)` is every formation on
 * that campus and `(null, null)` is everyone.
 */
export function reachedCells(rules: AudienceRule[]): Set<Cell> {
  const reached = new Set<Cell>();
  for (const campus of CAMPUSES) {
    for (const formation of formationsOfCampus(campus)) {
      if (
        rules.some(
          (r) =>
            (r.formation === null || r.formation === formation) &&
            (r.campus === null || r.campus === campus)
        )
      ) {
        reached.add(key(formation, campus));
      }
    }
  }
  return reached;
}

/**
 * The smallest rule set that reaches exactly these pairs: everyone when all are in, a campus rule
 * when a whole campus is in, a pair rule otherwise. Saving the canonical form is what lets a campus
 * rule keep covering a formation added later, and keeps what the page shows equal to what is stored.
 */
export function toRules(cells: Set<Cell>): AudienceRule[] {
  const all = allCells();
  if (all.length > 0 && all.every((c) => cells.has(c))) return [{ formation: null, campus: null }];
  const rules: AudienceRule[] = [];
  for (const campus of CAMPUSES) {
    const formations = formationsOfCampus(campus);
    // A campus with no formation attached has no pair: it is never a "whole campus" rule.
    if (formations.length > 0 && formations.every((f) => cells.has(key(f, campus)))) {
      rules.push({ formation: null, campus });
      continue;
    }
    for (const formation of formations) {
      if (cells.has(key(formation, campus))) rules.push({ formation, campus });
    }
  }
  return rules;
}

/** How a group of pairs is selected: none, some (a partial parent, like a half-ticked folder) or all. */
/**
 * May an entity of this type address EVERYONE? Only an institution (decision 6): the server refuses
 * the rule on anything else, for a platform admin too, so a grid offers the box to institutions
 * alone - it offers what can be saved.
 */
export function offersEveryone(type: string): boolean {
  return type === 'institution';
}

/**
 * May a pair of `campus` be ADDED to an entity of this type that reaches `reached`? An institution:
 * always. Anything else addresses ONE campus (decision 3; the server refuses rules on two, for a
 * platform admin too), so once a pair of a campus is reached the other campuses' boxes are not
 * offered - a grid offers what can be saved. A box already ticked stays its own to untick, whatever
 * this answers: removing is never refused.
 */
export function offersCampus(type: string, reached: Set<Cell>, campus: Campus): boolean {
  if (offersEveryone(type)) return true;
  return CAMPUSES.every(
    (other) => other === campus || !campusCells(other).some((c) => reached.has(c))
  );
}

export type Coverage = 'none' | 'some' | 'all';

/** The coverage of a set of pairs by the reached ones. */
export function coverage(cells: readonly Cell[], reached: Set<Cell>): Coverage {
  const n = cells.filter((c) => reached.has(c)).length;
  return n === 0 ? 'none' : n === cells.length ? 'all' : 'some';
}

/** The pairs of one campus: the formations attached to it. */
export function campusCells(campus: Campus): Cell[] {
  return formationsOfCampus(campus).map((f) => key(f, campus));
}

/** One pair, as a list of one. */
export function cellOf(formation: Formation, campus: Campus): Cell {
  return key(formation, campus);
}

/**
 * Toggles a group of pairs: when all are reached it clears them, otherwise it reaches them all.
 * That is the rule of a parent checkbox, at the campus level and at the everyone level alike.
 */
export function toggleGroup(reached: Set<Cell>, group: readonly Cell[]): Set<Cell> {
  const next = new Set(reached);
  const clear = group.every((c) => reached.has(c));
  for (const c of group) {
    if (clear) next.delete(c);
    else next.add(c);
  }
  return next;
}

/** What a creation form offers for an audience, from nothing to one campus x formation pair. */
export type ReachChoice = 'none' | 'school' | 'campus' | 'cell' | 'custom';

/**
 * The rules a creation form's audience choice stands for. `none` is the empty set (the server
 * writes no rule for a new institution, so it is visible to its members only), `school` is the
 * `(null, null)` rule, `campus` a campus rule and `cell` a single formation x campus pair. A choice
 * that still lacks its campus or formation yields NO rule rather than a wider one: a half-filled
 * form must never widen a reach. `custom` is the pairs ticked on the grid, in the smallest equivalent
 * rule set (`toRules`): the way to say a union of several campuses or formations.
 */
export function reachChoiceToRules(
  choice: ReachChoice,
  campus: Campus | '',
  formation: Formation | '',
  cells: ReadonlySet<Cell> = new Set()
): AudienceRule[] {
  if (choice === 'custom') return toRules(new Set(cells));
  if (choice === 'school') return [{ formation: null, campus: null }];
  if (choice === 'campus' && campus) return [{ formation: null, campus }];
  if (choice === 'cell' && campus && formation) return [{ formation, campus }];
  return [];
}

/**
 * The audience a new association or list will get from its parent BDE: the client twin of the
 * server's `defaultRulesFromParent` (`spaces/audience-policy.ts`), for the line the creation form
 * shows. A parent on one campus hands its rules down as they are; one reaching two hands down those
 * of the creator's campus, an everyone rule narrowed to it. `null` when the creator's campus decides
 * nothing: the server refuses that creation, so the form must promise no audience.
 */
export function inheritedRules(
  parentRules: readonly AudienceRule[],
  creatorCampus: Campus | ''
): AudienceRule[] | null {
  const campuses = new Set(parentRules.map((r) => r.campus));
  if (campuses.size <= 1 && !campuses.has(null)) return [...parentRules];
  if (!creatorCampus) return null;
  const ofCampus = parentRules
    .filter((r) => r.campus === null || r.campus === creatorCampus)
    .map((r) => ({ formation: r.formation, campus: creatorCampus }));
  return ofCampus.length > 0 ? ofCampus : null;
}
