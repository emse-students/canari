import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { communityListingHeldForLanding } from './communityListingHold';

describe('communityListingHeldForLanding', () => {
  it('holds the listing while a DM or group landing is not on screen', () => {
    expect(
      communityListingHeldForLanding({
        pendingTarget: 'g1',
        targetIsChannel: false,
        targetDisplayed: false,
      })
    ).toBe(true);
  });

  it('releases it once the target is displayed', () => {
    expect(
      communityListingHeldForLanding({
        pendingTarget: 'g1',
        targetIsChannel: false,
        targetDisplayed: true,
      })
    ).toBe(false);
  });

  it('never holds without a pending landing (abandoned, or an ordinary start)', () => {
    expect(
      communityListingHeldForLanding({
        pendingTarget: null,
        targetIsChannel: false,
        targetDisplayed: false,
      })
    ).toBe(false);
  });

  it('never holds a salon landing: the salon exists only in the listing', () => {
    expect(
      communityListingHeldForLanding({
        pendingTarget: 'channel_x',
        targetIsChannel: true,
        targetDisplayed: false,
      })
    ).toBe(false);
  });
});

describe('ChatBackgroundService - the listing waits for the landing (source guard)', () => {
  const source = readFileSync(
    join(process.cwd(), 'src/lib/components/layout/ChatBackgroundService.svelte'),
    'utf8'
  );
  const effect = source.slice(source.indexOf('const listingHeldForLanding = $derived.by('));

  it('feeds the hold from the landing target, its kind and what is selected', () => {
    const derived = effect.slice(0, effect.indexOf('$effect('));
    expect(derived).toContain('communityListingHeldForLanding({');
    expect(derived).toContain('notifNav.pending');
    expect(derived).toContain('isChannelConversationId(');
    expect(derived).toContain('globalConvs.selectedContact');
  });

  it('starts the listing only when the hold is off, and once per rise of the trigger', () => {
    const body = effect.slice(
      effect.indexOf('$effect('),
      effect.indexOf('Live stream transitions')
    );
    const holdAt = body.indexOf('if (listingHeldForLanding)');
    const startAt = body.indexOf('loadChannelWorkspacesFromBackend');
    expect(holdAt).toBeGreaterThan(-1);
    expect(startAt).toBeGreaterThan(holdAt);
    expect(body).toContain('listingRequested');
  });
});
