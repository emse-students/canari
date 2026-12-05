/// <reference types="jest" />

import { PostNotificationsService } from './post-notifications.service';

/**
 * THE SERVER READS THE SAME TOKEN GRAMMAR AS THE RENDERER (`mentionTokenInTextRegex`, frontend): a
 * token drawn as a mention notifies, even glued to the word before it - a reply typed before its
 * pre-filled `@[id]` is stored as `text@[id] `. The renderer once refused such a token while this
 * side notified: the person was told about a mention shown as raw hex.
 */
describe('PostNotificationsService.resolveMentionedUserIds', () => {
  const ID = 'd'.repeat(64);
  const service = new PostNotificationsService({} as never, {} as never, {} as never, {} as never);

  it.each([`Super film@[${ID}]`, `@[${ID}] hi`, `(@[${ID}])`, `x@[${ID.toUpperCase()}] `])(
    'finds the person in %s',
    (text) => {
      expect(service.resolveMentionedUserIds(text)).toEqual([ID]);
    }
  );

  it('ignores a token that is not 64 hex', () => {
    expect(service.resolveMentionedUserIds('a@[abc] b@[everyone]')).toEqual([]);
  });
});

describe('the guard the renderer shares (escaped token, link label)', () => {
  const ID = 'e'.repeat(64);
  const service = new PostNotificationsService({} as never, {} as never, {} as never, {} as never);

  it.each([`\\@[${ID}]`, `[@[${ID}]](https://example.fr)`])('notifies nobody for %s', (text) => {
    expect(service.resolveMentionedUserIds(text)).toEqual([]);
  });

  it('still finds a doubled "@" token', () => {
    expect(service.resolveMentionedUserIds(`@@[${ID}]`)).toEqual([ID]);
  });
});
