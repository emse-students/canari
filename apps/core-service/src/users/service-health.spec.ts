/// <reference types="jest" />

import { Logger } from '@nestjs/common';
import { peerHealthUrls, readServiceHealth, SERVICE_HEALTH_IDS } from './service-health';

describe('readServiceHealth', () => {
  const logger = { warn: jest.fn() } as unknown as Logger;

  it('reads every service on its own and keeps the order of the ids', async () => {
    let clock = 0;
    const out = await readServiceHealth(
      {
        core: async () => {
          clock += 5;
        },
        social: async () => {
          clock += 5;
        },
        'chat-delivery': async () => {
          throw new Error('connect ECONNREFUSED');
        },
        media: async () => {},
      },
      () => clock,
      logger
    );

    expect(out.map((r) => r.id)).toEqual([...SERVICE_HEALTH_IDS]);
    expect(out.find((r) => r.id === 'chat-delivery')).toEqual({
      id: 'chat-delivery',
      ok: false,
      ms: null,
    });
    expect(out.filter((r) => r.ok).length).toBe(3);
  });

  it('says a failed probe at warn, naming the service', async () => {
    const warn = jest.fn();
    await readServiceHealth(
      {
        core: async () => {},
        social: async () => {
          throw new Error('timeout of 2500ms exceeded');
        },
        'chat-delivery': async () => {},
        media: async () => {},
      },
      () => 0,
      { warn } as unknown as Logger
    );

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('social');
  });

  it('probes the liveness route of each peer, prefix included', () => {
    const urls = peerHealthUrls();
    for (const url of Object.values(urls)) expect(url).toMatch(/\/api\/health$/);
  });
});
