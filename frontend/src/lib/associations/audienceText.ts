import { campusLabel, formationLabel } from '$lib/profile/miconnectProfile';
import { m } from '$lib/paraglide/messages';
import type { AudienceRule } from './api';

/** One audience rule in words: "ICM - Saint-Etienne", or the whole campus, or everyone. */
export function audienceRuleText(rule: AudienceRule): string {
  const who = rule.formation
    ? formationLabel(rule.formation)
    : rule.campus
      ? m.audience_rule_whole_campus()
      : m.audience_rule_everyone();
  return rule.campus ? `${who} - ${campusLabel(rule.campus)}` : who;
}

/** Who sees an entity holding these rules, as one line; with no rule, its members alone. */
export function audienceLine(rules: readonly AudienceRule[]): string {
  return rules.length === 0
    ? m.create_audience_members_only()
    : m.create_audience_visible_to({ audience: rules.map(audienceRuleText).join(', ') });
}
