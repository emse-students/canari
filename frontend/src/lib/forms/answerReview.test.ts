import { describe, it, expect } from 'vitest';
import { REVIEW_STATUSES } from '$lib/forms/api';
import {
  reviewStatusClass,
  reviewStatusLabel,
  reviewStatusOf,
  reviewStatusOptions,
} from './answerReview';

describe('the words of a review', () => {
  it('offers "not reviewed" first, then every status, each with its own word', () => {
    const options = reviewStatusOptions();
    expect(options.map((o) => o.value)).toEqual(['', ...REVIEW_STATUSES]);
    expect(new Set(options.map((o) => o.label)).size).toBe(options.length);
  });

  it('reads a picker value back as a status, and anything else as no review', () => {
    expect(reviewStatusOf('accepted')).toBe('accepted');
    expect(reviewStatusOf('')).toBeNull();
    expect(reviewStatusOf('maybe')).toBeNull();
    expect(reviewStatusLabel(null)).toBe(reviewStatusLabel(undefined));
  });

  it('gives accepted and rejected different tones', () => {
    expect(reviewStatusClass('accepted')).not.toBe(reviewStatusClass('rejected'));
  });
});
