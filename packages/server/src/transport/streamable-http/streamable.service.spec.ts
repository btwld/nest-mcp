import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type {
  McpAuthInfo,
  McpModuleOptions,
  StreamableHttpTransportOptions,
} from '@nest-mcp/common';
import { McpTransportType } from '@nest-mcp/common';
import { Logger } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MCP_RESOURCE_SERVER_OPTIONS } from '../../auth/auth.constants';
import { StreamableHttpService } from './streamable.service';

// ---------------------------------------------------------------------------
// Module mocks so the real StreamableHttpService can run without the SDK
// ---------------------------------------------------------------------------
interface FakeTransportInstance {
  options: Record<string, unknown>;
  sessionId: string | undefined;
  onclose?: () => void;
  handleRequest: (...args: unknown[]) => Promise<void>;
  close: () => Promise<void>;
}

const hoisted = vi.hoisted(() => ({
  transports: [] as Array<{
    options: Record<string, unknown>;
    sessionId: string | undefined;
    onclose?: () => void;
    handleRequest: (...args: unknown[]) => Promise<void>;
    close: () => Promise<void>;
  }>,
}));

vi.mock('@modelcontextprotocol/sdk/server/streamableHttp.js', () => {
  class FakeStreamableTransport {
    options: Record<string, unknown>;
    sessionId: string | undefined;
    onclose?: () => void;
    handleRequest = vi.fn(async () => {
      const generate = this.options.sessionIdGenerator as (() => string) | undefined;
      if (generate && !this.sessionId) this.sessionId = generate();
    });
    close = vi.fn(async () => {});

    constructor(options: Record<string, unknown>) {
      this.options = options;
      hoisted.transports.push(this as never);
    }
  }
  return { StreamableHTTPServerTransport: FakeStreamableTransport };
});

vi.mock('../../server/server.factory', () => ({
  createMcpServer: vi.fn(() => ({
    connect: vi.fn(),
    close: vi.fn(async () => {}),
    server: { notification: vi.fn().mockResolvedValue(undefined) },
  })),
}));

vi.mock('../register-handlers', () => ({
  registerHandlers: vi.fn(),
  registerToolOnServer: vi.fn(() => ({ remove: vi.fn() })),
  registerResourceOnServer: vi.fn(() => ({ remove: vi.fn() })),
  registerResourceTemplateOnServer: vi.fn(() => ({ remove: vi.fn() })),
  registerPromptOnServer: vi.fn(() => ({ remove: vi.fn() })),
}));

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

/** Stub that wires up the 8 dynamic-registration event handlers from streamable.service.ts */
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

// Build a minimal StreamableHttpService stub with only the registry events wired up.
function makeStreamableServiceStub() {
  const registryEvents = new EventEmitter();
  const logger = { warn: vi.fn(), log: vi.fn(), error: vi.fn() };

  const servers = new Map<string, ReturnType<typeof makeMockMcpServer>>();
  const registryListeners: Array<{ event: string; listener: (...args: unknown[]) => void }> = [];

  // Wire up notification.outbound exactly as in streamable.service.ts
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

describe('StreamableHttpService notification.outbound forwarding', () => {
  let stub: ReturnType<typeof makeStreamableServiceStub>;

  beforeEach(() => {
    stub = makeStreamableServiceStub();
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
describe('StreamableHttpService dynamic registration event handlers', () => {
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
    servers.set('sess-orphan', { id: 'orphan-server' });

    registryEvents.emit('tool.registered', { name: 'tool-x' });

    expect(mockRegisterTool).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------
// buildTransportOptions tests (exercised via the private method's logic)
// ---------------------------------------------------------------------------

/**
 * Mirrors the `buildTransportOptions` logic from streamable.service.ts so we
 * can unit-test the option-merging behavior without instantiating the full
 * service (which requires NestJS DI + real SDK transport).
 */
function buildTransportOptions(
  mcpOptions: McpModuleOptions,
  stateless: boolean,
): Record<string, unknown> {
  const opts = mcpOptions.transportOptions?.streamableHttp;
  return {
    sessionIdGenerator: stateless ? undefined : (opts?.sessionIdGenerator ?? expect.any(Function)),
    enableJsonResponse: opts?.enableJsonResponse,
    eventStore: opts?.eventStore,
    onsessioninitialized: opts?.onsessioninitialized,
    onsessionclosed: opts?.onsessionclosed,
    retryInterval: opts?.retryInterval,
    allowedHosts: opts?.allowedHosts,
    allowedOrigins: opts?.allowedOrigins,
    enableDnsRebindingProtection: opts?.enableDnsRebindingProtection,
  };
}

function makeOptions(streamableHttp?: StreamableHttpTransportOptions): McpModuleOptions {
  return {
    name: 'test-server',
    version: '1.0.0',
    transport: McpTransportType.STREAMABLE_HTTP,
    transportOptions: streamableHttp ? { streamableHttp } : undefined,
  };
}

describe('buildTransportOptions logic', () => {
  it('returns default sessionIdGenerator for stateful mode without custom generator', () => {
    const result = buildTransportOptions(makeOptions(), false);
    expect(result.sessionIdGenerator).toEqual(expect.any(Function));
    expect(result.enableJsonResponse).toBeUndefined();
    expect(result.eventStore).toBeUndefined();
    expect(result.retryInterval).toBeUndefined();
  });

  it('sets sessionIdGenerator to undefined for stateless mode', () => {
    const result = buildTransportOptions(
      makeOptions({ stateless: true, sessionIdGenerator: () => 'custom-id' }),
      true,
    );
    expect(result.sessionIdGenerator).toBeUndefined();
  });

  it('uses custom sessionIdGenerator in stateful mode', () => {
    const customGenerator = () => 'my-custom-session-id';
    const result = buildTransportOptions(
      makeOptions({ sessionIdGenerator: customGenerator }),
      false,
    );
    expect(result.sessionIdGenerator).toBe(customGenerator);
  });

  it('passes enableJsonResponse through', () => {
    const result = buildTransportOptions(makeOptions({ enableJsonResponse: true }), false);
    expect(result.enableJsonResponse).toBe(true);
  });

  it('passes eventStore through', () => {
    const store = {
      storeEvent: vi.fn(),
      replayEventsAfter: vi.fn(),
    };
    const result = buildTransportOptions(makeOptions({ eventStore: store }), false);
    expect(result.eventStore).toBe(store);
  });

  it('passes retryInterval through', () => {
    const result = buildTransportOptions(makeOptions({ retryInterval: 5000 }), false);
    expect(result.retryInterval).toBe(5000);
  });

  it('passes DNS-rebinding protection options through', () => {
    const result = buildTransportOptions(
      makeOptions({
        allowedHosts: ['localhost'],
        allowedOrigins: ['https://app.example.com'],
        enableDnsRebindingProtection: true,
      }),
      false,
    );
    expect(result.allowedHosts).toEqual(['localhost']);
    expect(result.allowedOrigins).toEqual(['https://app.example.com']);
    expect(result.enableDnsRebindingProtection).toBe(true);
  });

  it('passes onsessioninitialized callback through', () => {
    const cb = vi.fn();
    const result = buildTransportOptions(makeOptions({ onsessioninitialized: cb }), false);
    expect(result.onsessioninitialized).toBe(cb);
  });

  it('passes onsessionclosed callback through', () => {
    const cb = vi.fn();
    const result = buildTransportOptions(makeOptions({ onsessionclosed: cb }), false);
    expect(result.onsessionclosed).toBe(cb);
  });

  it('ignores all SDK options when transportOptions is undefined', () => {
    const result = buildTransportOptions(
      { name: 'test', version: '1.0.0', transport: McpTransportType.STREAMABLE_HTTP },
      false,
    );
    expect(result.enableJsonResponse).toBeUndefined();
    expect(result.eventStore).toBeUndefined();
    expect(result.onsessioninitialized).toBeUndefined();
    expect(result.onsessionclosed).toBeUndefined();
    expect(result.retryInterval).toBeUndefined();
  });

  it('passes all options together', () => {
    const generator = () => 'sess-42';
    const store = { storeEvent: vi.fn(), replayEventsAfter: vi.fn() };
    const onInit = vi.fn();
    const onClose = vi.fn();

    const result = buildTransportOptions(
      makeOptions({
        sessionIdGenerator: generator,
        enableJsonResponse: true,
        eventStore: store,
        onsessioninitialized: onInit,
        onsessionclosed: onClose,
        retryInterval: 3000,
      }),
      false,
    );

    expect(result.sessionIdGenerator).toBe(generator);
    expect(result.enableJsonResponse).toBe(true);
    expect(result.eventStore).toBe(store);
    expect(result.onsessioninitialized).toBe(onInit);
    expect(result.onsessionclosed).toBe(onClose);
    expect(result.retryInterval).toBe(3000);
  });
});

// ---------------------------------------------------------------------------
// OAuth wiring (verifier boot warning) + session-identity binding
//
// The bearer-token gate itself lives in McpBearerGuard (see
// auth/guards/mcp-bearer.guard.spec.ts) — by the time a request reaches this
// service, the guard has already populated `req.auth`.
// ---------------------------------------------------------------------------

function makeServiceOptions(streamableHttp?: StreamableHttpTransportOptions): McpModuleOptions {
  return {
    name: 'test-server',
    version: '1.0.0',
    transport: McpTransportType.STREAMABLE_HTTP,
    transportOptions: {
      streamableHttp: { sessionIdGenerator: () => 'sess-1', ...streamableHttp },
    },
  };
}

interface ServiceExtras {
  /** Registered tools visible to the service (scope challenge). */
  tools?: Array<{ name: string; requiredScopes?: string[]; isPublic?: boolean }>;
  /** Resource-server options resolvable through the module ref. */
  resourceServer?: { resource: string; requiredScopes?: string[] };
}

function makeService(
  options: McpModuleOptions,
  verifier?: { verify: ReturnType<typeof vi.fn> },
  extras: ServiceExtras = {},
) {
  const tools = extras.tools ?? [];
  const registry = {
    events: new EventEmitter(),
    getAllTools: () => tools,
    getTool: (name: string) => tools.find((tool) => tool.name === name),
  };
  const moduleRef = {
    get: vi.fn((token: unknown) => {
      if (token === MCP_RESOURCE_SERVER_OPTIONS) {
        if (!extras.resourceServer)
          throw new Error('MCP_RESOURCE_SERVER_OPTIONS is not registered');
        return extras.resourceServer;
      }
      if (!verifier) throw new Error('MCP_BEARER_TOKEN_VERIFIER is not registered');
      return verifier;
    }),
  };
  const contextFactory = {
    createContext: vi.fn((args: Record<string, unknown>) => ({ ...args, metadata: {} })),
  };

  const service = new StreamableHttpService(
    options,
    registry as never,
    {} as never,
    {} as never,
    contextFactory as never,
    moduleRef as never,
    undefined,
    undefined,
  );
  return { service, moduleRef };
}

interface RecordedResponse {
  headersSent: boolean;
  statusCode?: number;
  body?: unknown;
  on: ReturnType<typeof vi.fn>;
}

function makeExpressRes() {
  const res: RecordedResponse & {
    setHeader: ReturnType<typeof vi.fn>;
    status: (code: number) => { json: (body: unknown) => void; end: () => void };
  } = {
    headersSent: false,
    on: vi.fn(),
    setHeader: vi.fn(),
    status: (code: number) => {
      res.statusCode = code;
      return {
        json: (body: unknown) => {
          res.body = body;
          res.headersSent = true;
        },
        end: () => {
          res.headersSent = true;
        },
      };
    },
  };
  return res;
}

function makeAuthInfo(sub: string, clientId = 'client-1'): McpAuthInfo {
  return { token: `token-${sub}`, clientId, scopes: ['read'], extra: { sub } };
}

/** Request as it arrives downstream of McpBearerGuard: `auth` already verified. */
function makeReq(
  headers: Record<string, string> = {},
  auth?: McpAuthInfo,
): { headers: Record<string, string>; auth?: McpAuthInfo } {
  return { headers: { host: 'api.example.com', ...headers }, auth };
}

function lastTransport(): FakeTransportInstance {
  const transport = hoisted.transports.at(-1);
  if (!transport) throw new Error('no transport was created');
  return transport;
}

describe('StreamableHttpService oauth verifier boot warning', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  it('warns at bootstrap when oauth is enabled but no verifier is resolvable', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      const { service } = makeService(makeServiceOptions({ oauth: { enabled: true } }));
      service.onModuleInit();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('MCP_BEARER_TOKEN_VERIFIER'));

      warnSpy.mockClear();
      const verifier = { verify: vi.fn() };
      const { service: configured } = makeService(
        makeServiceOptions({ oauth: { enabled: true } }),
        verifier,
      );
      configured.onModuleInit();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('does not warn when oauth is not enabled', () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      const { service } = makeService(makeServiceOptions());
      service.onModuleInit();
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('forwards requests untouched — authentication is the guard layer’s job', async () => {
    const { service } = makeService(makeServiceOptions({ oauth: { enabled: true } }));
    const req = makeReq();
    const res = makeExpressRes();

    await service.handlePostRequest(req, res);

    expect(res.statusCode).toBeUndefined();
    expect(lastTransport().handleRequest).toHaveBeenCalledTimes(1);
  });
});

describe('StreamableHttpService session-identity binding', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  /** Initializes session `sess-1` bound to the given principal. */
  async function initializeSession(sub = 'user-a') {
    const { service } = makeService(makeServiceOptions({ oauth: { enabled: true } }), {
      verify: vi.fn(),
    });
    await service.handlePostRequest(makeReq({}, makeAuthInfo(sub)), makeExpressRes());
    return { service, transport: lastTransport() };
  }

  it('responds 403 on POST to a session owned by another principal', async () => {
    const { service, transport } = await initializeSession();

    const res = makeExpressRes();
    await service.handlePostRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-b')),
      res,
    );

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Session does not belong to this principal' },
      id: null,
    });
    expect(transport.handleRequest).toHaveBeenCalledTimes(1);
  });

  it('responds 403 on GET from another principal and allows the owner', async () => {
    const { service, transport } = await initializeSession();

    const forbidden = makeExpressRes();
    await service.handleGetRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-b')),
      forbidden,
    );
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Session does not belong to this principal' },
      id: null,
    });

    const allowed = makeExpressRes();
    await service.handleGetRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-a')),
      allowed,
    );
    expect(allowed.statusCode).toBeUndefined();
    expect(transport.handleRequest).toHaveBeenCalledTimes(2);
  });

  it('responds 403 on DELETE from another principal without closing the session', async () => {
    const { service, transport } = await initializeSession();

    const forbidden = makeExpressRes();
    await service.handleDeleteRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-b')),
      forbidden,
    );
    expect(forbidden.statusCode).toBe(403);
    expect(transport.close).not.toHaveBeenCalled();

    // The owner's DELETE is handed to the SDK transport, which terminates the
    // session (and invokes `onsessionclosed`) itself.
    const allowed = makeExpressRes();
    await service.handleDeleteRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-a')),
      allowed,
    );
    expect(allowed.statusCode).toBeUndefined();
    expect(transport.handleRequest).toHaveBeenCalledTimes(2);
  });

  it('rejects requests from a different client of the same user', async () => {
    const { service } = await initializeSession();

    const res = makeExpressRes();
    await service.handlePostRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-a', 'client-2')),
      res,
    );

    expect(res.statusCode).toBe(403);
  });

  it('responds 403 to an anonymous request against a bound session', async () => {
    const { service, transport } = await initializeSession();

    const res = makeExpressRes();
    await service.handlePostRequest(makeReq({ 'mcp-session-id': 'sess-1' }), res);

    expect(res.statusCode).toBe(403);
    expect(transport.handleRequest).toHaveBeenCalledTimes(1);
  });

  it('responds 403 to an anonymous GET against a bound session', async () => {
    const { service, transport } = await initializeSession();

    const res = makeExpressRes();
    await service.handleGetRequest(makeReq({ 'mcp-session-id': 'sess-1' }), res);

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Session does not belong to this principal' },
      id: null,
    });
    expect(transport.handleRequest).toHaveBeenCalledTimes(1);
  });

  it('responds 403 to an anonymous DELETE against a bound session without closing it', async () => {
    const { service, transport } = await initializeSession();

    const res = makeExpressRes();
    await service.handleDeleteRequest(makeReq({ 'mcp-session-id': 'sess-1' }), res);

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Session does not belong to this principal' },
      id: null,
    });
    expect(transport.close).not.toHaveBeenCalled();
  });

  it('skips binding entirely when oauth is not enabled', async () => {
    const { service } = makeService(makeServiceOptions());
    await service.handlePostRequest(makeReq(), makeExpressRes());
    const transport = lastTransport();

    const res = makeExpressRes();
    await service.handleGetRequest(makeReq({ 'mcp-session-id': 'sess-1' }), res);

    expect(res.statusCode).toBeUndefined();
    expect(transport.handleRequest).toHaveBeenCalledTimes(2);
  });

  it('skips binding when bindSessionToUser is false', async () => {
    const { service } = makeService(
      makeServiceOptions({ oauth: { enabled: true, bindSessionToUser: false } }),
      { verify: vi.fn() },
    );

    await service.handlePostRequest(makeReq({}, makeAuthInfo('user-a')), makeExpressRes());
    const transport = lastTransport();

    const res = makeExpressRes();
    await service.handlePostRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, makeAuthInfo('user-b')),
      res,
    );

    expect(res.statusCode).toBeUndefined();
    expect(transport.handleRequest).toHaveBeenCalledTimes(2);
  });
});

describe('StreamableHttpService DNS-rebinding option forwarding', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  it('forwards allowedHosts, allowedOrigins, and enableDnsRebindingProtection to the SDK transport', async () => {
    const { service } = makeService(
      makeServiceOptions({
        allowedHosts: ['api.example.com'],
        allowedOrigins: ['https://app.example.com'],
        enableDnsRebindingProtection: true,
      }),
    );

    await service.handlePostRequest(makeReq(), makeExpressRes());

    const transport = lastTransport();
    expect(transport.options.allowedHosts).toEqual(['api.example.com']);
    expect(transport.options.allowedOrigins).toEqual(['https://app.example.com']);
    expect(transport.options.enableDnsRebindingProtection).toBe(true);
  });

  it('leaves DNS-rebinding options undefined when not configured', async () => {
    const { service } = makeService(makeServiceOptions());

    await service.handlePostRequest(makeReq(), makeExpressRes());

    const transport = lastTransport();
    expect(transport.options.allowedHosts).toBeUndefined();
    expect(transport.options.allowedOrigins).toBeUndefined();
    expect(transport.options.enableDnsRebindingProtection).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Parsed-body passthrough
//
// When an upstream middleware (a consumer's global `express.json()`, Fastify's
// built-in parser) has already parsed the body, the raw stream is consumed —
// the SDK must receive the parsed value as `parsedBody` or it hangs trying to
// re-read the stream.
// ---------------------------------------------------------------------------
describe('StreamableHttpService parsed-body passthrough', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  const jsonRpcBody = { jsonrpc: '2.0', method: 'tools/list', id: 1 };

  it('hands an upstream-parsed body to the SDK on a stateless POST', async () => {
    const { service } = makeService(makeServiceOptions({ stateless: true }));
    const req = { ...makeReq(), body: jsonRpcBody };

    await service.handlePostRequest(req, makeExpressRes());

    expect(lastTransport().handleRequest).toHaveBeenCalledWith(req, expect.anything(), jsonRpcBody);
  });

  it('hands an upstream-parsed body to the SDK when initializing a stateful session', async () => {
    const { service } = makeService(makeServiceOptions());
    const req = { ...makeReq(), body: jsonRpcBody };

    await service.handlePostRequest(req, makeExpressRes());

    expect(lastTransport().handleRequest).toHaveBeenCalledWith(req, expect.anything(), jsonRpcBody);
  });

  it('hands an upstream-parsed body to the SDK on an existing stateful session', async () => {
    const { service } = makeService(makeServiceOptions());
    await service.handlePostRequest(makeReq(), makeExpressRes()); // initializes sess-1
    const transport = lastTransport();

    const req = { ...makeReq({ 'mcp-session-id': 'sess-1' }), body: jsonRpcBody };
    await service.handlePostRequest(req, makeExpressRes());

    expect(transport.handleRequest).toHaveBeenCalledTimes(2);
    expect(transport.handleRequest).toHaveBeenLastCalledWith(req, expect.anything(), jsonRpcBody);
  });

  it('leaves parsedBody undefined when no upstream parser ran (SDK reads the raw stream)', async () => {
    const { service } = makeService(makeServiceOptions({ stateless: true }));
    const req = makeReq();

    await service.handlePostRequest(req, makeExpressRes());

    expect(lastTransport().handleRequest).toHaveBeenCalledWith(req, expect.anything(), undefined);
  });

  it('prefers the controller-threaded @Body over the framework request body', async () => {
    const { service } = makeService(makeServiceOptions({ stateless: true }));
    const req = { ...makeReq(), body: { stale: true } };

    await service.handlePostRequest(req, makeExpressRes(), jsonRpcBody);

    expect(lastTransport().handleRequest).toHaveBeenCalledWith(req, expect.anything(), jsonRpcBody);
  });
});

// ---------------------------------------------------------------------------
// Fastify raw unwrapping
//
// Fastify hands controllers request/reply WRAPPERS; the SDK needs the raw Node
// objects (`.raw`) — and it reads the guard-verified identity from `req.auth`,
// which the guard set on the wrapper, so it must be mirrored onto the raw one.
// ---------------------------------------------------------------------------
describe('StreamableHttpService Fastify raw unwrapping', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  it('hands the SDK the raw req/res and mirrors auth onto the raw request', async () => {
    const { service } = makeService(makeServiceOptions({ stateless: true }));
    const body = { jsonrpc: '2.0', method: 'tools/list', id: 1 };
    const auth = makeAuthInfo('user-1');
    const rawReq = { headers: { host: 'api.example.com' } } as { auth?: unknown };
    const rawRes = { on: vi.fn() };
    const req = { headers: { host: 'api.example.com' }, auth, raw: rawReq, body };
    const res = { raw: rawRes };

    await service.handlePostRequest(req, res);

    expect(lastTransport().handleRequest).toHaveBeenCalledWith(rawReq, rawRes, body);
    expect(rawReq.auth).toBe(auth);
    // Stateless cleanup listens on the RAW response (Fastify reply has no `on`).
    expect(rawRes.on).toHaveBeenCalledWith('close', expect.any(Function));
  });
});

describe('StreamableHttpService session status codes', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  it('answers 404 for a POST to an unknown session without creating a transport', async () => {
    const { service } = makeService(makeServiceOptions());

    const res = makeExpressRes();
    await service.handlePostRequest(makeReq({ 'mcp-session-id': 'gone' }), res);

    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Session not found' },
      id: null,
    });
    expect(hoisted.transports).toHaveLength(0);
  });

  it('answers 400 for GET and DELETE without a session id', async () => {
    const { service } = makeService(makeServiceOptions());

    const getRes = makeExpressRes();
    await service.handleGetRequest(makeReq(), getRes);
    expect(getRes.statusCode).toBe(400);

    const deleteRes = makeExpressRes();
    await service.handleDeleteRequest(makeReq(), deleteRes);
    expect(deleteRes.statusCode).toBe(400);
    expect(deleteRes.body).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 } });
  });

  it('answers 404 for GET and DELETE on an unknown session', async () => {
    const { service } = makeService(makeServiceOptions());

    const getRes = makeExpressRes();
    await service.handleGetRequest(makeReq({ 'mcp-session-id': 'gone' }), getRes);
    expect(getRes.statusCode).toBe(404);

    const deleteRes = makeExpressRes();
    await service.handleDeleteRequest(makeReq({ 'mcp-session-id': 'gone' }), deleteRes);
    expect(deleteRes.statusCode).toBe(404);
  });

  it('answers 405 with an Allow header for GET and DELETE in stateless mode', async () => {
    const { service } = makeService(makeServiceOptions({ stateless: true }));

    for (const handle of [service.handleGetRequest, service.handleDeleteRequest]) {
      const res = makeExpressRes();
      await handle.call(service, makeReq({ 'mcp-session-id': 'sess-1' }), res);
      expect(res.statusCode).toBe(405);
      expect(res.setHeader).toHaveBeenCalledWith('Allow', 'POST');
    }
  });
});

describe('StreamableHttpService session limits', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  function withSession(session: McpModuleOptions['session'], ids: string[]) {
    const queue = [...ids];
    const options = makeServiceOptions({ sessionIdGenerator: () => queue.shift() ?? 'extra' });
    return makeService({ ...options, session });
  }

  it('closes sessions idle for longer than session.timeout and answers 404 afterwards', async () => {
    const { service } = withSession({ timeout: 1000 }, ['sess-1']);
    await service.handlePostRequest(makeReq(), makeExpressRes());
    const transport = lastTransport();

    expect(await service.expireIdleSessions(Date.now() + 500)).toBe(0);
    expect(await service.expireIdleSessions(Date.now() + 5000)).toBe(1);
    expect(transport.close).toHaveBeenCalled();

    const res = makeExpressRes();
    await service.handlePostRequest(makeReq({ 'mcp-session-id': 'sess-1' }), res);
    expect(res.statusCode).toBe(404);
  });

  it('never expires sessions when no timeout is configured', async () => {
    const { service } = withSession(undefined, ['sess-1']);
    await service.handlePostRequest(makeReq(), makeExpressRes());

    expect(await service.expireIdleSessions(Date.now() + 10 * 60 * 60 * 1000)).toBe(0);
  });

  it('refuses a new session with 503 once session.maxConcurrent is reached', async () => {
    const { service } = withSession({ maxConcurrent: 1 }, ['sess-1', 'sess-2']);
    await service.handlePostRequest(makeReq(), makeExpressRes());

    const res = makeExpressRes();
    await service.handlePostRequest(makeReq(), res);

    expect(res.statusCode).toBe(503);
    expect(res.setHeader).toHaveBeenCalledWith('Retry-After', '30');
    expect(hoisted.transports).toHaveLength(1);

    // Requests on the existing session are still served.
    const existing = makeExpressRes();
    await service.handlePostRequest(makeReq({ 'mcp-session-id': 'sess-1' }), existing);
    expect(existing.statusCode).toBeUndefined();
  });
});

describe('StreamableHttpService scope challenge', () => {
  beforeEach(() => {
    hoisted.transports.length = 0;
  });

  const tools = [
    { name: 'read-note', requiredScopes: ['notes:read'] },
    { name: 'write-note', requiredScopes: ['notes:write'] },
    { name: 'open-note', requiredScopes: ['notes:write'], isPublic: true },
    { name: 'plain' },
  ];
  const resourceServer = { resource: 'https://api.example.com/mcp' };

  function auth(scopes: string[]): McpAuthInfo {
    return { token: 'tok', clientId: 'client-1', scopes, extra: { sub: 'alice' } };
  }

  function call(name: string, id = 1) {
    return { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: {} } };
  }

  function statelessService(
    oauth: StreamableHttpTransportOptions['oauth'] = { enabled: true },
    overrides: Partial<McpModuleOptions> = {},
    extras: ServiceExtras = { tools, resourceServer },
  ) {
    const options = { ...makeServiceOptions({ stateless: true, oauth }), ...overrides };
    return makeService(options, { verify: vi.fn() }, extras).service;
  }

  it('answers a tools/call that lacks the tool scopes with 403 and a challenge', async () => {
    const service = statelessService();
    const res = makeExpressRes();

    await service.handlePostRequest(makeReq({}, auth(['notes:read'])), res, call('write-note'));

    expect(res.statusCode).toBe(403);
    expect(res.body).toEqual({
      error: 'insufficient_scope',
      error_description: "Tool 'write-note' requires scopes: notes:write",
    });
    expect(res.setHeader).toHaveBeenCalledWith(
      'WWW-Authenticate',
      'Bearer error="insufficient_scope", ' +
        'error_description="Tool \'write-note\' requires scopes: notes:write", ' +
        'scope="notes:write", ' +
        'resource_metadata="https://api.example.com/.well-known/oauth-protected-resource/mcp"',
    );
    expect(hoisted.transports).toHaveLength(0);
  });

  it('includes the endpoint-wide required scopes in the challenge', async () => {
    const service = statelessService(
      { enabled: true },
      {},
      {
        tools,
        resourceServer: { ...resourceServer, requiredScopes: ['mcp:use'] },
      },
    );
    const res = makeExpressRes();

    await service.handlePostRequest(makeReq({}, auth(['mcp:use'])), res, call('write-note'));

    const challenge = res.setHeader.mock.calls[0]?.[1] as string;
    expect(challenge).toContain('scope="mcp:use notes:write"');
  });

  it('passes the call through when the token carries the scopes', async () => {
    const service = statelessService();
    const res = makeExpressRes();
    const body = call('write-note');

    await service.handlePostRequest(makeReq({}, auth(['notes:read', 'notes:write'])), res, body);

    expect(res.statusCode).toBeUndefined();
    expect(lastTransport().handleRequest).toHaveBeenCalledWith(expect.anything(), res, body);
  });

  it('does not challenge public tools, tools without scopes, or other methods', async () => {
    const service = statelessService();
    const granted = auth([]);

    for (const body of [
      call('open-note'),
      call('plain'),
      call('unknown-tool'),
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    ]) {
      const res = makeExpressRes();
      await service.handlePostRequest(makeReq({}, granted), res, body);
      expect(res.statusCode).toBeUndefined();
    }
  });

  it('challenges a batch when any call in it lacks scopes', async () => {
    const service = statelessService();
    const res = makeExpressRes();

    await service.handlePostRequest(makeReq({}, auth(['notes:read'])), res, [
      call('read-note', 1),
      call('write-note', 2),
    ]);

    expect(res.statusCode).toBe(403);
  });

  it('reads an unparsed body from the stream and hands the parsed body to the transport', async () => {
    const service = statelessService();
    const makeStreamReq = (body: unknown, scopes: string[]) =>
      Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        headers: { host: 'api.example.com', 'content-type': 'application/json' },
        auth: auth(scopes),
      });

    const denied = makeExpressRes();
    await service.handlePostRequest(makeStreamReq(call('write-note'), ['notes:read']), denied);
    expect(denied.statusCode).toBe(403);

    const allowed = makeExpressRes();
    const body = call('read-note');
    await service.handlePostRequest(makeStreamReq(body, ['notes:read']), allowed);
    expect(allowed.statusCode).toBeUndefined();
    expect(lastTransport().handleRequest).toHaveBeenCalledWith(expect.anything(), allowed, body);
  });

  it('answers an unparsable body with a JSON-RPC parse error', async () => {
    const service = statelessService();
    const req = Object.assign(Readable.from([Buffer.from('{not json')]), {
      headers: { host: 'api.example.com', 'content-type': 'application/json' },
      auth: auth(['notes:read']),
    });
    const res = makeExpressRes();

    await service.handlePostRequest(req, res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toMatchObject({ jsonrpc: '2.0', error: { code: -32700 } });
  });

  it('leaves the request stream untouched when no tool requires scopes', async () => {
    const service = statelessService({ enabled: true }, {}, { tools: [{ name: 'plain' }] });
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(call('plain')))]), {
      headers: { host: 'api.example.com', 'content-type': 'application/json' },
      auth: auth([]),
    });

    await service.handlePostRequest(req, makeExpressRes());

    expect(req.readableEnded).toBe(false);
    expect(lastTransport().handleRequest).toHaveBeenCalledWith(req, expect.anything(), undefined);
  });

  it('is off by default when global guards are configured, and can be forced on', async () => {
    class SomeGuard {}
    const guards = { guards: [SomeGuard] } as unknown as Partial<McpModuleOptions>;

    const implicit = makeExpressRes();
    await statelessService({ enabled: true }, guards).handlePostRequest(
      makeReq({}, auth([])),
      implicit,
      call('write-note'),
    );
    expect(implicit.statusCode).toBeUndefined();

    const forced = makeExpressRes();
    await statelessService({ enabled: true, scopeChallenge: true }, guards).handlePostRequest(
      makeReq({}, auth([])),
      forced,
      call('write-note'),
    );
    expect(forced.statusCode).toBe(403);
  });

  it('can be turned off, and never applies without a verified token', async () => {
    const off = makeExpressRes();
    await statelessService({ enabled: true, scopeChallenge: false }).handlePostRequest(
      makeReq({}, auth([])),
      off,
      call('write-note'),
    );
    expect(off.statusCode).toBeUndefined();

    const anonymous = makeExpressRes();
    await statelessService().handlePostRequest(makeReq(), anonymous, call('write-note'));
    expect(anonymous.statusCode).toBeUndefined();
  });

  it('checks an existing session after the session itself is resolved', async () => {
    const { service } = makeService(
      makeServiceOptions({ oauth: { enabled: true } }),
      { verify: vi.fn() },
      { tools, resourceServer },
    );
    await service.handlePostRequest(makeReq({}, auth(['notes:read'])), makeExpressRes());

    const denied = makeExpressRes();
    await service.handlePostRequest(
      makeReq({ 'mcp-session-id': 'sess-1' }, auth(['notes:read'])),
      denied,
      call('write-note'),
    );
    expect(denied.statusCode).toBe(403);
    expect(denied.body).toMatchObject({ error: 'insufficient_scope' });

    const unknown = makeExpressRes();
    await service.handlePostRequest(
      makeReq({ 'mcp-session-id': 'gone' }, auth(['notes:read'])),
      unknown,
      call('write-note'),
    );
    expect(unknown.statusCode).toBe(404);
  });
});
