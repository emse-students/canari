/// <reference types="jest" />

import { ServiceUnavailableException } from '@nestjs/common';
import axios from 'axios';
import { SuspendedSocketsService } from './suspended-sockets.service';

let post: jest.SpyInstance;

describe('SuspendedSocketsService', () => {
  let service: SuspendedSocketsService;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    post = jest.spyOn(axios, 'post');
    service = new SuspendedSocketsService();
    jest.spyOn(service['logger'], 'log').mockImplementation(() => undefined);
    warn = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('posts the suspension to chat-delivery with the internal secret and answers who heard it', async () => {
    post.mockResolvedValue({ data: { receivers: 2 } });

    await expect(service.announce('user-1')).resolves.toBe(2);

    const [url, , config] = post.mock.calls[0];
    expect(url).toMatch(/\/api\/internal\/users\/user-1\/suspended$/);
    expect(config.headers).toHaveProperty('x-internal-secret');
  });

  it('answers zero, warned, when no gateway listened - not an error', async () => {
    post.mockResolvedValue({ data: { receivers: 0 } });

    await expect(service.announce('user-1')).resolves.toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('accuses and throws a 503 when chat-delivery cannot be reached, so a retry sends it again', async () => {
    post.mockRejectedValue(new Error('connect ECONNREFUSED'));

    await expect(service.announce('user-1')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
