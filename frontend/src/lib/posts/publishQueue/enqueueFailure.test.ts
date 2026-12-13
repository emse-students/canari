import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { enqueueFailureCause, enqueueFailureMessage } from './enqueueFailure';

const named = (name: string) => Object.assign(new Error('x'), { name });

describe('enqueueFailureCause', () => {
  it('reads the error NAME, never its message', () => {
    expect(enqueueFailureCause(named('QuotaExceededError'))).toBe('quota');
    expect(enqueueFailureCause(new RangeError('Array buffer allocation failed'))).toBe('memory');
    expect(enqueueFailureCause(named('NotReadableError'))).toBe('memory');
    expect(enqueueFailureCause(named('DataCloneError'))).toBe('memory');
    expect(enqueueFailureCause(named('UnknownError'))).toBe('memory');
    expect(enqueueFailureCause(new Error('QuotaExceededError in prose'))).toBe('other');
    expect(enqueueFailureCause(null)).toBe('other');
  });

  it('says a different thing for each cause', () => {
    expect(enqueueFailureMessage(named('QuotaExceededError'))).toBe(
      m.publish_queue_enqueue_storage_full()
    );
    expect(enqueueFailureMessage(new RangeError('x'))).toBe(m.publish_queue_enqueue_too_big());
    expect(enqueueFailureMessage(new Error('x'))).toBe(m.publish_queue_enqueue_error());
  });
});
