import { EventEmitter } from 'node:events';
import { McpTransportType } from '@nest-mcp/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SseService } from './sse.service';

// ---------------------------------------------------------------------------
// Mock register functions (stand-ins for register-handlers exports)
// ---------------------------------------------------------------------------
const mockRegisterTool = vi.fn();
const mockRegisterResource = vi.fn();
const mockRegisterPrompt = vi.fn();
const mockRegisterResourceTemplate = vi.fn();

function makeHandle() {
  return { remove: vi.fn() };
}

type SessionHandle = ReturnType<typeof makeHandle>;

/** Stub that wires up the 8 dynamic-registration event handlers from sse.service.ts */
function makeRegistryHandlerStub() {
  const registryEvents = new EventEmitter();
  const servers = new Map<string, unknown>();
  const contexts = new Map<string, unknown>();
  const sdkHandles = new Map<string, Map<string, SessionHandle>>();

  // Pre-populate one session
  const sessionId = 'sess-1';
  servers.set(sessionId, { id: 'mock-server' });
  contexts.set(sessionId, { sessionId });
  sdkHandles.set(sessionId, new Map());

  // Mirror subscribeToRegistryEvents() from sse.service.ts
  registryEvents.on('tool.registered', (tool: { name: string }) => {
    for (const [sid, srv] of servers) {
      const ctx = contexts.get(sid);
      if (!ctx) continue;
      const handle = mockRegisterTool(srv, tool, undefined, ctx) as SessionHandle;
      sdkHandles.get(sid)?.set(`tool:${tool.name}`, handle);
    }
  });

  registryEvents.on('tool.unregistered', (name: string) => {
    for (const [sid] of servers) {
      const handle = sdkHandles.get(sid)?.get(`tool:${name}`);
      if (handle) {
        handle.remove();
        sdkHandles.get(sid)?.delete(`tool:${name}`);
      }
    }
  });

  registryEvents.on('resource.registered', (resource: { uri: string }) => {
    for (const [sid, srv] of servers) {
      const ctx = contexts.get(sid);
      if (!ctx) continue;
      const handle = mockRegisterResource(srv, resource, undefined, ctx) as SessionHandle;
      sdkHandles.get(sid)?.set(`resource:${resource.uri}`, handle);
    }
  });

  registryEvents.on('resource.unregistered', (uri: string) => {
    for (const [sid] of servers) {
      const handle = sdkHandles.get(sid)?.get(`resource:${uri}`);
      if (handle) {
        handle.remove();
        sdkHandles.get(sid)?.delete(`resource:${uri}`);
      }
    }
  });

  registryEvents.on('prompt.registered', (prompt: { name: string }) => {
    for (const [sid, srv] of servers) {
      const ctx = contexts.get(sid);
      if (!ctx) continue;
      const handle = mockRegisterPrompt(srv, prompt, undefined, ctx) as SessionHandle;
      sdkHandles.get(sid)?.set(`prompt:${prompt.name}`, handle);
    }
  });

  registryEvents.on('prompt.unregistered', (name: string) => {
    for (const [sid] of servers) {
      const handle = sdkHandles.get(sid)?.get(`prompt:${name}`);
      if (handle) {
        handle.remove();
        sdkHandles.get(sid)?.delete(`prompt:${name}`);
      }
    }
  });

  registryEvents.on('resourceTemplate.registered', (template: { uriTemplate: string }) => {
    for (const [sid, srv] of servers) {
      const ctx = contexts.get(sid);
      if (!ctx) continue;
      const handle = mockRegisterResourceTemplate(srv, template, undefined, ctx) as SessionHandle;
      sdkHandles.get(sid)?.set(`resourceTemplate:${template.uriTemplate}`, handle);
    }
  });

  registryEvents.on('resourceTemplate.unregistered', (uriTemplate: string) => {
    for (const [sid] of servers) {
      const handle = sdkHandles.get(sid)?.get(`resourceTemplate:${uriTemplate}`);
      if (handle) {
        handle.remove();
        sdkHandles.get(sid)?.delete(`resourceTemplate:${uriTemplate}`);
      }
    }
  });

  return { registryEvents, servers, contexts, sdkHandles, sessionId };
}

// Minimal mock for McpServer – only the `server.notification` method is exercised here.
function makeMockMcpServer(
  notification: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined),
) {
  return {
    server: { notification },
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

// Build a minimal SseService with only the registry events wired up.
// We don't need the full NestJS DI stack – just the registry EventEmitter
// and a fake `servers` map that holds our mock McpServer instances.
function makeSseServiceStub() {
  const registryEvents = new EventEmitter();
  const logger = { warn: vi.fn(), log: vi.fn(), error: vi.fn() };

  // Simulate the private state of SseService
  const servers = new Map<string, ReturnType<typeof makeMockMcpServer>>();
  const registryListeners: Array<{ event: string; listener: (...args: unknown[]) => void }> = [];

  // Wire up notification.outbound exactly as in sse.service.ts
  const onOutboundNotification = ({
    method,
    params,
  }: { method: string; params: Record<string, unknown> }) => {
    for (const server of servers.values()) {
      (server.server as unknown as { notification: (n: unknown) => Promise<void> })
        .notification({ method, params })
        .catch((err: unknown) => logger.warn(`Failed to forward notification to session: ${err}`));
    }
  };

  registryEvents.on('notification.outbound', onOutboundNotification);
  registryListeners.push({
    event: 'notification.outbound',
    listener: onOutboundNotification as (...args: unknown[]) => void,
  });

  return { registryEvents, servers, registryListeners, logger };
}

describe('SseService notification.outbound forwarding', () => {
  let stub: ReturnType<typeof makeSseServiceStub>;

  beforeEach(() => {
    stub = makeSseServiceStub();
  });

  it('forwards notification to all active sessions', () => {
    const notifA = vi.fn().mockResolvedValue(undefined);
    const notifB = vi.fn().mockResolvedValue(undefined);
    stub.servers.set('session-a', makeMockMcpServer(notifA));
    stub.servers.set('session-b', makeMockMcpServer(notifB));

    stub.registryEvents.emit('notification.outbound', {
      method: 'notifications/tasks/status',
      params: { taskId: 'upstream::t1', status: 'completed' },
    });

    expect(notifA).toHaveBeenCalledWith({
      method: 'notifications/tasks/status',
      params: { taskId: 'upstream::t1', status: 'completed' },
    });
    expect(notifB).toHaveBeenCalledWith({
      method: 'notifications/tasks/status',
      params: { taskId: 'upstream::t1', status: 'completed' },
    });
  });

  it('does nothing when there are no active sessions', () => {
    // No servers registered
    expect(() =>
      stub.registryEvents.emit('notification.outbound', {
        method: 'notifications/tasks/status',
        params: { taskId: 't1', status: 'running' },
      }),
    ).not.toThrow();
  });

  it('catches and logs errors from server.notification without propagating', async () => {
    const failingNotif = vi.fn().mockRejectedValue(new Error('transport closed'));
    stub.servers.set('session-fail', makeMockMcpServer(failingNotif));

    stub.registryEvents.emit('notification.outbound', {
      method: 'notifications/tasks/status',
      params: { taskId: 't1', status: 'failed' },
    });

    // Allow the rejected promise microtask to run
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(stub.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Failed to forward notification to session'),
    );
  });

  it('forwards to remaining sessions when one session fails', async () => {
    const failingNotif = vi.fn().mockRejectedValue(new Error('closed'));
    const successNotif = vi.fn().mockResolvedValue(undefined);
    stub.servers.set('session-fail', makeMockMcpServer(failingNotif));
    stub.servers.set('session-ok', makeMockMcpServer(successNotif));

    stub.registryEvents.emit('notification.outbound', {
      method: 'notifications/tasks/status',
      params: { taskId: 't2', status: 'completed' },
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(successNotif).toHaveBeenCalledOnce();
    expect(stub.logger.warn).toHaveBeenCalled();
  });

  it('removes the listener from registryListeners on cleanup', () => {
    for (const { event, listener } of stub.registryListeners) {
      stub.registryEvents.removeListener(event, listener);
    }

    const notif = vi.fn().mockResolvedValue(undefined);
    stub.servers.set('session', makeMockMcpServer(notif));

    stub.registryEvents.emit('notification.outbound', {
      method: 'notifications/tasks/status',
      params: { taskId: 't1', status: 'completed' },
    });

    expect(notif).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Dynamic registration event handler tests
// ---------------------------------------------------------------------------
describe('SseService dynamic registration event handlers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRegisterTool.mockImplementation(makeHandle);
    mockRegisterResource.mockImplementation(makeHandle);
    mockRegisterPrompt.mockImplementation(makeHandle);
    mockRegisterResourceTemplate.mockImplementation(makeHandle);
  });

  // ---- tool ----------------------------------------------------------------

  it('calls registerTool and stores handle on tool.registered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    registryEvents.emit('tool.registered', { name: 'my-tool' });

    expect(mockRegisterTool).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('tool:my-tool')).toBe(true);
  });

  it('calls handle.remove and deletes handle on tool.unregistered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    const handle = makeHandle();
    sdkHandles.get(sessionId)?.set('tool:my-tool', handle);

    registryEvents.emit('tool.unregistered', 'my-tool');

    expect(handle.remove).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('tool:my-tool')).toBe(false);
  });

  it('does nothing on tool.unregistered when handle was not stored', () => {
    const { registryEvents } = makeRegistryHandlerStub();
    // Should not throw even if no handle is present
    expect(() => registryEvents.emit('tool.unregistered', 'ghost-tool')).not.toThrow();
  });

  // ---- resource ------------------------------------------------------------

  it('calls registerResource and stores handle on resource.registered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    registryEvents.emit('resource.registered', { uri: 'file:///data.json' });

    expect(mockRegisterResource).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('resource:file:///data.json')).toBe(true);
  });

  it('calls handle.remove and deletes handle on resource.unregistered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    const handle = makeHandle();
    sdkHandles.get(sessionId)?.set('resource:file:///data.json', handle);

    registryEvents.emit('resource.unregistered', 'file:///data.json');

    expect(handle.remove).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('resource:file:///data.json')).toBe(false);
  });

  // ---- prompt --------------------------------------------------------------

  it('calls registerPrompt and stores handle on prompt.registered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    registryEvents.emit('prompt.registered', { name: 'my-prompt' });

    expect(mockRegisterPrompt).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('prompt:my-prompt')).toBe(true);
  });

  it('calls handle.remove and deletes handle on prompt.unregistered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    const handle = makeHandle();
    sdkHandles.get(sessionId)?.set('prompt:my-prompt', handle);

    registryEvents.emit('prompt.unregistered', 'my-prompt');

    expect(handle.remove).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('prompt:my-prompt')).toBe(false);
  });

  // ---- resourceTemplate ----------------------------------------------------

  it('calls registerResourceTemplate and stores handle on resourceTemplate.registered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    registryEvents.emit('resourceTemplate.registered', { uriTemplate: 'file:///{path}' });

    expect(mockRegisterResourceTemplate).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('resourceTemplate:file:///{path}')).toBe(true);
  });

  it('calls handle.remove and deletes handle on resourceTemplate.unregistered', () => {
    const { registryEvents, sdkHandles, sessionId } = makeRegistryHandlerStub();
    const handle = makeHandle();
    sdkHandles.get(sessionId)?.set('resourceTemplate:file:///{path}', handle);

    registryEvents.emit('resourceTemplate.unregistered', 'file:///{path}');

    expect(handle.remove).toHaveBeenCalledOnce();
    expect(sdkHandles.get(sessionId)?.has('resourceTemplate:file:///{path}')).toBe(false);
  });

  // ---- multi-session -------------------------------------------------------

  it('registers on all active sessions when tool.registered fires', () => {
    const { registryEvents, servers, contexts, sdkHandles } = makeRegistryHandlerStub();
    // Add a second session
    servers.set('sess-2', { id: 'server-2' });
    contexts.set('sess-2', { sessionId: 'sess-2' });
    sdkHandles.set('sess-2', new Map());

    registryEvents.emit('tool.registered', { name: 'shared-tool' });

    expect(mockRegisterTool).toHaveBeenCalledTimes(2);
    expect(sdkHandles.get('sess-1')?.has('tool:shared-tool')).toBe(true);
    expect(sdkHandles.get('sess-2')?.has('tool:shared-tool')).toBe(true);
  });

  it('skips sessions that have no context on tool.registered', () => {
    const { registryEvents, servers } = makeRegistryHandlerStub();
    // Add a session to servers but NOT to contexts
    servers.set('sess-orphan', { id: 'orphan-server' });

    registryEvents.emit('tool.registered', { name: 'tool-x' });

    // Only sess-1 (which has a context) should have registerTool called
    expect(mockRegisterTool).toHaveBeenCalledOnce();
  });
});

describe('SseService parsed-body passthrough', () => {
  it('hands an upstream-parsed body to the SDK on POST messages', async () => {
    const service = new SseService(
      { name: 'test-server', version: '1.0.0', transport: McpTransportType.SSE } as never,
      { events: new EventEmitter() } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const handlePostMessage = vi.fn(async () => {});
    (service as unknown as { transports: Map<string, unknown> }).transports.set('sess-1', {
      handlePostMessage,
    });

    const body = { jsonrpc: '2.0', method: 'tools/list', id: 1 };
    const req = { url: '/messages?sessionId=sess-1', headers: { host: 'api.example.com' }, body };
    const res = {};
    await service.handleMessage(req, res);

    expect(handlePostMessage).toHaveBeenCalledWith(req, res, body);
  });
});

describe('SseService session binding and host/origin validation', () => {
  type Internals = {
    transports: Map<string, unknown>;
    sessionAuth: Map<string, { sub?: string; clientId: string }>;
  };

  function makeService(sse: Record<string, unknown> = {}) {
    const service = new SseService(
      {
        name: 'test-server',
        version: '1.0.0',
        transport: McpTransportType.SSE,
        transportOptions: { sse },
      } as never,
      { events: new EventEmitter() } as never,
      {} as never,
      {} as never,
      {} as never,
    );
    const handlePostMessage = vi.fn(async () => {});
    const internals = service as unknown as Internals;
    internals.transports.set('sess-1', { handlePostMessage });
    return { service, internals, handlePostMessage };
  }

  function makeRes() {
    const res = {
      statusCode: undefined as number | undefined,
      body: undefined as unknown,
      status(code: number) {
        res.statusCode = code;
        return res;
      },
      json(body: unknown) {
        res.body = body;
      },
    };
    return res;
  }

  function makeReq(auth?: { clientId: string; extra?: { sub?: string } }, headers = {}) {
    return {
      url: '/messages?sessionId=sess-1',
      headers: { host: 'api.example.com', ...headers },
      body: { jsonrpc: '2.0', method: 'tools/list', id: 1 },
      auth,
    };
  }

  const alice = { clientId: 'client-1', extra: { sub: 'alice' } };

  it('rejects a message from another principal with 403', async () => {
    const { service, internals, handlePostMessage } = makeService();
    internals.sessionAuth.set('sess-1', { sub: 'alice', clientId: 'client-1' });

    const res = makeRes();
    await service.handleMessage(makeReq({ clientId: 'client-1', extra: { sub: 'bob' } }), res);

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Session does not belong to this principal' },
      id: null,
    });
    expect(handlePostMessage).not.toHaveBeenCalled();
  });

  it('rejects a different client of the same user and an anonymous caller', async () => {
    const { service, internals, handlePostMessage } = makeService();
    internals.sessionAuth.set('sess-1', { sub: 'alice', clientId: 'client-1' });

    const otherClient = makeRes();
    await service.handleMessage(
      makeReq({ clientId: 'client-2', extra: { sub: 'alice' } }),
      otherClient,
    );
    expect(otherClient.statusCode).toBe(403);

    const anonymous = makeRes();
    await service.handleMessage(makeReq(), anonymous);
    expect(anonymous.statusCode).toBe(403);
    expect(handlePostMessage).not.toHaveBeenCalled();
  });

  it('accepts a message from the principal that opened the session', async () => {
    const { service, internals, handlePostMessage } = makeService();
    internals.sessionAuth.set('sess-1', { sub: 'alice', clientId: 'client-1' });

    const res = makeRes();
    await service.handleMessage(makeReq(alice), res);

    expect(res.statusCode).toBeUndefined();
    expect(handlePostMessage).toHaveBeenCalledTimes(1);
  });

  it('accepts any caller when the session has no recorded principal', async () => {
    const { service, handlePostMessage } = makeService();

    await service.handleMessage(makeReq(), makeRes());

    expect(handlePostMessage).toHaveBeenCalledTimes(1);
  });

  it('rejects a message whose Origin is not allowed with 403', async () => {
    const { service, handlePostMessage } = makeService({
      enableDnsRebindingProtection: true,
      allowedOrigins: ['https://app.example.com'],
    });

    const res = makeRes();
    await service.handleMessage(makeReq(undefined, { origin: 'https://evil.test' }), res);

    expect(res.statusCode).toBe(403);
    expect(res.body).toMatchObject({
      jsonrpc: '2.0',
      error: { message: 'Invalid Origin header: https://evil.test' },
    });
    expect(handlePostMessage).not.toHaveBeenCalled();
  });

  it('rejects an SSE connection whose Host is not allowed before opening a session', async () => {
    const { service, internals } = makeService({
      enableDnsRebindingProtection: true,
      allowedHosts: ['api.example.com'],
    });

    const res = makeRes();
    await service.createConnection({ url: '/sse', headers: { host: 'evil.test' } }, res);

    expect(res.statusCode).toBe(403);
    expect(internals.transports.size).toBe(1);
  });

  it('does not validate Host or Origin unless protection is enabled', async () => {
    const { service, handlePostMessage } = makeService({
      allowedOrigins: ['https://app.example.com'],
    });

    await service.handleMessage(makeReq(undefined, { origin: 'https://evil.test' }), makeRes());

    expect(handlePostMessage).toHaveBeenCalledTimes(1);
  });
});

describe('resolveMessagesPath', () => {
  const resolve = async () => (await import('./sse.service')).resolveMessagesPath;

  it('returns the messages endpoint unchanged when the request has no prefix', async () => {
    const fn = await resolve();
    expect(fn({ originalUrl: '/sse' }, '/sse', '/messages')).toBe('/messages');
  });

  it('carries the global prefix from the request path into the messages path', async () => {
    const fn = await resolve();
    expect(fn({ originalUrl: '/api/sse' }, '/sse', '/messages')).toBe('/api/messages');
  });

  it('handles nested prefixes and query strings', async () => {
    const fn = await resolve();
    expect(fn({ originalUrl: '/api/v2/sse?foo=1' }, '/sse', '/messages')).toBe('/api/v2/messages');
  });

  it('reads the URL from fastify-style raw requests', async () => {
    const fn = await resolve();
    expect(fn({ raw: { url: '/api/sse' } }, '/sse', '/messages')).toBe('/api/messages');
  });

  it('normalizes endpoints without leading slashes', async () => {
    const fn = await resolve();
    expect(fn({ originalUrl: '/api/sse' }, 'sse', 'messages')).toBe('/api/messages');
  });

  it('falls back to the configured endpoint when the request is unreadable', async () => {
    const fn = await resolve();
    expect(fn(undefined, '/sse', '/messages')).toBe('/messages');
    expect(fn({}, '/sse', 'messages')).toBe('/messages');
  });

  it('falls back when the request path does not end with the SSE endpoint', async () => {
    const fn = await resolve();
    expect(fn({ originalUrl: '/healthz' }, '/sse', '/messages')).toBe('/messages');
  });
});
