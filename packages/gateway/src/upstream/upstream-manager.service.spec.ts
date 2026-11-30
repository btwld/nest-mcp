import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => {
  const MockClient = vi.fn().mockImplementation(() => ({
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    setRequestHandler: vi.fn(),
    setNotificationHandler: vi.fn(),
  }));
  return { Client: MockClient };
});

vi.mock('@modelcontextprotocol/sdk/client/sse.js', () => {
  const MockSSE = vi.fn().mockImplementation(() => ({}));
  return { SSEClientTransport: MockSSE };
});

vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => {
  const MockStreamable = vi.fn().mockImplementation(() => ({}));
  return { StreamableHTTPClientTransport: MockStreamable };
});

vi.mock('@modelcontextprotocol/sdk/client/stdio.js', () => {
  const MockStdio = vi.fn().mockImplementation(() => ({}));
  return { StdioClientTransport: MockStdio };
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  TaskStatusNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { UpstreamManagerService } from './upstream-manager.service';
import type { UpstreamConfig } from './upstream.interface';

const MockedClient = vi.mocked(Client);
const MockedSSE = vi.mocked(SSEClientTransport);
const MockedStreamable = vi.mocked(StreamableHTTPClientTransport);
const MockedStdio = vi.mocked(StdioClientTransport);

describe('UpstreamManagerService', () => {
  let service: UpstreamManagerService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new UpstreamManagerService();
  });

  describe('createTransport (via connect)', () => {
    it('should create SSEClientTransport for sse transport', async () => {
      const config: UpstreamConfig = {
        name: 'sse-server',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await service.connect(config);

      expect(MockedSSE).toHaveBeenCalledWith(new URL('http://localhost:3000/sse'));
      expect(service.isConnected('sse-server')).toBe(true);
    });

    it('should create StreamableHTTPClientTransport for streamable-http transport', async () => {
      const config: UpstreamConfig = {
        name: 'http-server',
        transport: 'streamable-http',
        url: 'http://localhost:3000/mcp',
      };

      await service.connect(config);

      expect(MockedStreamable).toHaveBeenCalledWith(new URL('http://localhost:3000/mcp'));
      expect(service.isConnected('http-server')).toBe(true);
    });

    it('should support stdio transport', async () => {
      const config: UpstreamConfig = {
        name: 'stdio-server',
        transport: 'stdio',
        command: 'node',
        args: ['server.js'],
        env: { NODE_ENV: 'production' },
        cwd: '/tmp',
      };

      await service.connect(config);

      expect(MockedStdio).toHaveBeenCalledWith({
        command: 'node',
        args: ['server.js'],
        env: { NODE_ENV: 'production' },
        cwd: '/tmp',
      });
      expect(service.isConnected('stdio-server')).toBe(true);
    });

    it('should store error for stdio config missing command', async () => {
      const config: UpstreamConfig = {
        name: 'bad-stdio',
        transport: 'stdio',
      };

      await service.connect(config);

      expect(MockedStdio).not.toHaveBeenCalled();
      expect(service.isConnected('bad-stdio')).toBe(false);
      const status = service.getStatus('bad-stdio');
      expect(status?.error).toContain('missing required "command" field');
    });

    it('should store error for sse config missing url', async () => {
      const config: UpstreamConfig = {
        name: 'bad-sse',
        transport: 'sse',
      };

      await service.connect(config);

      expect(MockedSSE).not.toHaveBeenCalled();
      expect(service.isConnected('bad-sse')).toBe(false);
      const status = service.getStatus('bad-sse');
      expect(status?.error).toContain('missing required "url" field');
    });

    it('should store error for streamable-http config missing url', async () => {
      const config: UpstreamConfig = {
        name: 'bad-http',
        transport: 'streamable-http',
      };

      await service.connect(config);

      expect(MockedStreamable).not.toHaveBeenCalled();
      expect(service.isConnected('bad-http')).toBe(false);
      const status = service.getStatus('bad-http');
      expect(status?.error).toContain('missing required "url" field');
    });

    it('should throw for unsupported transport type', async () => {
      const config = {
        name: 'bad-transport',
        transport: 'websocket' as UpstreamConfig['transport'],
      } as UpstreamConfig;

      await service.connect(config);

      expect(service.isConnected('bad-transport')).toBe(false);
      const status = service.getStatus('bad-transport');
      expect(status?.error).toContain('Unsupported upstream transport');
    });
  });

  describe('connect', () => {
    it('should skip already connected upstream', async () => {
      const config: UpstreamConfig = {
        name: 'server',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await service.connect(config);
      await service.connect(config);

      expect(MockedClient).toHaveBeenCalledTimes(1);
    });
  });

  describe('connectAll', () => {
    it('should connect only enabled upstreams', async () => {
      const configs: UpstreamConfig[] = [
        { name: 'enabled', transport: 'sse', url: 'http://localhost:3000/sse' },
        { name: 'disabled', transport: 'sse', url: 'http://localhost:3001/sse', enabled: false },
      ];

      await service.connectAll(configs);

      expect(service.isConnected('enabled')).toBe(true);
      expect(service.getStatus('disabled')).toBeUndefined();
    });
  });

  describe('disconnect', () => {
    it('should close client and remove from map', async () => {
      const config: UpstreamConfig = {
        name: 'server',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await service.connect(config);
      await service.disconnect('server');

      expect(service.getClient('server')).toBeUndefined();
    });

    it('should be a no-op for unknown upstream', async () => {
      await expect(service.disconnect('nonexistent')).resolves.toBeUndefined();
    });

    it('logs a warning and still removes upstream when client.close() throws', async () => {
      const config: UpstreamConfig = {
        name: 'err-server',
        transport: 'sse',
        url: 'http://localhost/sse',
      };
      await service.connect(config);

      // Make the mock client's close() reject
      const mockClient = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      mockClient.close.mockRejectedValueOnce(new Error('close failed'));

      // Should resolve without throwing
      await expect(service.disconnect('err-server')).resolves.toBeUndefined();

      // Upstream should have been removed
      expect(service.getClient('err-server')).toBeUndefined();
    });
  });

  describe('status methods', () => {
    it('should return all statuses', async () => {
      await service.connect({ name: 'a', transport: 'sse', url: 'http://a' });
      await service.connect({ name: 'b', transport: 'sse', url: 'http://b' });

      const statuses = service.getAllStatuses();

      expect(statuses).toHaveLength(2);
      expect(statuses.map((s) => s.name)).toEqual(['a', 'b']);
    });

    it('should return undefined status for unknown upstream', () => {
      expect(service.getStatus('unknown')).toBeUndefined();
    });

    it('should update healthy state via setHealthy', async () => {
      await service.connect({ name: 'a', transport: 'sse', url: 'http://a' });

      service.setHealthy('a', false, 'timed out');

      expect(service.isHealthy('a')).toBe(false);
      expect(service.getStatus('a')?.error).toBe('timed out');
    });
  });

  describe('accessors', () => {
    it('getAllNames returns names of all connected upstreams', async () => {
      await service.connect({ name: 'alpha', transport: 'sse', url: 'http://alpha' });
      await service.connect({ name: 'beta', transport: 'sse', url: 'http://beta' });

      expect(service.getAllNames()).toEqual(['alpha', 'beta']);
    });

    it('getConfig returns the config for a connected upstream', async () => {
      const config: UpstreamConfig = { name: 'cfg-server', transport: 'sse', url: 'http://x' };
      await service.connect(config);

      expect(service.getConfig('cfg-server')).toBe(config);
    });

    it('getConfig returns undefined for unknown upstream', () => {
      expect(service.getConfig('nonexistent')).toBeUndefined();
    });

    it('getAllConfigs returns configs of all upstreams', async () => {
      const c1: UpstreamConfig = { name: 'a', transport: 'sse', url: 'http://a' };
      const c2: UpstreamConfig = { name: 'b', transport: 'sse', url: 'http://b' };
      await service.connect(c1);
      await service.connect(c2);

      const configs = service.getAllConfigs();
      expect(configs).toHaveLength(2);
      expect(configs).toContain(c1);
      expect(configs).toContain(c2);
    });

    it('getManaged returns the managed upstream', async () => {
      await service.connect({ name: 'managed-server', transport: 'sse', url: 'http://m' });

      const managed = service.getManaged('managed-server');
      expect(managed).toBeDefined();
      expect(managed?.config.name).toBe('managed-server');
      expect(managed?.connected).toBe(true);
    });

    it('getManaged returns undefined for unknown upstream', () => {
      expect(service.getManaged('nonexistent')).toBeUndefined();
    });

    it('setHealthy is a no-op for unknown upstream', () => {
      expect(() => service.setHealthy('nonexistent', false, 'err')).not.toThrow();
    });
  });

  describe('disconnectAll', () => {
    it('disconnects all connected upstreams', async () => {
      await service.connect({ name: 'x', transport: 'sse', url: 'http://x' });
      await service.connect({ name: 'y', transport: 'sse', url: 'http://y' });

      await service.disconnectAll();

      expect(service.getClient('x')).toBeUndefined();
      expect(service.getClient('y')).toBeUndefined();
    });

    it('onModuleDestroy calls disconnectAll', async () => {
      await service.connect({ name: 'z', transport: 'sse', url: 'http://z' });

      await service.onModuleDestroy();

      expect(service.getClient('z')).toBeUndefined();
    });
  });

  describe('sampling forwarder', () => {
    it('activateSampling stores forwarder and deactivateSampling removes it', () => {
      const forwarder = vi.fn();

      service.activateSampling('my-upstream', forwarder);
      // Access private field via any cast for assertion
      expect(
        (service as unknown as { samplingForwarders: Map<string, unknown> }).samplingForwarders.has(
          'my-upstream',
        ),
      ).toBe(true);

      service.deactivateSampling('my-upstream');
      expect(
        (service as unknown as { samplingForwarders: Map<string, unknown> }).samplingForwarders.has(
          'my-upstream',
        ),
      ).toBe(false);
    });

    it('throws when upstream requests sampling but no forwarder is active', async () => {
      const config: UpstreamConfig = {
        name: 'sampling-upstream',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };
      await service.connect(config);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      // First setRequestHandler call is for sampling (CreateMessageRequestSchema)
      const [, samplingHandler] = instance.setRequestHandler.mock.calls[0] as [
        unknown,
        (req: unknown) => Promise<unknown>,
      ];

      await expect(samplingHandler({})).rejects.toThrow(
        'Upstream "sampling-upstream" requested sampling but no downstream client context is active',
      );
    });

    it('forwards sampling request to active forwarder and returns result', async () => {
      const config: UpstreamConfig = {
        name: 'sampling-upstream',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };
      await service.connect(config);

      const samplingResult = {
        role: 'assistant' as const,
        content: { type: 'text', text: 'hello' },
        model: 'claude-3',
        stopReason: 'end_turn',
      };
      const forwarder = vi.fn().mockResolvedValue(samplingResult);
      service.activateSampling('sampling-upstream', forwarder);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      const [, samplingHandler] = instance.setRequestHandler.mock.calls[0] as [
        unknown,
        (req: { params: unknown }) => Promise<unknown>,
      ];

      const params = {
        messages: [{ role: 'user', content: { type: 'text', text: 'hi' } }],
        maxTokens: 100,
      };
      const result = await samplingHandler({ params });

      expect(forwarder).toHaveBeenCalledWith(params);
      expect(result).toEqual({
        role: 'assistant',
        content: { type: 'text', text: 'hello' },
        model: 'claude-3',
        stopReason: 'end_turn',
      });
    });
  });

  describe('elicitation forwarder', () => {
    it('activateElicitation stores forwarder and deactivateElicitation removes it', () => {
      const forwarder = vi.fn();

      service.activateElicitation('my-upstream', forwarder);
      expect(
        (service as unknown as { elicitForwarders: Map<string, unknown> }).elicitForwarders.has(
          'my-upstream',
        ),
      ).toBe(true);

      service.deactivateElicitation('my-upstream');
      expect(
        (service as unknown as { elicitForwarders: Map<string, unknown> }).elicitForwarders.has(
          'my-upstream',
        ),
      ).toBe(false);
    });

    it('throws when upstream requests elicitation but no forwarder is active', async () => {
      const config: UpstreamConfig = {
        name: 'elicit-upstream',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };
      await service.connect(config);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      // Second setRequestHandler call is for elicitation (ElicitRequestSchema)
      const [, elicitHandler] = instance.setRequestHandler.mock.calls[1] as [
        unknown,
        (req: unknown) => Promise<unknown>,
      ];

      await expect(elicitHandler({})).rejects.toThrow(
        'Upstream "elicit-upstream" requested elicitation but no downstream client context is active',
      );
    });

    it('forwards elicitation request to active forwarder and returns result', async () => {
      const config: UpstreamConfig = {
        name: 'elicit-upstream',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };
      await service.connect(config);

      const elicitResult = { action: 'accept' as const, content: {} };
      const forwarder = vi.fn().mockResolvedValue(elicitResult);
      service.activateElicitation('elicit-upstream', forwarder);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      const [, elicitHandler] = instance.setRequestHandler.mock.calls[1] as [
        unknown,
        (req: { params: unknown }) => Promise<unknown>,
      ];

      const params = {
        method: 'elicitation/create',
        params: { message: 'test', requestedSchema: { type: 'object', properties: {} } },
      };
      const result = await elicitHandler({ params });

      expect(forwarder).toHaveBeenCalledWith(params);
      expect(result).toEqual(elicitResult);
    });
  });

  describe('roots passthrough', () => {
    it('should pass roots to connectAll and register ListRootsRequestSchema handler', async () => {
      const roots = [{ uri: 'file:///workspace', name: 'workspace' }];
      const config: UpstreamConfig = {
        name: 'server-with-roots',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await service.connectAll([config], roots);

      // Client should have been created (setRequestHandler called for sampling, elicitation, roots)
      expect(MockedClient).toHaveBeenCalledTimes(1);
      const instance = MockedClient.mock.results[0].value;
      // setRequestHandler should have been called 3 times: sampling, elicitation, roots
      expect(instance.setRequestHandler).toHaveBeenCalledTimes(3);
    });

    it('should not register ListRootsRequestSchema handler when no roots provided', async () => {
      const config: UpstreamConfig = {
        name: 'server-no-roots',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await service.connect(config);

      const instance = MockedClient.mock.results[0].value;
      // Only sampling and elicitation handlers
      expect(instance.setRequestHandler).toHaveBeenCalledTimes(2);
    });
  });

  describe('task status notification passthrough', () => {
    it('registers setNotificationHandler when registry is provided', async () => {
      const mockRegistry = { broadcastNotification: vi.fn() };
      const serviceWithRegistry = new UpstreamManagerService(mockRegistry as never);
      const config: UpstreamConfig = {
        name: 'task-server',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await serviceWithRegistry.connect(config);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      expect(instance.setNotificationHandler).toHaveBeenCalledWith(
        TaskStatusNotificationSchema,
        expect.any(Function),
      );
    });

    it('does not register setNotificationHandler when no registry is provided', async () => {
      // service is created without registry in beforeEach
      const config: UpstreamConfig = {
        name: 'no-registry-server',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await service.connect(config);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      expect(instance.setNotificationHandler).not.toHaveBeenCalledWith(
        TaskStatusNotificationSchema,
        expect.any(Function),
      );
    });

    it('prefixes taskId with upstream name and calls broadcastNotification', async () => {
      const broadcastNotification = vi.fn();
      const mockRegistry = { broadcastNotification };
      const serviceWithRegistry = new UpstreamManagerService(mockRegistry as never);
      const config: UpstreamConfig = {
        name: 'my-upstream',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
      };

      await serviceWithRegistry.connect(config);

      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;
      // Extract the registered notification handler
      const [, handler] = instance.setNotificationHandler.mock.calls.find(
        ([schema]: [unknown]) => schema === TaskStatusNotificationSchema,
      ) as [unknown, (n: unknown) => void];

      // Simulate the upstream emitting a task status notification
      handler({ params: { taskId: 't1', status: 'completed', progress: 1 } });

      expect(broadcastNotification).toHaveBeenCalledWith('notifications/tasks/status', {
        taskId: 'my-upstream::t1',
        status: 'completed',
        progress: 1,
      });
    });
  });

  describe('upstream list changes', () => {
    const config: UpstreamConfig = {
      name: 'lists',
      transport: 'sse',
      url: 'http://localhost:3000/sse',
    };

    const handlerFor = (
      instance: { setNotificationHandler: ReturnType<typeof vi.fn> },
      schema: unknown,
    ) =>
      (
        instance.setNotificationHandler.mock.calls.find(([s]: [unknown]) => s === schema) as [
          unknown,
          () => void,
        ]
      )[1];

    it.each([
      [ToolListChangedNotificationSchema, 'tools'],
      [ResourceListChangedNotificationSchema, 'resources'],
      [PromptListChangedNotificationSchema, 'prompts'],
    ])('emits a list_changed event for %#', async (schema, kind) => {
      const listener = vi.fn();
      service.onUpstreamChange(listener);
      await service.connect(config);
      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;

      handlerFor(instance, schema)();

      expect(listener).toHaveBeenCalledWith({
        upstreamName: 'lists',
        kinds: [kind],
        reason: 'list_changed',
      });
    });

    it('stops delivering events after unsubscribe', async () => {
      const listener = vi.fn();
      const unsubscribe = service.onUpstreamChange(listener);
      await service.connect(config);
      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;

      unsubscribe();
      handlerFor(instance, ToolListChangedNotificationSchema)();

      expect(listener).not.toHaveBeenCalled();
    });

    it('keeps notifying other listeners when one throws', async () => {
      const failing = vi.fn(() => {
        throw new Error('boom');
      });
      const ok = vi.fn();
      service.onUpstreamChange(failing);
      service.onUpstreamChange(ok);
      await service.connect(config);
      const instance = MockedClient.mock.results[MockedClient.mock.results.length - 1].value;

      handlerFor(instance, PromptListChangedNotificationSchema)();

      expect(ok).toHaveBeenCalled();
    });
  });

  describe('reconnect', () => {
    const base: UpstreamConfig = {
      name: 'flaky',
      transport: 'sse',
      url: 'http://localhost:3000/sse',
    };

    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const latestClient = () =>
      MockedClient.mock.results[MockedClient.mock.results.length - 1].value;

    it('reconnects with a fresh client after the connection closes', async () => {
      const listener = vi.fn();
      service.onUpstreamChange(listener);
      await service.connect({ ...base, reconnect: { enabled: true, delayMs: 100 } });
      const first = latestClient();

      first.onclose();
      expect(service.isHealthy('flaky')).toBe(false);
      expect(service.isConnected('flaky')).toBe(false);
      expect(service.isReconnecting('flaky')).toBe(true);

      await vi.advanceTimersByTimeAsync(100);

      expect(MockedClient).toHaveBeenCalledTimes(2);
      expect(service.getClient('flaky')).toBe(latestClient());
      expect(service.getClient('flaky')).not.toBe(first);
      expect(service.isHealthy('flaky')).toBe(true);
      expect(service.isConnected('flaky')).toBe(true);
      expect(service.isReconnecting('flaky')).toBe(false);
      expect(listener).toHaveBeenCalledWith({
        upstreamName: 'flaky',
        kinds: ['tools', 'resources', 'prompts'],
        reason: 'reconnected',
      });
    });

    it('does not reconnect when reconnect is not enabled', async () => {
      await service.connect(base);
      latestClient().onclose();

      await vi.advanceTimersByTimeAsync(60000);

      expect(MockedClient).toHaveBeenCalledTimes(1);
      expect(service.isHealthy('flaky')).toBe(false);
      expect(service.getStatus('flaky')?.error).toBe('Connection closed');
    });

    it('backs off exponentially and gives up after maxRetries', async () => {
      await service.connect({ ...base, reconnect: { enabled: true, maxRetries: 3, delayMs: 100 } });
      const refusing = () =>
        ({
          connect: vi.fn().mockRejectedValue(new Error('refused')),
          close: vi.fn().mockResolvedValue(undefined),
          setRequestHandler: vi.fn(),
          setNotificationHandler: vi.fn(),
        }) as never;
      MockedClient.mockImplementationOnce(refusing)
        .mockImplementationOnce(refusing)
        .mockImplementationOnce(refusing);

      const result = service.reconnect('flaky');
      await vi.advanceTimersByTimeAsync(99);
      expect(MockedClient).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(MockedClient).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(200);
      expect(MockedClient).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(400);
      expect(MockedClient).toHaveBeenCalledTimes(4);

      await expect(result).resolves.toBe(false);
      expect(service.isHealthy('flaky')).toBe(false);
      expect(service.getStatus('flaky')?.error).toBe('refused');
    });

    it('shares one in-flight cycle between concurrent callers', async () => {
      await service.connect({ ...base, reconnect: { enabled: true, delayMs: 10 } });

      const a = service.reconnect('flaky');
      const b = service.reconnect('flaky');
      expect(b).toBe(a);
      await vi.advanceTimersByTimeAsync(10);

      await expect(a).resolves.toBe(true);
      expect(MockedClient).toHaveBeenCalledTimes(2);
    });

    it('retries the initial connection when it fails and reconnect is enabled', async () => {
      MockedClient.mockImplementationOnce(
        () =>
          ({
            connect: vi.fn().mockRejectedValue(new Error('not up yet')),
            close: vi.fn().mockResolvedValue(undefined),
            setRequestHandler: vi.fn(),
            setNotificationHandler: vi.fn(),
          }) as never,
      );

      await service.connect({ ...base, reconnect: { enabled: true, delayMs: 50 } });
      expect(service.isConnected('flaky')).toBe(false);

      await vi.advanceTimersByTimeAsync(50);

      expect(service.isConnected('flaky')).toBe(true);
    });

    it('ignores onclose of a client closed by disconnect', async () => {
      await service.connect({ ...base, reconnect: { enabled: true, delayMs: 10 } });
      const client = latestClient();
      client.close.mockImplementation(async () => client.onclose?.());

      await service.disconnect('flaky');
      await vi.advanceTimersByTimeAsync(1000);

      expect(MockedClient).toHaveBeenCalledTimes(1);
      expect(service.getClient('flaky')).toBeUndefined();
    });

    it('stops a pending reconnect when the upstream is disconnected', async () => {
      await service.connect({ ...base, reconnect: { enabled: true, delayMs: 1000 } });

      const result = service.reconnect('flaky');
      await service.disconnect('flaky');
      await vi.advanceTimersByTimeAsync(1000);

      await expect(result).resolves.toBe(false);
      expect(MockedClient).toHaveBeenCalledTimes(1);
    });

    it('returns false for an unknown upstream', async () => {
      await expect(service.reconnect('nope')).resolves.toBe(false);
    });

    it('does not reconnect after module destroy', async () => {
      await service.connect({ ...base, reconnect: { enabled: true, delayMs: 10 } });
      await service.onModuleDestroy();

      await expect(service.reconnect('flaky')).resolves.toBe(false);
    });
  });

  describe('static upstream credentials', () => {
    it('authenticates the shared connection with the configured headers', async () => {
      await service.connect({
        name: 'crm',
        transport: 'streamable-http',
        url: 'http://localhost:3000/mcp',
        headers: { Authorization: 'Bearer service-token' },
      });

      expect(MockedStreamable).toHaveBeenCalledWith(new URL('http://localhost:3000/mcp'), {
        requestInit: { headers: { Authorization: 'Bearer service-token' } },
      });
      expect(service.isConnected('crm')).toBe(true);
    });

    it('hands the auth provider and the custom fetch to the shared connection', async () => {
      const authProvider = { tokens: vi.fn() } as never;
      const fetch = vi.fn();

      await service.connect({
        name: 'legacy',
        transport: 'sse',
        url: 'http://localhost:3000/sse',
        authProvider,
        fetch,
      });

      expect(MockedSSE).toHaveBeenCalledWith(new URL('http://localhost:3000/sse'), {
        authProvider,
        fetch,
      });
    });

    it('uses the same credentials again when it reconnects', async () => {
      await service.connect({
        name: 'crm',
        transport: 'streamable-http',
        url: 'http://localhost:3000/mcp',
        headers: { Authorization: 'Bearer service-token' },
        reconnect: { enabled: true, delayMs: 0 },
      });

      await expect(service.reconnect('crm')).resolves.toBe(true);

      expect(MockedStreamable).toHaveBeenCalledTimes(2);
      expect(MockedStreamable.mock.calls[1]).toEqual(MockedStreamable.mock.calls[0]);
    });

    it('stores an error for HTTP credentials on a stdio upstream', async () => {
      await service.connect({
        name: 'local',
        transport: 'stdio',
        command: 'node',
        headers: { Authorization: 'Bearer nope' },
      });

      expect(MockedStdio).not.toHaveBeenCalled();
      expect(service.isConnected('local')).toBe(false);
      expect(service.getStatus('local')?.error).toContain(
        'uses stdio transport, which does not support "headers"',
      );
    });

    it('stores an error for a per-caller resolver on a stdio upstream', async () => {
      await service.connect({
        name: 'local',
        transport: 'stdio',
        command: 'node',
        callerCredentials: () => 'shared',
      });

      expect(service.isConnected('local')).toBe(false);
      expect(service.getStatus('local')?.error).toContain('does not support "callerCredentials"');
    });
  });

  describe('per-caller connections', () => {
    const url = 'http://localhost:3000/mcp';
    const alice = { user: { id: 'alice' }, sessionId: 's-1' };
    const bob = { user: { id: 'bob' }, sessionId: 's-2' };

    const upstream = (extra: Partial<UpstreamConfig> = {}): UpstreamConfig => ({
      name: 'crm',
      transport: 'streamable-http',
      url,
      headers: { Authorization: 'Bearer service-token' },
      callerCredentials: ({ user }) => ({
        headers: { Authorization: `Bearer upstream-${user?.id}` },
      }),
      ...extra,
    });

    const clientAt = (index: number) => MockedClient.mock.results[index].value;

    const acquire = async (caller: { user: { id: string } }, name = 'crm') => {
      const resolved = await service.resolveCaller(name, caller);
      if (!resolved) throw new Error('expected per-caller credentials');
      return service.acquireCallerClient(resolved);
    };

    describe('resolveCaller', () => {
      it('resolves to undefined for an upstream without a resolver', async () => {
        await service.connect({ name: 'plain', transport: 'streamable-http', url });

        await expect(service.resolveCaller('plain', alice)).resolves.toBeUndefined();
      });

      it('resolves to undefined for an unknown upstream', async () => {
        await expect(service.resolveCaller('nope', alice)).resolves.toBeUndefined();
      });

      it('runs the resolver of the upstream for the caller', async () => {
        const callerCredentials = vi.fn().mockResolvedValue({ headers: { 'x-user': 'alice' } });
        await service.connect(upstream({ callerCredentials }));

        const resolved = await service.resolveCaller('crm', alice);

        expect(callerCredentials).toHaveBeenCalledWith(
          expect.objectContaining({ upstreamName: 'crm', user: alice.user, sessionId: 's-1' }),
        );
        expect(resolved).toMatchObject({
          upstreamName: 'crm',
          principal: 'alice',
          credentials: { headers: { 'x-user': 'alice' } },
        });
      });

      it('resolves to undefined when the resolver chooses the shared connection', async () => {
        await service.connect(upstream({ callerCredentials: () => 'shared' }));

        await expect(service.resolveCaller('crm', alice)).resolves.toBeUndefined();
      });

      it('rejects with a generic error when the resolver throws, and logs the cause', async () => {
        const warn = vi
          .spyOn((service as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn')
          .mockImplementation(() => undefined);
        await service.connect(
          upstream({
            callerCredentials: () => {
              throw new Error('exchange failed');
            },
          }),
        );

        await expect(service.resolveCaller('crm', alice)).rejects.toThrow(
          'Could not resolve credentials for upstream "crm"',
        );
        expect(warn).toHaveBeenCalledWith(
          'Refusing a call to upstream "crm": Could not resolve credentials for upstream "crm" (exchange failed)',
        );
        expect(MockedClient).toHaveBeenCalledTimes(1);
      });
    });

    it('opens nothing for callers at startup', async () => {
      await service.connect(upstream());

      expect(MockedClient).toHaveBeenCalledTimes(1);
      expect(service.getCallerConnectionCount('crm')).toBe(0);
    });

    it('opens the caller connection with the credentials of the caller only', async () => {
      await service.connect(upstream());

      const lease = await acquire(alice);

      expect(MockedClient).toHaveBeenCalledTimes(2);
      expect(lease.client).toBe(clientAt(1));
      expect(lease.client).not.toBe(service.getClient('crm'));
      expect(MockedStreamable.mock.calls).toEqual([
        [new URL(url), { requestInit: { headers: { Authorization: 'Bearer service-token' } } }],
        [new URL(url), { requestInit: { headers: { Authorization: 'Bearer upstream-alice' } } }],
      ]);
    });

    it('reuses the connection of a principal and separates principals', async () => {
      await service.connect(upstream());

      const first = await acquire(alice);
      first.release();
      const second = await acquire(alice);
      const other = await acquire(bob);

      expect(second.client).toBe(first.client);
      expect(other.client).not.toBe(first.client);
      expect(MockedClient).toHaveBeenCalledTimes(3);
      expect(service.getCallerConnectionCount('crm')).toBe(2);
    });

    it('keeps the shared connection for lists and health checks', async () => {
      await service.connect(upstream());
      const shared = service.getClient('crm');

      await acquire(alice);

      expect(service.getClient('crm')).toBe(shared);
      expect(service.isHealthy('crm')).toBe(true);
    });

    it('does not track list changes or task status on a caller connection', async () => {
      const withRegistry = new UpstreamManagerService({ broadcastNotification: vi.fn() } as never);
      await withRegistry.connect(upstream());

      const resolved = await withRegistry.resolveCaller('crm', alice);
      await withRegistry.acquireCallerClient(resolved as never);

      expect(clientAt(0).setNotificationHandler).toHaveBeenCalledTimes(4);
      expect(clientAt(1).setNotificationHandler).not.toHaveBeenCalled();
    });

    it('advertises the gateway roots on a caller connection', async () => {
      await service.connectAll([upstream()], [{ uri: 'file:///workspace', name: 'workspace' }]);

      await acquire(alice);

      expect(MockedClient.mock.calls[1][1]).toEqual({
        capabilities: { sampling: {}, elicitation: {}, roots: { listChanged: true } },
      });
      expect(clientAt(1).setRequestHandler).toHaveBeenCalledTimes(3);
    });

    it('bounds the handshake of a caller connection by the upstream timeout', async () => {
      await service.connect(upstream({ timeout: 5000 }));
      await service.connect(upstream({ name: 'erp' }));

      await acquire(alice, 'crm');
      await acquire(alice, 'erp');

      expect(clientAt(2).connect).toHaveBeenCalledWith(expect.anything(), { timeout: 5000 });
      expect(clientAt(3).connect).toHaveBeenCalledWith(expect.anything(), undefined);
    });

    it('rejects and closes the client when the caller connection cannot be opened', async () => {
      await service.connect(upstream());
      const failing = {
        connect: vi.fn().mockRejectedValue(new Error('HTTP 401')),
        close: vi.fn().mockResolvedValue(undefined),
        setRequestHandler: vi.fn(),
        setNotificationHandler: vi.fn(),
      };
      MockedClient.mockImplementationOnce(() => failing as never);

      await expect(acquire(alice)).rejects.toThrow('HTTP 401');

      expect(failing.close).toHaveBeenCalled();
      expect(service.getCallerConnectionCount('crm')).toBe(0);
      // The shared connection is unaffected and the next call tries again.
      expect(service.isHealthy('crm')).toBe(true);
      await expect(acquire(alice)).resolves.toBeDefined();
    });

    it('refuses a caller connection to an upstream that is not connected', async () => {
      await expect(
        service.acquireCallerClient({
          upstreamName: 'nope',
          principal: 'alice',
          credentials: {},
          fingerprint: 'f',
        }),
      ).rejects.toThrow('Upstream "nope" is not connected');
    });

    it('applies the pool limits of the upstream', async () => {
      await service.connect(upstream({ callerPool: { maxSize: 1 } }));

      await acquire(alice);

      await expect(acquire(bob)).rejects.toThrow(
        'All 1 per-caller connections to upstream "crm" are in use',
      );
    });

    describe('sampling and elicitation', () => {
      const handlersOf = (client: ReturnType<typeof clientAt>) => ({
        sampling: client.setRequestHandler.mock.calls[0][1] as (req: unknown) => Promise<unknown>,
        elicitation: client.setRequestHandler.mock.calls[1][1] as (
          req: unknown,
        ) => Promise<unknown>,
      });
      const samplingResult = {
        role: 'assistant',
        content: { type: 'text', text: 'ok' },
        model: 'm',
      };

      it('routes requests on a caller connection to the forwarders bound to it', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const createMessage = vi.fn().mockResolvedValue(samplingResult);
        const elicit = vi.fn().mockResolvedValue({ action: 'accept', content: {} });

        service.bindCallerForwarders(lease.client, { createMessage, elicit });
        const handlers = handlersOf(clientAt(1));

        await expect(handlers.sampling({ params: { maxTokens: 1 } })).resolves.toMatchObject({
          role: 'assistant',
          model: 'm',
        });
        await expect(handlers.elicitation({ params: { message: 'hi' } })).resolves.toEqual({
          action: 'accept',
          content: {},
        });
        expect(createMessage).toHaveBeenCalledWith({ maxTokens: 1 });
        expect(elicit).toHaveBeenCalledWith({ message: 'hi' });
      });

      it('keeps the forwarders of two callers apart', async () => {
        await service.connect(upstream());
        const aliceLease = await acquire(alice);
        const bobLease = await acquire(bob);
        const toAlice = vi.fn().mockResolvedValue(samplingResult);
        const toBob = vi.fn().mockResolvedValue(samplingResult);
        service.bindCallerForwarders(aliceLease.client, { createMessage: toAlice });
        service.bindCallerForwarders(bobLease.client, { createMessage: toBob });

        await handlersOf(clientAt(2)).sampling({ params: {} });

        expect(toBob).toHaveBeenCalledTimes(1);
        expect(toAlice).not.toHaveBeenCalled();
      });

      it('never falls back to the forwarders of the shared connection', async () => {
        await service.connect(upstream());
        await acquire(alice);
        const shared = vi.fn();
        service.activateSampling('crm', shared);
        service.activateElicitation('crm', shared);
        const handlers = handlersOf(clientAt(1));

        await expect(handlers.sampling({ params: {} })).rejects.toThrow(
          'Upstream "crm" requested sampling but no downstream client context is active',
        );
        await expect(handlers.elicitation({ params: {} })).rejects.toThrow(
          'Upstream "crm" requested elicitation but no downstream client context is active',
        );
        expect(shared).not.toHaveBeenCalled();
      });

      it('leaves the shared connection on its own forwarders', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        service.bindCallerForwarders(lease.client, { createMessage: vi.fn() });

        await expect(handlersOf(clientAt(0)).sampling({ params: {} })).rejects.toThrow(
          'requested sampling but no downstream client context is active',
        );
      });

      it('stops forwarding when the binding is released', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const createMessage = vi.fn();

        const stop = service.bindCallerForwarders(lease.client, { createMessage });
        stop();

        await expect(handlersOf(clientAt(1)).sampling({ params: {} })).rejects.toThrow(
          'no downstream client context is active',
        );
      });

      it('does not let a finished call remove the binding of a newer one', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const newer = vi.fn().mockResolvedValue(samplingResult);

        const stopOlder = service.bindCallerForwarders(lease.client, { createMessage: vi.fn() });
        service.bindCallerForwarders(lease.client, { createMessage: newer });
        stopOlder();

        await handlersOf(clientAt(1)).sampling({ params: {} });
        expect(newer).toHaveBeenCalledTimes(1);
      });

      it('keeps forwarding for an older call after a newer call of the same caller ends', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const older = vi.fn().mockResolvedValue(samplingResult);
        const newer = vi.fn().mockResolvedValue(samplingResult);

        service.bindCallerForwarders(lease.client, { createMessage: older });
        const stopNewer = service.bindCallerForwarders(lease.client, { createMessage: newer });
        stopNewer();
        stopNewer();

        await handlersOf(clientAt(1)).sampling({ params: {} });
        expect(older).toHaveBeenCalledTimes(1);
        expect(newer).not.toHaveBeenCalled();
      });

      it('skips a newer call that cannot take the request', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const older = vi.fn().mockResolvedValue({ action: 'accept', content: {} });

        service.bindCallerForwarders(lease.client, { elicit: older });
        service.bindCallerForwarders(lease.client, { createMessage: vi.fn() });

        await handlersOf(clientAt(1)).elicitation({ params: { message: 'hi' } });
        expect(older).toHaveBeenCalledTimes(1);
      });
    });

    describe('lifecycle', () => {
      it('closes the caller connections of an upstream that is disconnected', async () => {
        await service.connect(upstream());
        await service.connect(upstream({ name: 'erp' }));
        const idle = await acquire(alice);
        idle.release();
        await acquire(bob);
        await acquire(alice, 'erp');

        await service.disconnect('crm');

        expect(clientAt(2).close).toHaveBeenCalled();
        expect(clientAt(3).close).toHaveBeenCalled();
        expect(clientAt(4).close).not.toHaveBeenCalled();
        expect(service.getCallerConnectionCount('crm')).toBe(0);
        expect(service.getCallerConnectionCount('erp')).toBe(1);
      });

      it('closes every caller connection on module destroy and opens no more', async () => {
        await service.connect(upstream());
        const idle = await acquire(alice);
        idle.release();
        await acquire(bob);
        const resolved = await service.resolveCaller('crm', alice);

        await service.onModuleDestroy();

        expect(clientAt(1).close).toHaveBeenCalled();
        expect(clientAt(2).close).toHaveBeenCalled();
        expect(service.getCallerConnectionCount('crm')).toBe(0);
        await expect(service.acquireCallerClient(resolved as never)).rejects.toThrow(
          'The connection pool of upstream "crm" is closed',
        );
        expect(MockedClient).toHaveBeenCalledTimes(3);
      });

      it('survives a caller client whose close() fails', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        clientAt(1).close.mockRejectedValueOnce(new Error('close failed'));
        lease.release();

        await expect(service.onModuleDestroy()).resolves.toBeUndefined();
      });

      it('ends the upstream session of a caller connection before closing it', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const order: string[] = [];
        clientAt(1).transport = {
          sessionId: 'upstream-session',
          terminateSession: vi.fn(async () => {
            order.push('terminate');
          }),
        };
        clientAt(1).close.mockImplementation(async () => {
          order.push('close');
        });
        lease.release();

        await service.disconnect('crm');

        expect(order).toEqual(['terminate', 'close']);
      });

      it('closes a caller connection even when ending its session fails', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        clientAt(1).transport = {
          sessionId: 'upstream-session',
          terminateSession: vi.fn().mockRejectedValue(new Error('HTTP 401')),
        };
        lease.release();

        await service.disconnect('crm');

        expect(clientAt(1).close).toHaveBeenCalled();
      });

      it('does not wait for an upstream that never answers the session end', async () => {
        vi.useFakeTimers();
        try {
          await service.connect(upstream());
          const lease = await acquire(alice);
          clientAt(1).transport = {
            sessionId: 'upstream-session',
            terminateSession: vi.fn(() => new Promise<void>(() => undefined)),
          };
          lease.release();

          const disconnected = service.disconnect('crm');
          await vi.advanceTimersByTimeAsync(2000);
          await disconnected;

          expect(clientAt(1).close).toHaveBeenCalled();
        } finally {
          vi.useRealTimers();
        }
      });

      it('does not end a session that was never established', async () => {
        await service.connect(upstream());
        const lease = await acquire(alice);
        const terminateSession = vi.fn();
        clientAt(1).transport = { terminateSession };
        lease.release();

        await service.disconnect('crm');

        expect(terminateSession).not.toHaveBeenCalled();
        expect(clientAt(1).close).toHaveBeenCalled();
      });

      it('opens fresh caller connections after the upstream reconnected', async () => {
        await service.connect(upstream({ reconnect: { enabled: true, delayMs: 0 } }));
        const before = await acquire(alice);
        before.release();

        await expect(service.reconnect('crm')).resolves.toBe(true);
        const after = await acquire(alice);

        expect(clientAt(1).close).toHaveBeenCalled();
        expect(after.client).not.toBe(before.client);
      });

      it('closes an idle caller connection after the idle timeout', async () => {
        vi.useFakeTimers();
        try {
          await service.connect(upstream({ callerPool: { idleTimeoutMs: 1000 } }));
          const lease = await acquire(alice);
          lease.release();

          await vi.advanceTimersByTimeAsync(1000);

          expect(clientAt(1).close).toHaveBeenCalled();
          expect(service.getCallerConnectionCount('crm')).toBe(0);
        } finally {
          vi.useRealTimers();
        }
      });
    });
  });
});
