import { BadRequestException } from '@nestjs/common';
import { PosterController, parseLayoutText } from './poster.controller';
import type { PosterService } from './poster.service';
import type { UpdatePosterProjectDto } from './dto/poster.dto';

describe('PosterController update - the layout as JSON text', () => {
  const update = jest.fn().mockResolvedValue({});
  const controller = new PosterController({ update } as unknown as PosterService);

  beforeEach(() => update.mockClear());

  it('hands the service the parsed layout, and no text', () => {
    const layout = { units: [{ assoId: 'a1' }] };
    controller.update('p1', 'u1', undefined, {
      layoutText: JSON.stringify(layout),
    } as UpdatePosterProjectDto);
    const dto = update.mock.calls[0][1] as UpdatePosterProjectDto;
    expect(dto.layout).toEqual(layout);
    expect(dto.layoutText).toBeUndefined();
  });

  it('leaves a plain layout (builds before 1.10.1) untouched', () => {
    const layout = { units: [] };
    controller.update('p1', 'u1', undefined, { layout } as UpdatePosterProjectDto);
    expect((update.mock.calls[0][1] as UpdatePosterProjectDto).layout).toBe(layout);
  });

  it.each([['{nope'], ['[1,2]'], ['null'], ['"text"']])('refuses %s', (text) => {
    expect(() => parseLayoutText(text)).toThrow(BadRequestException);
  });
});
