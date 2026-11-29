import 'reflect-metadata';
import { McpTransportType } from '@nest-mcp/common';
import { McpContextFactory } from './context.factory';

describe('McpContextFactory', () => {
  let factory: McpContextFactory;

  beforeEach(() => {
    factory = new McpContextFactory();
  });

  it('creates context with sessionId, transport, metadata, and logger', () => {
    const ctx = factory.createContext({
      sessionId: 'sess-12345678-abcd',
      transport: McpTransportType.SSE,
    });

    expect(ctx.sessionId).toBe('sess-12345678-abcd');
    expect(ctx.transport).toBe(McpTransportType.SSE);
    expect(ctx.metadata).toEqual({});
    expect(ctx.log).toBeDefined();
    expect(typeof ctx.log.debug).toBe('function');
    expect(typeof ctx.log.info).toBe('function');
    expect(typeof ctx.log.warn).toBe('function');
    expect(typeof ctx.log.error).toBe('function');
  });

  it('includes user when provided', () => {
    const user = { id: 'user-1', roles: ['admin'] };
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
      user,
    });

    expect(ctx.user).toBe(user);
  });

  it('includes request when provided', () => {
    const request = { headers: { authorization: 'Bearer token' } };
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
      request,
    });

    expect(ctx.request).toBe(request);
  });

  it('includes signal when provided', () => {
    const controller = new AbortController();
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
      signal: controller.signal,
    });

    expect(ctx.signal).toBe(controller.signal);
  });

  it('uses noop reportProgress when no callback is provided', async () => {
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
    });

    await expect(ctx.reportProgress({ progress: 50, total: 100 })).resolves.toBeUndefined();
  });

  it('uses the provided progressCallback for reportProgress', async () => {
    const progressCallback = vi.fn().mockResolvedValue(undefined);
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
      progressCallback,
    });

    await ctx.reportProgress({ progress: 50, total: 100 });
    expect(progressCallback).toHaveBeenCalledWith({ progress: 50, total: 100 });
  });

  it('leaves user and request undefined when not provided', () => {
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STREAMABLE_HTTP,
    });

    expect(ctx.user).toBeUndefined();
    expect(ctx.request).toBeUndefined();
    expect(ctx.signal).toBeUndefined();
  });

  // --- notifyResourceUpdated ---

  it('wires notifyResourceUpdated when provided', async () => {
    const notify = vi.fn().mockResolvedValue(undefined);
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
      notifyResourceUpdated: notify,
    });

    expect(ctx.notifyResourceUpdated).toBeDefined();
    await ctx.notifyResourceUpdated?.('file:///a.txt');
    expect(notify).toHaveBeenCalledWith('file:///a.txt');
  });

  it('leaves notifyResourceUpdated undefined when not provided', () => {
    const ctx = factory.createContext({
      sessionId: 'sess-1',
      transport: McpTransportType.STDIO,
    });

    expect(ctx.notifyResourceUpdated).toBeUndefined();
  });

  // --- MCP Log Bridge ---

  // --- createMessage sampling ---

  describe('createMessage with mcpServer', () => {
    it('delegates to server.server.createMessage and returns structured result', async () => {
      const sdkResult = {
        role: 'assistant' as const,
        content: { type: 'text' as const, text: 'hello from LLM' },
        model: 'claude-3',
        stopReason: 'end_turn',
      };
      const mockInnerServer = {
        getClientCapabilities: vi.fn().mockReturnValue({ sampling: {} }),
        createMessage: vi.fn().mockResolvedValue(sdkResult),
      };
      const mockServer = {
        server: mockInnerServer,
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STREAMABLE_HTTP,
        mcpServer: mockServer as never,
      });

      expect(ctx.createMessage).toBeDefined();
      const result = await ctx.createMessage?.({
        messages: [{ role: 'user', content: { type: 'text', text: 'hi' } }],
        maxTokens: 100,
      });

      expect(mockInnerServer.createMessage).toHaveBeenCalled();
      expect(result).toEqual({
        role: 'assistant',
        content: { type: 'text', text: 'hello from LLM' },
        model: 'claude-3',
        stopReason: 'end_turn',
      });
    });

    it('throws when client does not support sampling', async () => {
      const mockInnerServer = {
        getClientCapabilities: vi.fn().mockReturnValue({}),
        createMessage: vi.fn(),
      };
      const mockServer = {
        server: mockInnerServer,
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STREAMABLE_HTTP,
        mcpServer: mockServer as never,
      });

      await expect(
        ctx.createMessage?.({
          messages: [{ role: 'user', content: { type: 'text', text: 'hi' } }],
          maxTokens: 100,
        }),
      ).rejects.toThrow('does not support sampling');
    });

    it('leaves createMessage undefined when mcpServer is not provided', () => {
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STDIO,
      });

      expect(ctx.createMessage).toBeUndefined();
      expect(ctx.listRoots).toBeUndefined();
    });

    function makeSamplingContext(samplingCapability: Record<string, unknown>, sdkResult: unknown) {
      const inner = {
        getClientCapabilities: vi.fn().mockReturnValue({ sampling: samplingCapability }),
        createMessage: vi.fn().mockResolvedValue(sdkResult),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STREAMABLE_HTTP,
        mcpServer: { server: inner, sendLoggingMessage: vi.fn() } as never,
      });
      return { ctx, inner };
    }

    it('forwards tools and toolChoice and returns tool-use content blocks', async () => {
      const toolUse = [
        { type: 'text', text: 'Checking the weather.' },
        { type: 'tool_use', id: 'call-1', name: 'get_weather', input: { city: 'Paris' } },
      ];
      const { ctx, inner } = makeSamplingContext(
        { tools: {} },
        { role: 'assistant', content: toolUse, model: 'm', stopReason: 'toolUse' },
      );
      const tools = [{ name: 'get_weather', inputSchema: { type: 'object' } }];

      const result = await ctx.createMessage?.({
        messages: [{ role: 'user', content: { type: 'text', text: 'Weather in Paris?' } }],
        maxTokens: 100,
        tools,
        toolChoice: { mode: 'auto' },
      });

      expect(inner.createMessage).toHaveBeenCalledWith(
        expect.objectContaining({ tools, toolChoice: { mode: 'auto' } }),
        undefined,
      );
      expect(result?.stopReason).toBe('toolUse');
      expect(result?.content).toEqual(toolUse);
    });

    it('accepts tool results in follow-up messages', async () => {
      const { ctx, inner } = makeSamplingContext(
        { tools: {} },
        { role: 'assistant', content: { type: 'text', text: 'Sunny.' }, model: 'm' },
      );

      await ctx.createMessage?.({
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id: 'call-1', name: 'get_weather', input: {} }],
          },
          {
            role: 'user',
            content: [
              {
                type: 'tool_result',
                toolUseId: 'call-1',
                content: [{ type: 'text', text: 'Sunny' }],
              },
            ],
          },
        ],
        maxTokens: 100,
        tools: [{ name: 'get_weather', inputSchema: { type: 'object' } }],
      });

      const sent = inner.createMessage.mock.calls[0]?.[0] as { messages: unknown[] };
      expect(sent.messages).toHaveLength(2);
    });

    it('omits thisServer/allServers context unless the client declares sampling.context', async () => {
      const params = {
        messages: [{ role: 'user' as const, content: { type: 'text' as const, text: 'hi' } }],
        maxTokens: 10,
        includeContext: 'thisServer' as const,
      };
      const sdkResult = { role: 'assistant', content: { type: 'text', text: 'ok' }, model: 'm' };

      const plain = makeSamplingContext({}, sdkResult);
      await plain.ctx.createMessage?.(params);
      expect(plain.inner.createMessage.mock.calls[0]?.[0]).not.toHaveProperty('includeContext');

      const withContext = makeSamplingContext({ context: {} }, sdkResult);
      await withContext.ctx.createMessage?.(params);
      expect(withContext.inner.createMessage.mock.calls[0]?.[0]).toMatchObject({
        includeContext: 'thisServer',
      });

      const none = makeSamplingContext({}, sdkResult);
      await none.ctx.createMessage?.({ ...params, includeContext: 'none' });
      expect(none.inner.createMessage.mock.calls[0]?.[0]).toMatchObject({ includeContext: 'none' });
    });
  });

  describe('listRoots with mcpServer', () => {
    it('returns the roots reported by the client', async () => {
      const roots = [{ uri: 'file:///workspace', name: 'Workspace' }];
      const inner = { listRoots: vi.fn().mockResolvedValue({ roots }) };
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STDIO,
        mcpServer: { server: inner, sendLoggingMessage: vi.fn() } as never,
      });

      await expect(ctx.listRoots?.()).resolves.toEqual(roots);
      expect(inner.listRoots).toHaveBeenCalledWith(undefined, {});
    });

    it('passes a caller-provided signal and propagates SDK errors', async () => {
      const inner = {
        listRoots: vi.fn().mockRejectedValue(new Error('Client does not support listing roots')),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STDIO,
        mcpServer: { server: inner, sendLoggingMessage: vi.fn() } as never,
      });
      const signal = new AbortController().signal;

      await expect(ctx.listRoots?.({ signal })).rejects.toThrow('does not support listing roots');
      expect(inner.listRoots).toHaveBeenCalledWith(undefined, { signal });
    });
  });

  describe('log bridge with mcpServer', () => {
    it('calls sendLoggingMessage on debug', () => {
      const mockServer = {
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.SSE,
        mcpServer: mockServer as never,
      });

      ctx.log.debug('test message');

      expect(mockServer.sendLoggingMessage).toHaveBeenCalledWith(
        {
          level: 'debug',
          logger: 'MCP:sess-abc',
          data: 'test message',
        },
        undefined,
      );
    });

    it('calls sendLoggingMessage on info', () => {
      const mockServer = {
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.SSE,
        mcpServer: mockServer as never,
      });

      ctx.log.info('info message');

      expect(mockServer.sendLoggingMessage).toHaveBeenCalledWith(
        {
          level: 'info',
          logger: 'MCP:sess-abc',
          data: 'info message',
        },
        undefined,
      );
    });

    it('maps warn to MCP warning level', () => {
      const mockServer = {
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.SSE,
        mcpServer: mockServer as never,
      });

      ctx.log.warn('warn message');

      expect(mockServer.sendLoggingMessage).toHaveBeenCalledWith(
        {
          level: 'warning',
          logger: 'MCP:sess-abc',
          data: 'warn message',
        },
        undefined,
      );
    });

    it('calls sendLoggingMessage on error', () => {
      const mockServer = {
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.SSE,
        mcpServer: mockServer as never,
      });

      ctx.log.error('error message');

      expect(mockServer.sendLoggingMessage).toHaveBeenCalledWith(
        {
          level: 'error',
          logger: 'MCP:sess-abc',
          data: 'error message',
        },
        undefined,
      );
    });

    it('includes data in sendLoggingMessage when provided', () => {
      const mockServer = {
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.SSE,
        mcpServer: mockServer as never,
      });

      ctx.log.info('with data', { key: 'value' });

      expect(mockServer.sendLoggingMessage).toHaveBeenCalledWith(
        {
          level: 'info',
          logger: 'MCP:sess-abc',
          data: { message: 'with data', key: 'value' },
        },
        undefined,
      );
    });

    it('passes the transport session id so logging/setLevel filtering applies', () => {
      const mockServer = {
        server: { transport: { sessionId: 'transport-sess-1' } },
        sendLoggingMessage: vi.fn().mockResolvedValue(undefined),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.STREAMABLE_HTTP,
        mcpServer: mockServer as never,
      });

      ctx.log.info('routed message');

      expect(mockServer.sendLoggingMessage).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'info' }),
        'transport-sess-1',
      );
    });

    it('swallows rejected sendLoggingMessage promise', () => {
      const mockServer = {
        sendLoggingMessage: vi.fn().mockRejectedValue(new Error('disconnected')),
      };
      const ctx = factory.createContext({
        sessionId: 'sess-abcd1234',
        transport: McpTransportType.SSE,
        mcpServer: mockServer as never,
      });

      // Should not throw
      expect(() => ctx.log.info('test')).not.toThrow();
    });

    it('does not call sendLoggingMessage when mcpServer is not provided', () => {
      const ctx = factory.createContext({
        sessionId: 'sess-1',
        transport: McpTransportType.STDIO,
      });

      // Should not throw, just writes to NestJS logger
      expect(() => ctx.log.debug('test')).not.toThrow();
      expect(() => ctx.log.info('test')).not.toThrow();
      expect(() => ctx.log.warn('test')).not.toThrow();
      expect(() => ctx.log.error('test')).not.toThrow();
    });
  });
});
