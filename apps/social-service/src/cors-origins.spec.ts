import { Logger } from '@nestjs/common';
import {
  buildAllowedOrigins,
  corsOptions,
  describeCorsRequest,
  isEdgeOwnedCorsPath,
} from './cors-origins';

/** Runs the delegate for one request and returns the options it handed `cors`. */
function optionsFor(url: string, exposed: string[] = [], method?: string) {
  let out: Record<string, unknown> | undefined;
  corsOptions(buildAllowedOrigins('https://canari.emse.fr'), exposed)(
    { originalUrl: url, method },
    (err, o) => {
      if (err) throw err;
      out = o as Record<string, unknown>;
    }
  );
  return out as {
    origin: (o: string | undefined, cb: (e: Error | null, allow?: boolean) => void) => void;
    credentials: boolean;
    exposedHeaders?: string[];
  };
}

function verdict(url: string, origin: string, method?: string): boolean | undefined {
  let allow: boolean | undefined;
  optionsFor(url, [], method).origin(origin, (_e, a) => {
    allow = a;
  });
  return allow;
}

describe('CORS denial log', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('does not log a denial on a path the edge nginx answers CORS for', () => {
    expect(verdict('/api/public/associations', 'https://portail-etu.emse.fr')).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('still logs the same origin on a credentialed route', () => {
    expect(verdict('/api/posts', 'https://portail-etu.emse.fr')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(
      'CORS DENIED origin "https://portail-etu.emse.fr"'
    );
  });

  it('names the method and the shape of the refused request, query cut and values folded', () => {
    expect(
      verdict('/api/posts/0b9f1c3e-5d7a-4f10-8a2b-3c4d5e6f7a8b/vote?token=secret', 'null', 'POST')
    ).toBe(false);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain('CORS DENIED origin "null" on POST /api/posts/:x - ');
    expect(line).not.toContain('secret');
  });

  it('names the area only: everything after /api/<area> is folded, whatever it is', () => {
    const token = 'qwertyuiopasdfghjklzxcvb';
    const shape = (method: string, originalUrl: string) =>
      describeCorsRequest({ method, originalUrl });
    expect(shape('GET', '/api/follows/between/abc/def')).toBe('GET /api/follows/:x');
    expect(shape('POST', `/api/invites/${token}/accept`)).toBe('POST /api/invites/:x');
    expect(shape('GET', '/api/associations/slug/robotique-club')).toBe('GET /api/associations/:x');
    expect(shape('GET', '/api/posts')).toBe('GET /api/posts');
    expect(shape('GET', '/api')).toBe('GET /api');
  });

  it('keeps one segment of a page path outside /api, and folds the rest', () => {
    expect(describeCorsRequest({ method: 'POST', originalUrl: '/receipt/abcdefgh?x=1' })).toBe(
      'POST /receipt/:x'
    );
    expect(describeCorsRequest({ method: 'GET', originalUrl: '/' })).toBe('GET (no path)');
  });

  it('describes a request with no method or path without throwing', () => {
    expect(describeCorsRequest({})).toBe('UNKNOWN (no path)');
  });

  it('keeps the allowlist verdict and the credentialed options for every path', () => {
    expect(verdict('/api/public/x', 'https://canari.emse.fr')).toBe(true);
    expect(optionsFor('/api/posts', ['X-A']).credentials).toBe(true);
    expect(optionsFor('/api/posts', ['X-A']).exposedHeaders).toEqual(['X-A']);
  });

  it('never silences the line for a path nginx would normalise to another route', () => {
    expect(verdict('/api/public/../posts', 'https://crafted.example')).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(isEdgeOwnedCorsPath('/api/public/%2E%2e/posts')).toBe(false);
    expect(isEdgeOwnedCorsPath('/api/public%2Fx')).toBe(false);
  });

  it('matches the prefix on a path, not a lookalike', () => {
    expect(isEdgeOwnedCorsPath('/api/public/forms/1?x=1')).toBe(true);
    expect(isEdgeOwnedCorsPath('/api/publicity')).toBe(false);
    expect(isEdgeOwnedCorsPath('/api/media/public/x')).toBe(false);
    expect(isEdgeOwnedCorsPath(undefined)).toBe(false);
  });
});
