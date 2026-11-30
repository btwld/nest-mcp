import { McpError as SdkMcpError } from '@modelcontextprotocol/sdk/types.js';
import type { McpExecutionContext, McpModuleOptions } from '@nest-mcp/common';
import { McpTransportType } from '@nest-mcp/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  registerHandlers,
  registerPromptOnServer,
  registerResourceOnServer,
  registerResourceTemplateOnServer,
  registerToolOnServer,
} from './register-handlers';

describe('registerHandlers', () => {
  let mockInnerServer: Record<string, ReturnType<typeof vi.fn>>;
  let mockServer: Record<string, unknown>;
  let mockRegistry: Record<
    string,
    ReturnType<typeof vi.fn> | boolean | undefined | Record<string, ReturnType<typeof vi.fn>>
  >;
  let mockPipeline: Record<string, ReturnType<typeof vi.fn>>;
  let mockOptions: McpModuleOptions;
  let ctx: McpExecutionContext;

  beforeEach(() => {
    mockInnerServer = {
      setNotificationHandler: vi.fn(),
      setRequestHandler: vi.fn(),
    };

    mockServer = {
      tool: vi.fn(),
      registerTool: vi.fn().mockReturnValue({ remove: vi.fn() }),
      resource: vi.fn().mockReturnValue({ remove: vi.fn() }),
      registerResource: vi.fn().mockReturnValue({ remove: vi.fn() }),
      prompt: vi.fn(),
      registerPrompt: vi.fn().mockReturnValue({ remove: vi.fn() }),
      server: mockInnerServer,
    };

    mockRegistry = {
      getAllTools: vi.fn().mockReturnValue([]),
      getAllResources: vi.fn().mockReturnValue([]),
      getAllResourceTemplates: vi.fn().mockReturnValue([]),
      getAllPrompts: vi.fn().mockReturnValue([]),
      hasTools: true,
      hasResources: true,
      hasResourceTemplates: true,
      hasPrompts: true,
      taskHandlerConfig: undefined,
    };

    mockOptions = {
      name: 'test-server',
      version: '1.0.0',
      transport: McpTransportType.STDIO,
      capabilities: {
        resources: { subscribe: true, listChanged: true },
        prompts: { listChanged: true },
      },
    } as McpModuleOptions;

    mockPipeline = {
      callTool: vi.fn().mockResolvedValue({ content: [] }),
      readResource: vi.fn().mockResolvedValue({ contents: [] }),
      getPrompt: vi.fn().mockResolvedValue({ messages: [] }),
      listTools: vi.fn().mockResolvedValue({ items: [], nextCursor: undefined }),
      listResources: vi.fn().mockResolvedValue({ items: [], nextCursor: undefined }),
      listResourceTemplates: vi.fn().mockResolvedValue({ items: [], nextCursor: undefined }),
      listPrompts: vi.fn().mockResolvedValue({ items: [], nextCursor: undefined }),
      complete: vi.fn().mockResolvedValue({ values: [] }),
    };

    ctx = {
      sessionId: 'test-session',
      transport: McpTransportType.SSE,
      reportProgress: vi.fn(),
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      metadata: {},
    };
  });

  it('registers nothing when registry is empty', () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    expect(mockServer.registerTool as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(mockServer.resource as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(mockServer.registerResource as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
    expect(mockServer.registerPrompt as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
  });

  it('registers tools via registerTool with config object', () => {
    const schema = z.object({ city: z.string().describe('City name') });
    mockRegistry.getAllTools.mockReturnValue([
      {
        name: 'get_weather',
        description: 'Get weather',
        parameters: schema,
        annotations: { readOnlyHint: true },
      },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    expect(registerTool).toHaveBeenCalledTimes(1);
    const [name, config, callback] = registerTool.mock.calls[0];
    expect(name).toBe('get_weather');
    expect(config.description).toBe('Get weather');
    expect(config.inputSchema).toBe(schema);
    expect(config.annotations).toEqual({ readOnlyHint: true });
    expect(typeof callback).toBe('function');
  });

  it('passes outputSchema to registerTool config when present', () => {
    const outputSchema = z.object({ result: z.string() });
    mockRegistry.getAllTools.mockReturnValue([
      {
        name: 'compute',
        description: 'Compute',
        parameters: null,
        outputSchema,
      },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const [, config] = registerTool.mock.calls[0];
    expect(config.outputSchema).toBe(outputSchema);
  });

  it('registers tools with passthrough schema when no parameters', () => {
    mockRegistry.getAllTools.mockReturnValue([
      { name: 'ping', description: 'Ping', parameters: null },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const [, config] = registerTool.mock.calls[0];
    // When no Zod schema is provided, a passthrough schema is used so the SDK
    // always passes arguments to the handler callback.
    expect(config.inputSchema).toBeDefined();
    expect(typeof config.inputSchema.safeParseAsync).toBe('function');
  });

  it('registers resources with name, uri, mimeType metadata, and callback', () => {
    mockRegistry.getAllResources.mockReturnValue([
      { name: 'config', uri: 'data://config', mimeType: 'application/json' },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const resource = mockServer.resource as ReturnType<typeof vi.fn>;
    expect(resource).toHaveBeenCalledTimes(1);
    const [name, uri, metadata, callback] = resource.mock.calls[0];
    expect(name).toBe('config');
    expect(uri).toBe('data://config');
    expect(metadata).toEqual({ mimeType: 'application/json' });
    expect(typeof callback).toBe('function');
  });

  it('registers resources with empty metadata when no mimeType', () => {
    mockRegistry.getAllResources.mockReturnValue([
      { name: 'data', uri: 'data://data', mimeType: undefined },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const resource = mockServer.resource as ReturnType<typeof vi.fn>;
    const [, , metadata] = resource.mock.calls[0];
    expect(metadata).toEqual({});
  });

  it('registers resource templates via registerResource with ResourceTemplate instance', () => {
    mockRegistry.getAllResourceTemplates.mockReturnValue([
      { name: 'user', uriTemplate: 'data://users/{id}', mimeType: 'application/json' },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerResource = mockServer.registerResource as ReturnType<typeof vi.fn>;
    expect(registerResource).toHaveBeenCalledTimes(1);
    const [name, templateInstance, metadata, callback] = registerResource.mock.calls[0];
    expect(name).toBe('user');
    // Should be a ResourceTemplate instance, not a plain string
    expect(templateInstance).toBeDefined();
    expect(typeof templateInstance).toBe('object');
    expect(templateInstance.uriTemplate).toBeDefined();
    expect(metadata).toEqual({ mimeType: 'application/json' });
    expect(typeof callback).toBe('function');
  });

  it('registers prompts via registerPrompt with Zod argsSchema', () => {
    const schema = z.object({
      code: z.string().describe('The code to review'),
      language: z.string().optional().describe('Programming language'),
    });
    mockRegistry.getAllPrompts.mockReturnValue([
      { name: 'code_review', description: 'Review code', parameters: schema },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerPrompt = mockServer.registerPrompt as ReturnType<typeof vi.fn>;
    expect(registerPrompt).toHaveBeenCalledTimes(1);
    const [name, config, callback] = registerPrompt.mock.calls[0];
    expect(name).toBe('code_review');
    expect(config.description).toBe('Review code');
    // argsSchema should be the raw Zod shape from ZodObject.shape
    expect(config.argsSchema).toBe(schema.shape);
    expect(config.argsSchema.code).toBeDefined();
    expect(config.argsSchema.language).toBeDefined();
    expect(typeof callback).toBe('function');
  });

  it('registers prompts with undefined argsSchema when no parameters', () => {
    mockRegistry.getAllPrompts.mockReturnValue([
      { name: 'greeting', description: 'Greet', parameters: null },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerPrompt = mockServer.registerPrompt as ReturnType<typeof vi.fn>;
    const [, config] = registerPrompt.mock.calls[0];
    expect(config.argsSchema).toBeUndefined();
  });

  it('tool callback delegates to pipeline.callTool with signal in context', async () => {
    mockRegistry.getAllTools.mockReturnValue([
      { name: 'echo', description: 'Echo', parameters: null },
    ]);
    mockPipeline.callTool.mockResolvedValue({ content: [{ type: 'text', text: 'hi' }] });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const callback = registerTool.mock.calls[0][2];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-1' };
    const result = await callback({ message: 'hi' }, mockExtra);

    expect(mockPipeline.callTool).toHaveBeenCalledWith(
      'echo',
      { message: 'hi' },
      expect.objectContaining({ sessionId: 'test-session', signal: expect.any(AbortSignal) }),
    );
    expect(result).toEqual({ content: [{ type: 'text', text: 'hi' }] });
  });

  it('resource callback delegates to pipeline.readResource', async () => {
    mockRegistry.getAllResources.mockReturnValue([
      { name: 'config', uri: 'data://config', mimeType: undefined },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const resource = mockServer.resource as ReturnType<typeof vi.fn>;
    const callback = resource.mock.calls[0][3];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-r1' };
    await callback(new URL('data://config'), mockExtra);
    expect(mockPipeline.readResource).toHaveBeenCalledWith(
      'data://config',
      expect.objectContaining({ sessionId: 'test-session', signal: expect.any(AbortSignal) }),
    );
  });

  it('resource template callback forwards the variables matched by the SDK', async () => {
    mockRegistry.getAllResourceTemplates.mockReturnValue([
      { name: 'repo-file', uriTemplate: 'repo://files/{+path}', mimeType: undefined },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerResource = mockServer.registerResource as ReturnType<typeof vi.fn>;
    const callback = registerResource.mock.calls[0][3];
    await callback(
      new URL('repo://files/src/main.ts'),
      { path: 'src/main.ts' },
      { signal: new AbortController().signal, requestId: 'req-t1' },
    );

    expect(mockPipeline.readResource).toHaveBeenCalledWith(
      'repo://files/src/main.ts',
      expect.objectContaining({ sessionId: 'test-session' }),
      { uriTemplate: 'repo://files/{+path}', variables: { path: 'src/main.ts' } },
    );
  });

  it('prompt callback delegates to pipeline.getPrompt', async () => {
    mockRegistry.getAllPrompts.mockReturnValue([
      { name: 'greet', description: 'Greet', parameters: null },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerPrompt = mockServer.registerPrompt as ReturnType<typeof vi.fn>;
    const callback = registerPrompt.mock.calls[0][2];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-p1' };
    await callback({ name: 'Alice' }, mockExtra);
    expect(mockPipeline.getPrompt).toHaveBeenCalledWith(
      'greet',
      { name: 'Alice' },
      expect.objectContaining({ sessionId: 'test-session', signal: expect.any(AbortSignal) }),
    );
  });

  // --- Cancellation ---

  it('leaves cancellation to the SDK instead of replacing its handler', () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    expect(mockInnerServer.setNotificationHandler).not.toHaveBeenCalled();
  });

  it('tool context carries the SDK request signal, which aborts on cancellation', async () => {
    mockRegistry.getAllTools.mockReturnValue([
      { name: 'slow', description: 'Slow', parameters: null },
    ]);

    // Make callTool block until we resolve it
    let resolveCall!: (value: unknown) => void;
    mockPipeline.callTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCall = resolve;
        }),
    );

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const callback = registerTool.mock.calls[0][2];
    const controller = new AbortController();
    const mockExtra = { signal: controller.signal, requestId: 'req-42' };

    // Start the tool call (don't await)
    const callPromise = callback({}, mockExtra);

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.signal).toBe(controller.signal);
    expect(passedCtx.signal?.aborted).toBe(false);

    // The SDK aborts the request signal when the client cancels the request
    controller.abort();
    expect(passedCtx.signal?.aborted).toBe(true);

    // Resolve the blocked call to clean up
    resolveCall({ content: [] });
    await callPromise;
  });

  it('requests with the same id in different sessions keep separate signals', async () => {
    const tool = { name: 'slow', description: 'Slow', parameters: null };
    mockRegistry.getAllTools.mockReturnValue([tool]);
    const pending: Array<(value: unknown) => void> = [];
    mockPipeline.callTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);
    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];

    const first = new AbortController();
    const second = new AbortController();
    const firstCall = callback({}, { signal: first.signal, requestId: 1 });
    const secondCall = callback({}, { signal: second.signal, requestId: 1 });

    first.abort();

    const firstCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    const secondCtx = mockPipeline.callTool.mock.calls[1][2] as McpExecutionContext;
    expect(firstCtx.signal?.aborted).toBe(true);
    expect(secondCtx.signal?.aborted).toBe(false);

    for (const resolve of pending) resolve({ content: [] });
    await Promise.all([firstCall, secondCall]);
  });

  it('resource callback passes signal through context', async () => {
    mockRegistry.getAllResources.mockReturnValue([
      { name: 'config', uri: 'data://config', mimeType: undefined },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const resource = mockServer.resource as ReturnType<typeof vi.fn>;
    const callback = resource.mock.calls[0][3];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-r2' };
    await callback(new URL('data://config'), mockExtra);

    const passedCtx = mockPipeline.readResource.mock.calls[0][1] as McpExecutionContext;
    expect(passedCtx.signal).toBeDefined();
    expect(passedCtx.signal?.aborted).toBe(false);
  });

  it('resource context signal aborts with the SDK request signal', async () => {
    mockRegistry.getAllResources.mockReturnValue([
      { name: 'slow', uri: 'data://slow', mimeType: undefined },
    ]);

    let resolveCall!: (value: unknown) => void;
    mockPipeline.readResource.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCall = resolve;
        }),
    );

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const resource = mockServer.resource as ReturnType<typeof vi.fn>;
    const callback = resource.mock.calls[0][3];
    const controller = new AbortController();

    const callPromise = callback(new URL('data://slow'), {
      signal: controller.signal,
      requestId: 'req-r3',
    });

    const passedCtx = mockPipeline.readResource.mock.calls[0][1] as McpExecutionContext;
    expect(passedCtx.signal?.aborted).toBe(false);

    controller.abort();
    expect(passedCtx.signal?.aborted).toBe(true);

    resolveCall({ contents: [] });
    await callPromise;
  });

  it('prompt callback passes signal through context', async () => {
    mockRegistry.getAllPrompts.mockReturnValue([
      { name: 'greet', description: 'Greet', parameters: null },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerPrompt = mockServer.registerPrompt as ReturnType<typeof vi.fn>;
    const callback = registerPrompt.mock.calls[0][2];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-q1' };
    await callback({ name: 'Alice' }, mockExtra);

    const passedCtx = mockPipeline.getPrompt.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.signal).toBeDefined();
    expect(passedCtx.signal?.aborted).toBe(false);
  });

  it('prompt callback accepts the single-argument form used without an args schema', async () => {
    mockRegistry.getAllPrompts.mockReturnValue([{ name: 'hello', description: 'Hello' }]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const registerPrompt = mockServer.registerPrompt as ReturnType<typeof vi.fn>;
    const callback = registerPrompt.mock.calls[0][2];
    const controller = new AbortController();
    // The SDK calls `cb(extra)` when the prompt has no args schema.
    await callback({ signal: controller.signal, requestId: 'req-q2' });

    expect(mockPipeline.getPrompt).toHaveBeenCalledWith(
      'hello',
      {},
      expect.objectContaining({ signal: controller.signal }),
    );
  });

  it('gives prompts without a Zod schema a permissive args schema', () => {
    const handle: { remove: () => void; argsSchema?: unknown } = { remove: vi.fn() };
    (mockServer.registerPrompt as ReturnType<typeof vi.fn>).mockReturnValue(handle);
    mockRegistry.getAllPrompts.mockReturnValue([{ name: 'hello', description: 'Hello' }]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const schema = handle.argsSchema as { parse: (value: unknown) => unknown };
    expect(schema).toBeDefined();
    expect(schema.parse({ anything: 'goes' })).toEqual({ anything: 'goes' });
  });

  it('keeps the Zod args schema for prompts that declare parameters', () => {
    const handle: { remove: () => void; argsSchema?: unknown } = { remove: vi.fn() };
    (mockServer.registerPrompt as ReturnType<typeof vi.fn>).mockReturnValue(handle);
    mockRegistry.getAllPrompts.mockReturnValue([
      { name: 'greet', description: 'Greet', parameters: z.object({ name: z.string() }) },
    ]);

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    expect(handle.argsSchema).toBeUndefined();
  });

  it('does not register tools/list when the tools capability is not declared', () => {
    mockRegistry.hasTools = false;

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const methods = mockInnerServer.setRequestHandler.mock.calls.map(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value,
    );
    expect(methods).not.toContain('tools/list');
    expect(methods).toContain('prompts/list');
  });

  it('initializes the SDK handlers of every declared capability up front', () => {
    const sdkInit = {
      setToolRequestHandlers: vi.fn(),
      setResourceRequestHandlers: vi.fn(),
      setPromptRequestHandlers: vi.fn(),
    };
    Object.assign(mockServer, sdkInit);
    mockRegistry.hasPrompts = false;
    mockOptions = { ...mockOptions, capabilities: { resources: { subscribe: true } } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    expect(sdkInit.setToolRequestHandlers).toHaveBeenCalledTimes(1);
    expect(sdkInit.setResourceRequestHandlers).toHaveBeenCalledTimes(1);
    expect(sdkInit.setPromptRequestHandlers).not.toHaveBeenCalled();
  });

  // --- Pagination ---

  it('registers custom list request handlers on inner server', () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // 4 list handlers + 1 resource read handler + 1 completion handler
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(6);
  });

  it('list tools handler passes cursor and returns paginated result', async () => {
    mockPipeline.listTools.mockResolvedValue({
      items: [{ name: 'tool-a' }],
      nextCursor: 'abc123',
    });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // Find the ListToolsRequest handler
    const listToolsCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tools/list',
    );
    expect(listToolsCall).toBeDefined();

    const handler = listToolsCall?.[1];
    const result = await handler({ method: 'tools/list', params: { cursor: 'abc123' } });

    expect(mockPipeline.listTools).toHaveBeenCalledWith(
      'abc123',
      expect.objectContaining({ transport: ctx.transport }),
      { scopes: undefined },
    );
    expect(result).toEqual({ tools: [{ name: 'tool-a' }], nextCursor: 'abc123' });
  });

  it('list tools handler omits nextCursor when undefined', async () => {
    mockPipeline.listTools.mockResolvedValue({
      items: [{ name: 'tool-a' }],
      nextCursor: undefined,
    });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const listToolsCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tools/list',
    );
    const handler = listToolsCall?.[1];
    const result = await handler({ method: 'tools/list', params: {} });

    expect(result).toEqual({ tools: [{ name: 'tool-a' }] });
    expect(result).not.toHaveProperty('nextCursor');
  });

  it('list resources handler passes cursor and returns paginated result', async () => {
    mockPipeline.listResources.mockResolvedValue({
      items: [{ uri: 'file:///a' }],
      nextCursor: 'next',
    });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const listResourcesCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'resources/list',
    );
    const handler = listResourcesCall?.[1];
    const result = await handler({ method: 'resources/list', params: { cursor: 'next' } });

    expect(mockPipeline.listResources).toHaveBeenCalledWith('next', { scopes: undefined });
    expect(result).toEqual({ resources: [{ uri: 'file:///a' }], nextCursor: 'next' });
  });

  it('list prompts handler passes cursor and returns paginated result', async () => {
    mockPipeline.listPrompts.mockResolvedValue({
      items: [{ name: 'greet' }],
      nextCursor: undefined,
    });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const listPromptsCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'prompts/list',
    );
    const handler = listPromptsCall?.[1];
    const result = await handler({ method: 'prompts/list', params: {} });

    expect(mockPipeline.listPrompts).toHaveBeenCalledWith(undefined, { scopes: undefined });
    expect(result).toEqual({ prompts: [{ name: 'greet' }] });
  });

  // --- Per-request extra on list handlers ---

  function findListHandler(method: string) {
    const call = mockInnerServer.setRequestHandler.mock.calls.find(
      (c: unknown[]) =>
        (c[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value === method,
    );
    return call?.[1];
  }

  it('list tools handler builds client context from extra.requestInfo and passes scopes', async () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const handler = findListHandler('tools/list');
    await handler(
      { method: 'tools/list', params: {} },
      {
        authInfo: { scopes: ['tools:read'] },
        requestInfo: { headers: { 'anthropic-beta': 'feature-x' } },
      },
    );

    expect(mockPipeline.listTools).toHaveBeenCalledWith(
      undefined,
      expect.objectContaining({ transport: ctx.transport, betaHeaders: ['feature-x'] }),
      { scopes: ['tools:read'] },
    );
  });

  it('list resources handler passes caller scopes from extra.authInfo', async () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const handler = findListHandler('resources/list');
    await handler(
      { method: 'resources/list', params: {} },
      { authInfo: { scopes: ['resources:read'] } },
    );

    expect(mockPipeline.listResources).toHaveBeenCalledWith(undefined, {
      scopes: ['resources:read'],
    });
  });

  it('list resource templates handler passes caller scopes from extra.authInfo', async () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const handler = findListHandler('resources/templates/list');
    await handler(
      { method: 'resources/templates/list', params: { cursor: 'cur' } },
      { authInfo: { scopes: ['templates:read'] } },
    );

    expect(mockPipeline.listResourceTemplates).toHaveBeenCalledWith('cur', {
      scopes: ['templates:read'],
    });
  });

  it('list prompts handler passes caller scopes from extra.authInfo', async () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const handler = findListHandler('prompts/list');
    await handler(
      { method: 'prompts/list', params: {} },
      { authInfo: { scopes: ['prompts:read'] } },
    );

    expect(mockPipeline.listPrompts).toHaveBeenCalledWith(undefined, {
      scopes: ['prompts:read'],
    });
  });

  // --- resources/read ---

  describe('resources/read handler', () => {
    const extra = () => ({ signal: new AbortController().signal, requestId: 'req-read' });

    function readHandler() {
      registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);
      return findListHandler('resources/read');
    }

    function read(uri: string, requestExtra: Record<string, unknown> = extra()) {
      return readHandler()({ method: 'resources/read', params: { uri } }, requestExtra);
    }

    beforeEach(() => {
      const resources = [{ name: 'config', uri: 'app://config' }];
      mockRegistry.getAllResources.mockReturnValue(resources);
      mockRegistry.getResource = vi.fn((uri: string) => resources.find((r) => r.uri === uri));
      mockRegistry.getAllResourceTemplates.mockReturnValue([
        { name: 'repo-file', uriTemplate: 'repo://files/{+path}' },
      ]);
    });

    it('reads a registered resource through the pipeline', async () => {
      mockPipeline.readResource.mockResolvedValue({
        contents: [{ uri: 'app://config', text: 'ok' }],
      });

      const result = await read('app://config');

      expect(result).toEqual({ contents: [{ uri: 'app://config', text: 'ok' }] });
      expect(mockPipeline.readResource).toHaveBeenCalledWith(
        'app://config',
        expect.objectContaining({ sessionId: 'test-session', signal: expect.any(AbortSignal) }),
        undefined,
      );
    });

    it('reads a resource whose registered URI a URL parser would rewrite', async () => {
      const resources = [{ name: 'profile', uri: 'crm://profile://me' }];
      mockRegistry.getAllResources.mockReturnValue(resources);
      mockRegistry.getResource = vi.fn((uri: string) => resources.find((r) => r.uri === uri));

      await read('crm://profile://me');
      await read('crm://profile//me');

      expect(mockPipeline.readResource.mock.calls.map(([uri]) => uri)).toEqual([
        'crm://profile://me',
        'crm://profile://me',
      ]);
    });

    it('hands the pipeline the template variables only the SDK matcher extracts', async () => {
      await read('repo://files/src/main.ts');

      expect(mockPipeline.readResource).toHaveBeenCalledWith(
        'repo://files/src/main.ts',
        expect.objectContaining({ sessionId: 'test-session' }),
        { uriTemplate: 'repo://files/{+path}', variables: { path: 'src/main.ts' } },
      );
    });

    it('applies per-request auth and the request signal', async () => {
      const controller = new AbortController();
      const authInfo = { token: 't', clientId: 'client-1', scopes: ['resources:read'] };

      await read('app://config', { signal: controller.signal, requestId: 'req-read', authInfo });

      const requestCtx = mockPipeline.readResource.mock.calls[0][1];
      expect(requestCtx.authInfo).toBe(authInfo);
      expect(requestCtx.user).toEqual({ id: 'client-1', scopes: ['resources:read'] });
      expect(requestCtx.signal).toBe(controller.signal);
    });

    it('hands a request it does not resolve to the handler the SDK installed', async () => {
      const sdkHandler = vi.fn().mockResolvedValue({
        contents: [{ uri: 'sdk://direct', text: 'from the sdk' }],
      });
      Object.assign(mockInnerServer, {
        _requestHandlers: new Map([['resources/read', sdkHandler]]),
      });
      const requestExtra = extra();

      const result = await read('sdk://direct', requestExtra);
      await read('app://config');

      expect(result).toEqual({ contents: [{ uri: 'sdk://direct', text: 'from the sdk' }] });
      expect(sdkHandler).toHaveBeenCalledTimes(1);
      expect(sdkHandler).toHaveBeenCalledWith(
        { method: 'resources/read', params: { uri: 'sdk://direct' } },
        requestExtra,
      );
      expect(mockPipeline.readResource).toHaveBeenCalledTimes(1);
    });

    it('rejects an unknown URI with invalid params when the SDK installed no handler', async () => {
      await expect(read('app://missing')).rejects.toMatchObject({
        code: -32602,
        message: expect.stringContaining('Resource app://missing not found'),
      });
      await expect(read('not a uri')).rejects.toBeInstanceOf(SdkMcpError);
      expect(mockPipeline.readResource).not.toHaveBeenCalled();
    });

    it('is not registered when the server declares no resources', () => {
      mockRegistry.hasResources = false;
      mockRegistry.hasResourceTemplates = false;
      mockOptions = { ...mockOptions, capabilities: {} };

      expect(readHandler()).toBeUndefined();
    });
  });

  // --- Completion ---

  it('completion handler delegates to pipeline.complete and returns formatted result', async () => {
    mockPipeline.complete.mockResolvedValue({
      values: ['alpha', 'alpine'],
      hasMore: true,
      total: 10,
    });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const completeCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'completion/complete',
    );
    expect(completeCall).toBeDefined();

    const handler = completeCall?.[1];
    const result = await handler({
      method: 'completion/complete',
      params: {
        ref: { type: 'ref/prompt', name: 'greet' },
        argument: { name: 'language', value: 'en' },
      },
    });

    expect(mockPipeline.complete).toHaveBeenCalledWith(
      {
        ref: { type: 'ref/prompt', name: 'greet' },
        argument: { name: 'language', value: 'en' },
        context: undefined,
      },
      ctx,
    );
    expect(result).toEqual({
      completion: {
        values: ['alpha', 'alpine'],
        hasMore: true,
        total: 10,
      },
    });
  });

  it('completion handler passes the per-request context to the pipeline', async () => {
    mockPipeline.complete.mockResolvedValue({ values: [] });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const completeCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'completion/complete',
    );
    const requestInfo = { headers: { 'x-tenant': 'acme' } };
    await completeCall?.[1](
      {
        method: 'completion/complete',
        params: {
          ref: { type: 'ref/prompt', name: 'greet' },
          argument: { name: 'language', value: 'en' },
        },
      },
      { requestInfo },
    );

    expect(mockPipeline.complete.mock.calls[0]?.[1]).toMatchObject({ request: requestInfo });
  });

  it('completion handler omits hasMore and total when not provided', async () => {
    mockPipeline.complete.mockResolvedValue({ values: ['hello'] });

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const completeCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'completion/complete',
    );
    const handler = completeCall?.[1];
    const result = await handler({
      method: 'completion/complete',
      params: {
        ref: { type: 'ref/resource', uri: 'file:///a' },
        argument: { name: 'path', value: '/tmp' },
      },
    });

    expect(result).toEqual({ completion: { values: ['hello'] } });
    expect(result.completion).not.toHaveProperty('hasMore');
    expect(result.completion).not.toHaveProperty('total');
  });

  it('does not register completion handler when no prompts or resources are configured', () => {
    mockRegistry.hasPrompts = false;
    mockRegistry.hasResources = false;
    mockRegistry.hasResourceTemplates = false;
    const minimalOptions = {
      name: 'test',
      version: '1.0.0',
      transport: McpTransportType.STDIO,
    } as McpModuleOptions;

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, minimalOptions);

    // Only ListTools (1) — no resources/prompts list handlers, no completion handler
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(1);
  });

  // --- Task proxy handlers ---

  it('registers task proxy handlers when taskHandlerConfig is set and tasks capability enabled', () => {
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn().mockResolvedValue({ tasks: [] }),
      getTask: vi.fn(),
      cancelTask: vi.fn(),
      getTaskPayload: vi.fn(),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // 4 list + 1 resource read + 1 completion + 4 task proxy = 10 total setRequestHandler calls
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(10);
  });

  it('does not register task proxy handlers when taskHandlerConfig is undefined', () => {
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // 4 list + 1 resource read + 1 completion = 6 (no task proxy handlers)
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(6);
  });

  it('does not register task proxy handlers when tasks capability is not enabled', () => {
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn(),
      getTask: vi.fn(),
      cancelTask: vi.fn(),
      getTaskPayload: vi.fn(),
    };
    // mockOptions.capabilities has no tasks.enabled

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // 4 list + 1 resource read + 1 completion = 6 (no task proxy handlers)
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(6);
  });

  it('task proxy listTasks handler forwards cursor and returns tasks', async () => {
    const tasks = [
      { taskId: 'upstream::t1', status: 'working', ttl: null, createdAt: '', lastUpdatedAt: '' },
    ];
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn().mockResolvedValue({ tasks, nextCursor: 'next' }),
      getTask: vi.fn(),
      cancelTask: vi.fn(),
      getTaskPayload: vi.fn(),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const listTasksCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tasks/list',
    );
    expect(listTasksCall).toBeDefined();

    const handler = listTasksCall?.[1];
    const result = await handler({ method: 'tasks/list', params: { cursor: 'cur' } });

    const config = mockRegistry.taskHandlerConfig as Record<string, ReturnType<typeof vi.fn>>;
    expect(config.listTasks).toHaveBeenCalledWith('cur');
    expect(result).toEqual({ tasks, nextCursor: 'next' });
  });

  it('task proxy getTask handler throws when task not found', async () => {
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn(),
      getTask: vi.fn().mockResolvedValue(undefined),
      cancelTask: vi.fn(),
      getTaskPayload: vi.fn(),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const getTaskCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tasks/get',
    );
    expect(getTaskCall).toBeDefined();

    const handler = getTaskCall?.[1];
    await expect(
      handler({ method: 'tasks/get', params: { taskId: 'missing-task' } }),
    ).rejects.toThrow('Task "missing-task" not found');
  });

  it('task proxy cancelTask handler throws when task not found', async () => {
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn(),
      getTask: vi.fn(),
      cancelTask: vi.fn().mockResolvedValue(undefined),
      getTaskPayload: vi.fn(),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const cancelTaskCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tasks/cancel',
    );
    expect(cancelTaskCall).toBeDefined();

    const handler = cancelTaskCall?.[1];
    await expect(
      handler({ method: 'tasks/cancel', params: { taskId: 'missing-task' } }),
    ).rejects.toThrow('Task "missing-task" not found');
  });

  it('task proxy getTask handler returns task when found', async () => {
    const task = {
      taskId: 'upstream::t1',
      status: 'completed',
      ttl: null,
      createdAt: '',
      lastUpdatedAt: '',
    };
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn(),
      getTask: vi.fn().mockResolvedValue(task),
      cancelTask: vi.fn(),
      getTaskPayload: vi.fn(),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const getTaskCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tasks/get',
    );
    const handler = getTaskCall?.[1];
    const result = await handler({ method: 'tasks/get', params: { taskId: 'upstream::t1' } });

    expect(result).toEqual(task);
  });

  it('task proxy cancelTask handler returns task when found', async () => {
    const task = {
      taskId: 'upstream::t1',
      status: 'cancelled',
      ttl: null,
      createdAt: '',
      lastUpdatedAt: '',
    };
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn(),
      getTask: vi.fn(),
      cancelTask: vi.fn().mockResolvedValue(task),
      getTaskPayload: vi.fn(),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    const cancelTaskCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'tasks/cancel',
    );
    const handler = cancelTaskCall?.[1];
    const result = await handler({ method: 'tasks/cancel', params: { taskId: 'upstream::t1' } });

    expect(result).toEqual(task);
  });

  it('task proxy getTaskPayload handler returns payload', async () => {
    const payload = { content: [{ type: 'text', text: 'result' }] };
    mockRegistry.taskHandlerConfig = {
      listTasks: vi.fn(),
      getTask: vi.fn(),
      cancelTask: vi.fn(),
      getTaskPayload: vi.fn().mockResolvedValue(payload),
    };
    mockOptions.capabilities = { ...mockOptions.capabilities, tasks: { enabled: true } };

    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // getTaskPayload is the last registered task handler (index 8 of setRequestHandler calls)
    const allCalls = mockInnerServer.setRequestHandler.mock.calls;
    const getTaskPayloadCall = allCalls[allCalls.length - 1];
    const handler = getTaskPayloadCall?.[1];
    const result = await handler({ params: { taskId: 'upstream::t1' } });

    const config = mockRegistry.taskHandlerConfig as Record<string, ReturnType<typeof vi.fn>>;
    expect(config.getTaskPayload).toHaveBeenCalledWith('upstream::t1');
    expect(result).toEqual(payload);
  });

  // --- Subscription handlers ---

  it('registers subscribe and unsubscribe handlers when subscriptionManager is provided', () => {
    const subscriptionManager = {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    };

    registerHandlers(
      mockServer,
      mockRegistry,
      mockPipeline,
      ctx,
      mockOptions,
      subscriptionManager as never,
    );

    // 6 base handlers + 2 subscription handlers = 8 total
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(8);
  });

  it('does not register subscription handlers when subscriptionManager is absent', () => {
    registerHandlers(mockServer, mockRegistry, mockPipeline, ctx, mockOptions);

    // 6 base handlers only
    expect(mockInnerServer.setRequestHandler).toHaveBeenCalledTimes(6);
  });

  it('subscribe handler delegates to subscriptionManager.subscribe', async () => {
    const subscriptionManager = {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    };

    registerHandlers(
      mockServer,
      mockRegistry,
      mockPipeline,
      ctx,
      mockOptions,
      subscriptionManager as never,
    );

    const subscribeCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'resources/subscribe',
    );
    expect(subscribeCall).toBeDefined();

    const handler = subscribeCall?.[1];
    const result = await handler({
      method: 'resources/subscribe',
      params: { uri: 'file:///test.txt' },
    });

    expect(subscriptionManager.subscribe).toHaveBeenCalledWith(
      'test-session',
      'file:///test.txt',
      mockServer,
    );
    expect(result).toEqual({});
  });

  it('unsubscribe handler delegates to subscriptionManager.unsubscribe', async () => {
    const subscriptionManager = {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
    };

    registerHandlers(
      mockServer,
      mockRegistry,
      mockPipeline,
      ctx,
      mockOptions,
      subscriptionManager as never,
    );

    const unsubscribeCall = mockInnerServer.setRequestHandler.mock.calls.find(
      (call: unknown[]) =>
        (call[0] as { shape?: { method?: { value?: string } } })?.shape?.method?.value ===
        'resources/unsubscribe',
    );
    expect(unsubscribeCall).toBeDefined();

    const handler = unsubscribeCall?.[1];
    const result = await handler({
      method: 'resources/unsubscribe',
      params: { uri: 'file:///test.txt' },
    });

    expect(subscriptionManager.unsubscribe).toHaveBeenCalledWith(
      'test-session',
      'file:///test.txt',
    );
    expect(result).toEqual({});
  });
});

// --- Per-item helper tests ---

describe('registerToolOnServer', () => {
  let mockServer: Record<string, unknown>;
  let mockPipeline: Record<string, ReturnType<typeof vi.fn>>;
  let ctx: McpExecutionContext;
  const removeFn = vi.fn();

  beforeEach(() => {
    mockServer = {
      registerTool: vi.fn().mockReturnValue({ remove: removeFn }),
      server: { setNotificationHandler: vi.fn(), setRequestHandler: vi.fn() },
    };
    mockPipeline = {
      callTool: vi.fn().mockResolvedValue({ content: [] }),
    };
    ctx = {
      sessionId: 'test',
      transport: McpTransportType.SSE,
      reportProgress: vi.fn(),
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      metadata: {},
    };
  });

  it('returns an SDK handle with remove()', () => {
    const tool = { name: 'dyn', description: 'Dynamic', parameters: null };
    const handle = registerToolOnServer(
      mockServer as never,
      tool as never,
      mockPipeline as never,
      ctx,
    );

    expect(handle).toBeDefined();
    expect(typeof handle.remove).toBe('function');
  });

  it('calls server.registerTool with the correct name and config', () => {
    const schema = z.object({ x: z.number() });
    const tool = {
      name: 'calc',
      description: 'Calc',
      parameters: schema,
      annotations: { readOnlyHint: true },
    };

    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    expect(registerTool).toHaveBeenCalledTimes(1);
    const [name, config] = registerTool.mock.calls[0];
    expect(name).toBe('calc');
    expect(config.description).toBe('Calc');
    expect(config.inputSchema).toBe(schema);
    expect(config.annotations).toEqual({ readOnlyHint: true });
  });

  // --- Progress notifications ---

  it('tool callback wires reportProgress from extra._meta.progressToken', async () => {
    const tool = { name: 'upload', description: 'Upload', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const callback = registerTool.mock.calls[0][2];
    const sendNotification = vi.fn().mockResolvedValue(undefined);
    const mockExtra = {
      signal: new AbortController().signal,
      requestId: 'req-p1',
      _meta: { progressToken: 'tok-1' },
      sendNotification,
    };

    mockPipeline.callTool.mockImplementation(
      async (_name: string, _args: unknown, callCtx: McpExecutionContext) => {
        await callCtx.reportProgress({ progress: 50, total: 100, message: 'halfway' });
        // Progress must increase: a repeated or lower value is dropped.
        await callCtx.reportProgress({ progress: 50 });
        await callCtx.reportProgress({ progress: 20 });
        return { content: [] };
      },
    );

    await callback({}, mockExtra);

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.reportProgress).not.toBe(ctx.reportProgress);
    expect(sendNotification).toHaveBeenCalledTimes(1);
    expect(sendNotification).toHaveBeenCalledWith({
      method: 'notifications/progress',
      params: { progressToken: 'tok-1', progress: 50, total: 100, message: 'halfway' },
    });

    // Progress must stop once the request has completed.
    await passedCtx.reportProgress({ progress: 99 });
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it('tool callback uses session reportProgress when no progressToken', async () => {
    const tool = { name: 'ping', description: 'Ping', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const callback = registerTool.mock.calls[0][2];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-p2' };

    await callback({}, mockExtra);

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.reportProgress).toBe(ctx.reportProgress);
  });

  it('reportProgress omits total and message when not provided', async () => {
    const tool = { name: 'scan', description: 'Scan', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const registerTool = mockServer.registerTool as ReturnType<typeof vi.fn>;
    const callback = registerTool.mock.calls[0][2];
    const sendNotification = vi.fn().mockResolvedValue(undefined);
    const mockExtra = {
      signal: new AbortController().signal,
      requestId: 'req-p3',
      _meta: { progressToken: 42 },
      sendNotification,
    };

    mockPipeline.callTool.mockImplementation(
      async (_name: string, _args: unknown, callCtx: McpExecutionContext) => {
        await callCtx.reportProgress({ progress: 10 });
        return { content: [] };
      },
    );

    await callback({}, mockExtra);

    expect(sendNotification).toHaveBeenCalledWith({
      method: 'notifications/progress',
      params: { progressToken: 42, progress: 10 },
    });
    // Verify total and message keys are not present
    const sentParams = sendNotification.mock.calls[0][0].params;
    expect(sentParams).not.toHaveProperty('total');
    expect(sentParams).not.toHaveProperty('message');
  });

  // --- streamContent ---

  it('tool callback wires streamContent when sendNotification is available', async () => {
    const tool = { name: 'stream-tool', description: 'Streaming', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const sendNotification = vi.fn().mockResolvedValue(undefined);
    await callback(
      {},
      { signal: new AbortController().signal, requestId: 'req-s1', sendNotification },
    );

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.streamContent).toBeDefined();

    await passedCtx.streamContent?.({ type: 'text', text: 'chunk' });
    expect(sendNotification).toHaveBeenCalledWith({
      method: 'notifications/tool/streamContent',
      params: { toolName: 'stream-tool', content: [{ type: 'text', text: 'chunk' }] },
    });
  });

  it('tool callback arrays streamContent content unchanged', async () => {
    const tool = { name: 'stream-arr', description: 'Array streaming', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const sendNotification = vi.fn().mockResolvedValue(undefined);
    await callback(
      {},
      { signal: new AbortController().signal, requestId: 'req-s2', sendNotification },
    );

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    const chunks = [
      { type: 'text' as const, text: 'a' },
      { type: 'text' as const, text: 'b' },
    ];
    await passedCtx.streamContent?.(chunks);

    const sentParams = sendNotification.mock.calls[0][0].params;
    expect(sentParams.content).toEqual(chunks);
  });

  it('tool callback does not wire streamContent when sendNotification is absent', async () => {
    const tool = { name: 'no-stream', description: 'No stream', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    await callback({}, { signal: new AbortController().signal, requestId: 'req-s3' });

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.streamContent).toBeUndefined();
  });

  // --- createSignalContext: already-aborted signal ---

  it('propagates already-aborted signal to internal controller', async () => {
    const tool = { name: 'abort-tool', description: 'Abort', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const controller = new AbortController();
    controller.abort();

    await callback({}, { signal: controller.signal, requestId: 'req-a1' });

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.signal?.aborted).toBe(true);
  });

  // --- elicit ---

  it('tool callback wires elicit to server.server.elicitInput', async () => {
    const elicitInput = vi.fn().mockResolvedValue({ action: 'accept', content: {} });
    (mockServer.server as Record<string, unknown>).elicitInput = elicitInput;

    const tool = { name: 'elicit-tool', description: 'Elicit', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const requestSignal = new AbortController().signal;
    await callback({}, { signal: requestSignal, requestId: 'req-e1' });

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.elicit).toBeDefined();

    // Tied to the originating request, so it travels on that request's stream.
    const elicitParams = { method: 'elicitation/create', params: {} };
    await passedCtx.elicit(elicitParams as never, { signal: undefined });
    expect(elicitInput).toHaveBeenCalledWith(elicitParams, {
      relatedRequestId: 'req-e1',
      signal: requestSignal,
    });

    const override = new AbortController().signal;
    await passedCtx.elicit(elicitParams as never, { signal: override });
    expect(elicitInput).toHaveBeenLastCalledWith(elicitParams, {
      relatedRequestId: 'req-e1',
      signal: override,
    });
  });

  it('tool callback ties sampling and roots requests to the originating request', async () => {
    const createMessage = vi.fn().mockResolvedValue({
      role: 'assistant',
      content: { type: 'text', text: 'ok' },
      model: 'm',
    });
    const listRoots = vi.fn().mockResolvedValue({ roots: [{ uri: 'file:///w' }] });
    Object.assign(mockServer.server as Record<string, unknown>, {
      createMessage,
      listRoots,
      getClientCapabilities: () => ({ sampling: {}, roots: {} }),
    });
    // The session context only exposes the helpers when a server is attached.
    ctx.createMessage = vi.fn() as never;
    ctx.listRoots = vi.fn();

    const tool = { name: 'ask', description: 'Ask', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);
    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const signal = new AbortController().signal;
    await callback({}, { signal, requestId: 'req-s9' });

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    await passedCtx.createMessage?.({ messages: [], maxTokens: 1 });
    await expect(passedCtx.listRoots?.()).resolves.toEqual([{ uri: 'file:///w' }]);

    const related = { relatedRequestId: 'req-s9', signal };
    expect(createMessage).toHaveBeenCalledWith({ messages: [], maxTokens: 1 }, related);
    expect(listRoots).toHaveBeenCalledWith(undefined, related);
  });

  it('tool callback surfaces a URL-elicitation-required error as the SDK protocol error', async () => {
    const tool = { name: 'needs-auth', description: 'Needs auth', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);
    const failure = Object.assign(new Error('Authorize first'), {
      code: -32042,
      data: { elicitations: [] },
    });
    mockPipeline.callTool.mockRejectedValue(failure);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const thrown = await callback(
      {},
      { signal: new AbortController().signal, requestId: 'req-u1' },
    ).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(SdkMcpError);
    expect(thrown).toMatchObject({ code: -32042, data: { elicitations: [] } });
  });

  it('tool callback rethrows other errors unchanged', async () => {
    const tool = { name: 'boom', description: 'Boom', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);
    const failure = new Error('boom');
    mockPipeline.callTool.mockRejectedValue(failure);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    await expect(
      callback({}, { signal: new AbortController().signal, requestId: 'req-u2' }),
    ).rejects.toBe(failure);
  });

  // --- Per-request auth context (stale-ctx fix) ---

  it('tool callback overrides ctx.request/user/authInfo from extra', async () => {
    ctx.request = { headers: { authorization: 'Bearer stale-init-token' } };
    ctx.user = { id: 'stale-user' };
    const tool = { name: 'secure', description: 'Secure', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const authInfo = {
      token: 'fresh-token',
      clientId: 'client-1',
      scopes: ['tools:read'],
      extra: { sub: 'user-9' },
    };
    const requestInfo = { headers: { authorization: 'Bearer fresh-token' } };
    await callback(
      {},
      { signal: new AbortController().signal, requestId: 'req-auth-1', authInfo, requestInfo },
    );

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.authInfo).toBe(authInfo);
    expect(passedCtx.request).toBe(requestInfo);
    expect(passedCtx.user).toEqual({ id: 'user-9', scopes: ['tools:read'] });
  });

  it('tool callback falls back to clientId when authInfo has no sub', async () => {
    const tool = { name: 'secure', description: 'Secure', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const authInfo = { token: 't', clientId: 'client-2', scopes: [] };
    await callback({}, { signal: new AbortController().signal, requestId: 'req-auth-2', authInfo });

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.user).toEqual({ id: 'client-2', scopes: [] });
  });

  it('tool callback keeps session user when extra has only requestInfo', async () => {
    ctx.user = { id: 'session-user' };
    const tool = { name: 'open', description: 'Open', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const requestInfo = { headers: { 'x-trace': 'abc' } };
    await callback(
      {},
      { signal: new AbortController().signal, requestId: 'req-auth-3', requestInfo },
    );

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.request).toBe(requestInfo);
    expect(passedCtx.user).toBe(ctx.user);
    expect(passedCtx.authInfo).toBeUndefined();
  });

  it('tool callback passes session context through unchanged when extra has no auth', async () => {
    ctx.request = { headers: { authorization: 'Bearer session' } };
    ctx.user = { id: 'session-user' };
    const tool = { name: 'plain', description: 'Plain', parameters: null };
    registerToolOnServer(mockServer as never, tool as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerTool as ReturnType<typeof vi.fn>).mock.calls[0][2];
    await callback({}, { signal: new AbortController().signal, requestId: 'req-auth-4' });

    const passedCtx = mockPipeline.callTool.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.request).toBe(ctx.request);
    expect(passedCtx.user).toBe(ctx.user);
    expect(passedCtx.authInfo).toBeUndefined();
  });
});

describe('registerResourceOnServer', () => {
  let mockServer: Record<string, unknown>;
  let mockPipeline: Record<string, ReturnType<typeof vi.fn>>;
  let ctx: McpExecutionContext;

  beforeEach(() => {
    mockServer = {
      resource: vi.fn().mockReturnValue({ remove: vi.fn() }),
      server: { setNotificationHandler: vi.fn(), setRequestHandler: vi.fn() },
    };
    mockPipeline = {
      readResource: vi.fn().mockResolvedValue({ contents: [] }),
    };
    ctx = {
      sessionId: 'test',
      transport: McpTransportType.SSE,
      reportProgress: vi.fn(),
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      metadata: {},
    };
  });

  it('returns an SDK handle with remove()', () => {
    const resource = { name: 'data', uri: 'data://data', mimeType: 'text/plain' };
    const handle = registerResourceOnServer(
      mockServer as never,
      resource as never,
      mockPipeline as never,
      ctx,
    );

    expect(handle).toBeDefined();
    expect(typeof handle.remove).toBe('function');
  });

  it('passes mimeType metadata when present', () => {
    const resource = { name: 'config', uri: 'data://config', mimeType: 'application/json' };
    registerResourceOnServer(mockServer as never, resource as never, mockPipeline as never, ctx);

    const resourceFn = mockServer.resource as ReturnType<typeof vi.fn>;
    const [, , metadata] = resourceFn.mock.calls[0];
    expect(metadata).toEqual({ mimeType: 'application/json' });
  });

  it('resource callback applies per-request auth from extra', async () => {
    const resource = { name: 'secure', uri: 'data://secure', mimeType: undefined };
    registerResourceOnServer(mockServer as never, resource as never, mockPipeline as never, ctx);

    const callback = (mockServer.resource as ReturnType<typeof vi.fn>).mock.calls[0][3];
    const authInfo = { token: 't', clientId: 'client-1', scopes: ['r'], extra: { sub: 'user-1' } };
    const requestInfo = { headers: { authorization: 'Bearer t' } };
    await callback(new URL('data://secure'), {
      signal: new AbortController().signal,
      requestId: 'req-r-auth',
      authInfo,
      requestInfo,
    });

    const passedCtx = mockPipeline.readResource.mock.calls[0][1] as McpExecutionContext;
    expect(passedCtx.authInfo).toBe(authInfo);
    expect(passedCtx.request).toBe(requestInfo);
    expect(passedCtx.user).toEqual({ id: 'user-1', scopes: ['r'] });
  });

  it('resource callback passes context through unchanged when extra has no auth', async () => {
    ctx.user = { id: 'session-user' };
    const resource = { name: 'plain', uri: 'data://plain', mimeType: undefined };
    registerResourceOnServer(mockServer as never, resource as never, mockPipeline as never, ctx);

    const callback = (mockServer.resource as ReturnType<typeof vi.fn>).mock.calls[0][3];
    await callback(new URL('data://plain'), {
      signal: new AbortController().signal,
      requestId: 'req-r-plain',
    });

    const passedCtx = mockPipeline.readResource.mock.calls[0][1] as McpExecutionContext;
    expect(passedCtx.user).toBe(ctx.user);
    expect(passedCtx.authInfo).toBeUndefined();
  });
});

describe('registerResourceTemplateOnServer', () => {
  let mockServer: Record<string, unknown>;
  let mockPipeline: Record<string, ReturnType<typeof vi.fn>>;
  let ctx: McpExecutionContext;

  beforeEach(() => {
    mockServer = {
      registerResource: vi.fn().mockReturnValue({ remove: vi.fn() }),
      server: { setNotificationHandler: vi.fn(), setRequestHandler: vi.fn() },
    };
    mockPipeline = {
      readResource: vi.fn().mockResolvedValue({ contents: [] }),
    };
    ctx = {
      sessionId: 'test',
      transport: McpTransportType.SSE,
      reportProgress: vi.fn(),
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      metadata: {},
    };
  });

  it('returns an SDK handle with remove()', () => {
    const template = {
      name: 'user',
      uriTemplate: 'data://users/{id}',
      mimeType: 'application/json',
    };
    const handle = registerResourceTemplateOnServer(
      mockServer as never,
      template as never,
      mockPipeline as never,
      ctx,
    );

    expect(handle).toBeDefined();
    expect(typeof handle.remove).toBe('function');
  });

  it('resource template callback passes signal through context', async () => {
    const template = {
      name: 'user',
      uriTemplate: 'data://users/{id}',
      mimeType: 'application/json',
    };
    registerResourceTemplateOnServer(
      mockServer as never,
      template as never,
      mockPipeline as never,
      ctx,
    );

    const registerResource = mockServer.registerResource as ReturnType<typeof vi.fn>;
    const callback = registerResource.mock.calls[0][3];
    const mockExtra = { signal: new AbortController().signal, requestId: 'req-t1' };
    await callback(new URL('data://users/1'), {}, mockExtra);

    const passedCtx = mockPipeline.readResource.mock.calls[0][1] as McpExecutionContext;
    expect(passedCtx.signal).toBeDefined();
    expect(passedCtx.signal?.aborted).toBe(false);
  });

  it('resource template callback applies per-request auth from extra', async () => {
    const template = { name: 'user', uriTemplate: 'data://users/{id}', mimeType: undefined };
    registerResourceTemplateOnServer(
      mockServer as never,
      template as never,
      mockPipeline as never,
      ctx,
    );

    const callback = (mockServer.registerResource as ReturnType<typeof vi.fn>).mock.calls[0][3];
    const authInfo = { token: 't', clientId: 'client-1', scopes: ['r'], extra: { sub: 'user-2' } };
    const requestInfo = { headers: { authorization: 'Bearer t' } };
    await callback(
      new URL('data://users/1'),
      {},
      { signal: new AbortController().signal, requestId: 'req-t-auth', authInfo, requestInfo },
    );

    const passedCtx = mockPipeline.readResource.mock.calls[0][1] as McpExecutionContext;
    expect(passedCtx.authInfo).toBe(authInfo);
    expect(passedCtx.request).toBe(requestInfo);
    expect(passedCtx.user).toEqual({ id: 'user-2', scopes: ['r'] });
  });
});

describe('registerPromptOnServer', () => {
  let mockServer: Record<string, unknown>;
  let mockPipeline: Record<string, ReturnType<typeof vi.fn>>;
  let ctx: McpExecutionContext;

  beforeEach(() => {
    mockServer = {
      registerPrompt: vi.fn().mockReturnValue({ remove: vi.fn() }),
      server: { setNotificationHandler: vi.fn(), setRequestHandler: vi.fn() },
    };
    mockPipeline = {
      getPrompt: vi.fn().mockResolvedValue({ messages: [] }),
    };
    ctx = {
      sessionId: 'test',
      transport: McpTransportType.SSE,
      reportProgress: vi.fn(),
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      metadata: {},
    };
  });

  it('returns an SDK handle with remove()', () => {
    const prompt = { name: 'greet', description: 'Greet', parameters: null };
    const handle = registerPromptOnServer(
      mockServer as never,
      prompt as never,
      mockPipeline as never,
      ctx,
    );

    expect(handle).toBeDefined();
    expect(typeof handle.remove).toBe('function');
  });

  it('passes description and argsSchema', () => {
    const schema = z.object({ name: z.string() });
    const prompt = { name: 'greet', description: 'Greet', parameters: schema };
    registerPromptOnServer(mockServer as never, prompt as never, mockPipeline as never, ctx);

    const registerPrompt = mockServer.registerPrompt as ReturnType<typeof vi.fn>;
    const [name, config] = registerPrompt.mock.calls[0];
    expect(name).toBe('greet');
    expect(config.description).toBe('Greet');
    expect(config.argsSchema).toBe(schema.shape);
  });

  it('prompt callback applies per-request auth from extra', async () => {
    const prompt = { name: 'secure', description: 'Secure', parameters: null };
    registerPromptOnServer(mockServer as never, prompt as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerPrompt as ReturnType<typeof vi.fn>).mock.calls[0][2];
    const authInfo = { token: 't', clientId: 'client-1', scopes: ['p'], extra: { sub: 'user-3' } };
    const requestInfo = { headers: { authorization: 'Bearer t' } };
    await callback(
      {},
      { signal: new AbortController().signal, requestId: 'req-p-auth', authInfo, requestInfo },
    );

    const passedCtx = mockPipeline.getPrompt.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.authInfo).toBe(authInfo);
    expect(passedCtx.request).toBe(requestInfo);
    expect(passedCtx.user).toEqual({ id: 'user-3', scopes: ['p'] });
  });

  it('prompt callback passes context through unchanged when extra has no auth', async () => {
    ctx.user = { id: 'session-user' };
    const prompt = { name: 'plain', description: 'Plain', parameters: null };
    registerPromptOnServer(mockServer as never, prompt as never, mockPipeline as never, ctx);

    const callback = (mockServer.registerPrompt as ReturnType<typeof vi.fn>).mock.calls[0][2];
    await callback({}, { signal: new AbortController().signal, requestId: 'req-p-plain' });

    const passedCtx = mockPipeline.getPrompt.mock.calls[0][2] as McpExecutionContext;
    expect(passedCtx.user).toBe(ctx.user);
    expect(passedCtx.authInfo).toBeUndefined();
  });
});
