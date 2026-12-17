import { describe, expect, it } from 'vitest';
import { audienceLine, audienceRuleText } from './audienceText';
import { campusLabel, formationLabel } from '$lib/profile/miconnectProfile';
import { m } from '$lib/paraglide/messages';

describe('audienceText', () => {
  it('says a formation, a whole campus and everyone', () => {
    expect(audienceRuleText({ formation: 'ICM', campus: 'gardanne' })).toBe(
      `${formationLabel('ICM')} - ${campusLabel('gardanne')}`
    );
    expect(audienceRuleText({ formation: null, campus: 'gardanne' })).toBe(
      `${m.audience_rule_whole_campus()} - ${campusLabel('gardanne')}`
    );
    expect(audienceRuleText({ formation: null, campus: null })).toBe(m.audience_rule_everyone());
  });

  it('never reads an empty rule set as everyone', () => {
    expect(audienceLine([])).toBe(m.create_audience_members_only());
    expect(audienceLine([{ formation: null, campus: 'gardanne' }])).toContain(
      campusLabel('gardanne')
    );
  });
});
