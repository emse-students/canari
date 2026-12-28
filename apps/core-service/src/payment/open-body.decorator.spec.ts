import 'reflect-metadata';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { PaymentWebhookController } from './webhook.controller';
import { OpenBody } from './open-body.decorator';

/** The decorator's factory, reached the way Nest reaches it: through a handler's route-args metadata. */
function factoryOf(): (data: unknown, ctx: unknown) => unknown {
  class Probe {
    handler(@OpenBody() _body: unknown) {
      return _body;
    }
  }
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, Probe, 'handler') as Record<
    string,
    { factory: (data: unknown, ctx: unknown) => unknown }
  >;
  return Object.values(args)[0].factory;
}
const ctxOf = (body: unknown) => ({ switchToHttp: () => ({ getRequest: () => ({ body }) }) });

describe('OpenBody (the two Lydia webhook bodies)', () => {
  it('hands over every field the sender chose, signature and unknown ones included', () => {
    const body = { request_id: 'r', sig: 'x', amount: '12', a_new_provider_field: '1' };
    expect(factoryOf()(undefined, ctxOf(body))).toBe(body);
  });

  it('hands over an empty body for anything that is not an object', () => {
    expect(factoryOf()(undefined, ctxOf(undefined))).toEqual({});
    expect(factoryOf()(undefined, ctxOf([1]))).toEqual({});
  });

  it('is what both webhook handlers read their body with', () => {
    for (const handler of ['handleLydiaRequestCallback', 'handleLydiaBusinessWebhook']) {
      const args = Reflect.getMetadata(
        ROUTE_ARGS_METADATA,
        PaymentWebhookController,
        handler
      ) as Record<string, { factory?: unknown }>;
      expect(Object.values(args).some((a) => typeof a.factory === 'function')).toBe(true);
      expect(Object.keys(args).some((k) => k.startsWith('3:'))).toBe(false);
    }
  });
});
