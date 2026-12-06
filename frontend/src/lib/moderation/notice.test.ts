import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import {
  moderationNoticeSentence,
  moderationPlaceLabel,
  moderationReasonLine,
  readModerationNoticeMeta,
} from './notice';

const meta = (over: Record<string, unknown> = {}) => ({
  action: 'hidden',
  subject: 'post',
  placeKind: 'bde',
  placeName: 'BDE Saint-Etienne',
  reason: null,
  note: null,
  openable: true,
  ...over,
});

describe('the notice of a moderation act (decision 14)', () => {
  it('names the PLACE that acted, as the BDE or the institution is named, else by its kind', () => {
    const named = readModerationNoticeMeta(meta())!;
    expect(moderationNoticeSentence(named)).toBe(
      m.notif_moderation_hidden_post({ place: 'BDE Saint-Etienne' })
    );
    const unnamed = readModerationNoticeMeta(meta({ placeName: null }))!;
    expect(moderationPlaceLabel(unnamed)).toBe(m.notif_moderation_place_bde());
    const inst = readModerationNoticeMeta(meta({ placeKind: 'institution', placeName: null }))!;
    expect(moderationPlaceLabel(inst)).toBe(m.notif_moderation_place_institution());
    // No place resolved (a server gap, logged as an error there): the neutral kind, never a BDE.
    const neutral = readModerationNoticeMeta(meta({ placeKind: 'moderation', placeName: null }))!;
    expect(moderationPlaceLabel(neutral)).toBe(m.notif_moderation_place_moderation());
    const platform = readModerationNoticeMeta(meta({ placeKind: 'platform', placeName: null }))!;
    expect(moderationNoticeSentence(platform)).toContain(m.notif_moderation_place_platform());
  });

  it('words every action and subject an act produces, and nothing else', () => {
    for (const [action, subject] of [
      ['hidden', 'post'],
      ['hidden', 'reel'],
      ['hidden', 'replay'],
      ['deleted', 'post'],
      ['deleted', 'reel'],
      ['deleted', 'replay'],
      ['deleted', 'comment'],
      ['muted', 'account'],
      ['erased', 'account'],
    ]) {
      const n = readModerationNoticeMeta(meta({ action, subject }))!;
      expect(moderationNoticeSentence(n), `${action}/${subject}`).toBeTruthy();
    }
    // A pair no act produces is no sentence, never a guessed one.
    expect(
      moderationNoticeSentence(readModerationNoticeMeta(meta({ subject: 'account' }))!)
    ).toBeNull();
  });

  it('draws the reason code and the moderator words, and nothing when there is neither', () => {
    expect(moderationReasonLine(readModerationNoticeMeta(meta())!)).toBeNull();
    const both = moderationReasonLine(
      readModerationNoticeMeta(meta({ reason: 'harassment', note: 'said more' }))!
    )!;
    expect(both).toContain(m.moderation_reason_harassment());
    expect(both).toContain('said more');
    // An Object.prototype name is no label: only the words remain.
    const unknown = moderationReasonLine(
      readModerationNoticeMeta(meta({ reason: 'constructor', note: 'words' }))!
    )!;
    expect(unknown).toContain('words');
    expect(unknown).not.toContain('constructor');
  });

  it('refuses a meta it cannot read instead of guessing a sentence', () => {
    expect(readModerationNoticeMeta(null)).toBeNull();
    expect(readModerationNoticeMeta({})).toBeNull();
    expect(readModerationNoticeMeta(meta({ placeKind: 'actor' }))).toBeNull();
    expect(readModerationNoticeMeta(meta({ action: 'banned' }))).toBeNull();
  });

  it('carries no field that could name who acted', () => {
    const n = readModerationNoticeMeta({ ...meta(), actorId: 'mod-1', actorName: 'Jane' })!;
    expect(JSON.stringify(n)).not.toContain('mod-1');
    expect(JSON.stringify(n)).not.toContain('Jane');
  });
});
