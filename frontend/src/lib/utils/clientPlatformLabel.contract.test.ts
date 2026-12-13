/** The client's half of `libs/contracts/client-platforms.json`, also asserted by core-service. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_PLATFORM_LABELS } from './clientPlatformLabel';

const ROOT = join(__dirname, '..', '..', '..', '..');
const CONTRACT = JSON.parse(
  readFileSync(join(ROOT, 'libs', 'contracts', 'client-platforms.json'), 'utf8')
) as { platforms: string[] };

describe('the client platform labels contract, client side', () => {
  it('lists exactly the labels core-service accepts', () => {
    expect([...CLIENT_PLATFORM_LABELS]).toEqual(CONTRACT.platforms);
  });
});
