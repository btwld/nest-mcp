import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { isJsonContentType, readJsonBody } from './json-body.util';

function makeRequest(
  body: string | string[],
  headers: Record<string, string> = {},
): IncomingMessage {
  const stream = Readable.from(
    Array.isArray(body) ? body.map((part) => Buffer.from(part)) : [Buffer.from(body)],
  );
  return Object.assign(stream, { headers }) as unknown as IncomingMessage;
}

describe('isJsonContentType', () => {
  it('matches the application/json media type with or without parameters', () => {
    expect(isJsonContentType('application/json')).toBe(true);
    expect(isJsonContentType('Application/JSON; charset=utf-8')).toBe(true);
    expect(isJsonContentType(['application/json'])).toBe(true);
  });

  it('rejects other media types and missing headers', () => {
    expect(isJsonContentType('text/plain')).toBe(false);
    expect(isJsonContentType('application/json-seq')).toBe(false);
    expect(isJsonContentType(undefined)).toBe(false);
  });
});

describe('readJsonBody', () => {
  const json = { 'content-type': 'application/json' };

  it('parses a JSON body delivered in several chunks', async () => {
    const req = makeRequest(['{"jsonrpc":"2.0",', '"id":1,"method":"ping"}'], json);
    await expect(readJsonBody(req)).resolves.toEqual({
      kind: 'parsed',
      value: { jsonrpc: '2.0', id: 1, method: 'ping' },
    });
  });

  it('leaves a non-JSON request unread', async () => {
    const req = makeRequest('plain text', { 'content-type': 'text/plain' });
    await expect(readJsonBody(req)).resolves.toEqual({ kind: 'skipped' });
    expect((req as unknown as Readable).readableEnded).toBe(false);
  });

  it('reports invalid JSON', async () => {
    await expect(readJsonBody(makeRequest('{not json', json))).resolves.toEqual({
      kind: 'invalid',
    });
  });

  it('refuses a declared length over the limit without reading', async () => {
    const req = makeRequest('{}', { ...json, 'content-length': '999' });
    await expect(readJsonBody(req, 10)).resolves.toEqual({ kind: 'too-large' });
    expect((req as unknown as Readable).readableEnded).toBe(false);
  });

  it('stops once more than the limit has arrived', async () => {
    const req = makeRequest(['{"a":"', 'x'.repeat(50), '"}'], json);
    await expect(readJsonBody(req, 20)).resolves.toEqual({ kind: 'too-large' });
  });
});
