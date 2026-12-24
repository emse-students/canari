import { m } from '$lib/paraglide/messages';
import { CAMPUSES, FORMATIONS, campusLabel, formationLabel } from '$lib/profile/miconnectProfile';
import { audienceRuleText } from './audienceText';
import type { AudienceRule } from './api';

/**
 * TELLING HOMONYMS APART (owner, 2026-12-24: "Le campus est bien, mais il faudrait mettre la
 * formation si le campus ne suffit pas pour departager ... l'annee peut servir de discrimination
 * aussi quand c'est necessaire, mais uniquement les listes sans icones. Mettre le BDE parent pose le
 * meme probleme", then "Le BDE ICM doit pouvoir atteindre tout Sainte et quand meme etre
 * differencie du BDE FISA. D'ou le fait d'afficher, en petit peut-etre, des choses ? Le logo sert a
 * faire la difference sinon", and "On pourrait avoir des sections pour ne pas confondre aussi").
 *
 * The ONE place the secondary label and the campus sections are computed; every surface that lists
 * associations, lists or institutions asks here. The server refuses two active entities that are
 * indistinguishable (same name, same reach, same promo year for lists: `association-name-space.ts`),
 * so a label always exists that separates two homonyms the rule allows.
 */

/** The part of an entity this module reads: a membership row, a directory row, a search hit. */
export interface Distinguishable {
  id: string;
  name: string;
  type?: 'association' | 'list' | 'institution';
  promo?: number | null;
  logoUrl?: string | null;
  logoMediaId?: string | null;
  /** Its audience rules (`reach` on the member reads); absent or empty reaches nobody. */
  reach?: readonly AudienceRule[] | null;
}

/** A name as two homonyms are compared: trimmed, whitespace collapsed, accents and case folded. */
export function nameKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const DOT = ' \u00b7 ';

const reachOf = (e: Distinguishable): readonly AudienceRule[] => e.reach ?? [];

/** The campuses an entity addresses in words: "Saint-Etienne", "Gardanne", both, or all of them. */
function campusText(e: Distinguishable): string {
  const rules = reachOf(e);
  if (rules.length === 0) return '';
  if (rules.some((r) => r.campus === null)) return m.asso_label_all_campuses();
  return CAMPUSES.filter((c) => rules.some((r) => r.campus === c))
    .map(campusLabel)
    .join(', ');
}

/**
 * The formations an entity addresses in words. A whole-campus rule reads "Toutes formations": it is
 * shown ONLY when the campus alone does not separate (the BDE of the whole of Saint-Etienne beside
 * the BDE FISA), so it never clutters a name that needs no help.
 */
function formationText(e: Distinguishable): string {
  const rules = reachOf(e);
  if (rules.length === 0) return '';
  if (rules.some((r) => r.formation === null)) return m.asso_label_all_formations();
  return FORMATIONS.filter((f) => rules.some((r) => r.formation === f))
    .map(formationLabel)
    .join(', ');
}

/** Every rule spelt out, the last resort when campuses and formations tie but their pairing differs. */
function fullText(e: Distinguishable): string {
  return reachOf(e).map(audienceRuleText).sort().join(', ');
}

/** Whether the entity wears a logo: the year only labels a list WITHOUT one (the logo tells it apart). */
export function hasLogo(e: Distinguishable): boolean {
  return Boolean(e.logoUrl || e.logoMediaId);
}

const joined = (parts: string[]) => parts.filter((p) => p !== '').join(DOT);

/**
 * The small secondary label of every entity of `items` that shares its normalised name with another
 * one SHOWN IN THE SAME LIST - and only those: an unambiguous name gets no entry. The label is the
 * campus first; if the campus does not separate the homonyms, the formation joins it; if even that
 * ties, the rules are spelt out. The promo year is added for a list WITHOUT a logo, when the level
 * reached still leaves a tie its year breaks. NEVER the parent BDE.
 */
export function disambiguationLabels(items: readonly Distinguishable[]): Map<string, string> {
  const out = new Map<string, string>();
  const byName = new Map<string, Distinguishable[]>();
  for (const item of items) {
    const key = nameKey(item.name);
    byName.set(key, [...(byName.get(key) ?? []), item]);
  }
  const levels: ((e: Distinguishable) => string)[] = [
    campusText,
    (e) => joined([campusText(e), formationText(e)]),
    fullText,
  ];
  const yearOf = (e: Distinguishable): string =>
    e.type === 'list' && e.promo && !hasLogo(e) ? m.asso_label_promo({ year: e.promo }) : '';
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const distinct = (labelOf: (e: Distinguishable) => string) =>
      new Set(group.map(labelOf)).size === group.length;
    let chosen: (e: Distinguishable) => string = (e) => joined([fullText(e), yearOf(e)]);
    search: for (const withYear of [false, true]) {
      for (const level of levels) {
        const labelOf = (e: Distinguishable) =>
          withYear ? joined([level(e), yearOf(e)]) : level(e);
        if (distinct(labelOf)) {
          chosen = labelOf;
          break search;
        }
      }
    }
    for (const e of group) {
      const label = chosen(e);
      if (label !== '') out.set(e.id, label);
    }
  }
  return out;
}

/** One campus heading of a picker and what sits under it. `label` is null when no heading is drawn. */
export interface CampusSection<T> {
  key: string;
  label: string | null;
  items: T[];
}

/**
 * The section an entity sits under: its campus when it addresses exactly one, else `several` (an
 * entity reaching two campuses, all of them, or nobody goes under "Plusieurs campus" once, not under
 * each campus - decided 2026-12-24, so a name never appears twice in a picker).
 */
export function campusSectionKey(e: Distinguishable): string {
  const rules = reachOf(e);
  if (rules.length === 0 || rules.some((r) => r.campus === null)) return 'several';
  const campuses = CAMPUSES.filter((c) => rules.some((r) => r.campus === c));
  return campuses.length === 1 ? campuses[0] : 'several';
}

/**
 * Groups entities under small campus headings when they span MORE THAN ONE campus section; with one
 * only, a single section with no heading. Sections follow the campus order, "Plusieurs campus" last;
 * inside a section the order is alphabetical.
 */
export function campusSections<T extends Distinguishable>(items: readonly T[]): CampusSection<T>[] {
  const byKey = new Map<string, T[]>();
  for (const item of items) {
    const key = campusSectionKey(item);
    byKey.set(key, [...(byKey.get(key) ?? []), item]);
  }
  const order = [...CAMPUSES, 'several'].filter((k) => byKey.has(k));
  const headed = order.length > 1;
  return order.map((key) => ({
    key,
    label: !headed
      ? null
      : key === 'several'
        ? m.asso_section_several_campuses()
        : campusLabel(key as (typeof CAMPUSES)[number]),
    items: [...(byKey.get(key) ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'fr')),
  }));
}
