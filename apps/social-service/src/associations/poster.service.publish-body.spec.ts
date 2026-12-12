import { BadRequestException } from '@nestjs/common';
import { PosterService } from './poster.service';

/**
 * The publish body: `carte` is the document or its JSON text (the text form exists because the edge
 * WAF refuses a JSON body of more than 1000 leaves, and a populated map has thousands).
 */
describe('PosterService.readPublishBody - the carte as text', () => {
  const FP = 'b'.repeat(64);
  const warn = jest.fn();
  const service = Object.assign(Object.create(PosterService.prototype), {
    logger: { warn },
  }) as unknown as { readPublishBody(body: unknown): { carte: unknown; fingerprint: string } };

  beforeEach(() => warn.mockClear());

  it('parses a carte sent as JSON text', () => {
    const carte = { units: [{ assoId: 'a1' }], texts: [] };
    expect(
      service.readPublishBody({ carte: JSON.stringify(carte), fingerprint: FP }).carte
    ).toEqual(carte);
  });

  it('still takes the carte as an object (builds before 1.10.1)', () => {
    const carte = { units: [] };
    expect(service.readPublishBody({ carte, fingerprint: FP }).carte).toBe(carte);
  });

  it('refuses a carte text that is not JSON, and says so', () => {
    expect(() => service.readPublishBody({ carte: '{nope', fingerprint: FP })).toThrow(
      BadRequestException
    );
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
