import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@modelcontextprotocol/sdk/client/sse.js', () => ({
  SSEClientTransport: vi.fn().mockImplementation(() => ({ kind: 'sse' })),
}));

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: vi.fn().mockImplementation(() => ({ kind: 'streamable-http' })),
}));

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => ({
  StdioClientTransport: vi.fn().mockImplementation(() => ({ kind: 'stdio' })),
}));

import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createUpstreamTransport } from './upstream-transport';
import type { UpstreamConfig } from './upstream.interface';

const MockedSse = vi.mocked(SSEClientTransport);
const MockedStreamable = vi.mocked(StreamableHTTPClientTransport);
const MockedStdio = vi.mocked(StdioClientTransport);

const url = 'http://localhost:4001/mcp';

describe('createUpstreamTransport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe.each([
    ['streamable-http', MockedStreamable],
    ['sse', MockedSse],
  ] as const)('%s', (transport, MockedTransport) => {
    const config = (extra: Partial<UpstreamConfig> = {}): UpstreamConfig => ({
      name: 'crm',
      transport,
      url,
      ...extra,
    });

    it('passes only the URL when the upstream has no credentials', () => {
      const created = createUpstreamTransport(config());

      expect(created).toEqual({ kind: transport });
      expect(MockedTransport).toHaveBeenCalledTimes(1);
      expect(MockedTransport.mock.calls[0]).toEqual([new URL(url)]);
    });

    it('sends the static headers with every request of the shared connection', () => {
      createUpstreamTransport(
        config({ headers: { Authorization: 'Bearer service', 'X-Env': 'p' } }),
      );

      expect(MockedTransport.mock.calls[0]).toEqual([
        new URL(url),
        { requestInit: { headers: { Authorization: 'Bearer service', 'X-Env': 'p' } } },
      ]);
    });

    it('hands the auth provider and the custom fetch to the transport', () => {
      const authProvider = { tokens: vi.fn() } as never;
      const fetch = vi.fn();

      createUpstreamTransport(config({ authProvider, fetch }));

      expect(MockedTransport.mock.calls[0]).toEqual([new URL(url), { authProvider, fetch }]);
      expect(MockedTransport.mock.calls[0][1]?.authProvider).toBe(authProvider);
      expect(MockedTransport.mock.calls[0][1]?.fetch).toBe(fetch);
    });

    it('ignores an empty headers object', () => {
      createUpstreamTransport(config({ headers: {} }));

      expect(MockedTransport.mock.calls[0]).toEqual([new URL(url)]);
    });

    it('does not share the headers object with the configuration', () => {
      const headers = { Authorization: 'Bearer service' };

      createUpstreamTransport(config({ headers }));

      expect(MockedTransport.mock.calls[0][1]?.requestInit?.headers).not.toBe(headers);
    });

    it('builds a per-caller connection from the caller credentials alone', () => {
      const staticProvider = { tokens: vi.fn() } as never;
      const callerFetch = vi.fn();

      createUpstreamTransport(
        config({
          headers: { Authorization: 'Bearer service', 'X-Env': 'p' },
          authProvider: staticProvider,
          fetch: vi.fn(),
        }),
        { headers: { Authorization: 'Bearer alice' }, fetch: callerFetch },
      );

      expect(MockedTransport.mock.calls[0]).toEqual([
        new URL(url),
        { requestInit: { headers: { Authorization: 'Bearer alice' } }, fetch: callerFetch },
      ]);
    });

    it('applies none of the static credentials to a per-caller connection without any', () => {
      createUpstreamTransport(
        config({ headers: { Authorization: 'Bearer service' }, authProvider: {} as never }),
        {},
      );

      expect(MockedTransport.mock.calls[0]).toEqual([new URL(url)]);
    });

    it('requires a URL', () => {
      expect(() => createUpstreamTransport(config({ url: undefined }))).toThrow(
        `Upstream "crm" uses ${transport} transport but is missing required "url" field`,
      );
      expect(MockedTransport).not.toHaveBeenCalled();
    });
  });

  describe('stdio', () => {
    const config = (extra: Partial<UpstreamConfig> = {}): UpstreamConfig => ({
      name: 'local',
      transport: 'stdio',
      command: 'node',
      ...extra,
    });

    it('spawns the configured command', () => {
      createUpstreamTransport(config({ args: ['server.js'], env: { A: 'b' }, cwd: '/srv' }));

      expect(MockedStdio).toHaveBeenCalledWith({
        command: 'node',
        args: ['server.js'],
        env: { A: 'b' },
        cwd: '/srv',
      });
    });

    it('requires a command', () => {
      expect(() => createUpstreamTransport(config({ command: undefined }))).toThrow(
        'Upstream "local" uses stdio transport but is missing required "command" field',
      );
    });

    it('rejects static HTTP credentials', () => {
      expect(() => createUpstreamTransport(config({ headers: { Authorization: 'x' } }))).toThrow(
        'Upstream "local" uses stdio transport, which does not support "headers"',
      );
      expect(MockedStdio).not.toHaveBeenCalled();
    });

    it('rejects a per-caller connection', () => {
      expect(() => createUpstreamTransport(config(), { headers: { Authorization: 'x' } })).toThrow(
        'Upstream "local" uses stdio transport, which does not support per-caller connections',
      );
      expect(MockedStdio).not.toHaveBeenCalled();
    });
  });

  it('rejects an unknown transport', () => {
    expect(() => createUpstreamTransport({ name: 'x', transport: 'websocket' as never })).toThrow(
      'Unsupported upstream transport: websocket',
    );
  });

  it('rejects invalid pool limits before creating a transport', () => {
    expect(() =>
      createUpstreamTransport({
        name: 'crm',
        transport: 'streamable-http',
        url,
        callerPool: { maxSize: 0 },
      }),
    ).toThrow('"callerPool.maxSize" must be a positive integer');
    expect(MockedStreamable).not.toHaveBeenCalled();
  });
});
