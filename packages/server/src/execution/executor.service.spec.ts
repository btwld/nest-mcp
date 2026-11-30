import 'reflect-metadata';
import { McpTransportType, ToolExecutionError, ValidationError } from '@nest-mcp/common';
import type { McpModuleOptions } from '@nest-mcp/common';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';
import { McpRegistryService } from '../discovery/registry.service';
import type {
  RegisteredPrompt,
  RegisteredResource,
  RegisteredResourceTemplate,
  RegisteredTool,
} from '../discovery/registry.service';
import { mockMcpContext } from '../testing/mock-context';
import { McpExceptionFilterRunner } from './exception-filter.runner';
import { McpExecutorService } from './executor.service';

const defaultOptions: McpModuleOptions = {
  name: 'test',
  version: '1.0.0',
  transport: McpTransportType.STDIO,
};

describe('McpExecutorService', () => {
  let registry: McpRegistryService;
  let executor: McpExecutorService;
  let ctx: ReturnType<typeof mockMcpContext>;

  beforeEach(() => {
    registry = new McpRegistryService();
    executor = new McpExecutorService(
      registry,
      new McpExceptionFilterRunner(new Reflector()),
      defaultOptions,
    );
    ctx = mockMcpContext();
  });

  // --- listTools ---

  describe('listTools', () => {
    it('formats tools with inputSchema from zodToJsonSchema', async () => {
      const schema = z.object({ name: z.string() });
      registry.registerTool({
        name: 'greet',
        description: 'Greet someone',
        methodName: 'greet',
        target: Object,
        instance: { greet: vi.fn() },
        parameters: schema,
      } as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items).toHaveLength(1);
      expect(result.items[0].name).toBe('greet');
      expect(result.items[0].description).toBe('Greet someone');
      expect(result.items[0].inputSchema).toEqual(
        expect.objectContaining({ type: 'object', properties: expect.any(Object) }),
      );
    });

    it('defaults to { type: "object" } when no parameters or inputSchema', async () => {
      registry.registerTool({
        name: 'noop',
        description: 'No params',
        methodName: 'noop',
        target: Object,
        instance: { noop: vi.fn() },
      } as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0].inputSchema).toEqual({ type: 'object' });
    });

    it('uses raw inputSchema when no Zod parameters are present', async () => {
      const rawInput = { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] };
      registry.registerTool({
        name: 'proxied',
        description: 'Gateway proxied tool',
        methodName: 'proxied',
        target: Object,
        instance: { proxied: vi.fn() },
        inputSchema: rawInput,
      } as unknown as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0].inputSchema).toEqual(rawInput);
    });

    it('includes outputSchema when present', async () => {
      const outputSchema = z.object({ result: z.string() });
      registry.registerTool({
        name: 'typed',
        description: 'Typed output',
        methodName: 'typed',
        target: Object,
        instance: { typed: vi.fn() },
        outputSchema,
      } as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0].outputSchema).toBeDefined();
    });

    it('includes rawOutputSchema when no Zod outputSchema is present', async () => {
      const rawOutput = {
        type: 'object',
        properties: { count: { type: 'number' } },
        required: ['count'],
      };
      registry.registerTool({
        name: 'proxied-output',
        description: 'Gateway proxied with output schema',
        methodName: 'proxied-output',
        target: Object,
        instance: { 'proxied-output': vi.fn() },
        rawOutputSchema: rawOutput,
      } as unknown as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0].outputSchema).toEqual(rawOutput);
    });

    it('includes annotations when present', async () => {
      registry.registerTool({
        name: 'annotated',
        description: 'Has annotations',
        methodName: 'annotated',
        target: Object,
        instance: { annotated: vi.fn() },
        annotations: { readOnlyHint: true },
      } as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0].annotations).toEqual({ readOnlyHint: true });
    });

    it('omits outputSchema and annotations when not present', async () => {
      registry.registerTool({
        name: 'plain',
        description: 'Plain tool',
        methodName: 'plain',
        target: Object,
        instance: { plain: vi.fn() },
      } as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0]).not.toHaveProperty('outputSchema');
      expect(result.items[0]).not.toHaveProperty('annotations');
    });

    it('returns PaginatedResult with no nextCursor for small lists', async () => {
      registry.registerTool({
        name: 'a',
        description: 'A',
        methodName: 'a',
        target: Object,
        instance: { a: vi.fn() },
      } as RegisteredTool);

      const result = await executor.listTools();
      expect(result.nextCursor).toBeUndefined();
    });

    it('includes title, icons, execution, and _meta when present', async () => {
      registry.registerTool({
        name: 'rich',
        description: 'Rich tool',
        methodName: 'rich',
        target: Object,
        instance: { rich: vi.fn() },
        title: 'Rich Tool',
        icons: { light: 'icon-light.png', dark: 'icon-dark.png' },
        execution: { timeout: 5000 },
        _meta: { category: 'advanced' },
      } as unknown as RegisteredTool);

      const result = await executor.listTools();
      expect(result.items[0].title).toBe('Rich Tool');
      expect(result.items[0].icons).toEqual({ light: 'icon-light.png', dark: 'icon-dark.png' });
      expect(result.items[0].execution).toEqual({ timeout: 5000 });
      expect(result.items[0]._meta).toEqual({ category: 'advanced' });
    });
  });

  // --- callTool ---

  describe('callTool', () => {
    it('calls handler with validated args and ctx', async () => {
      const handler = vi.fn().mockResolvedValue('hello');
      const schema = z.object({ name: z.string() });
      registry.registerTool({
        name: 'greet',
        description: 'Greet',
        methodName: 'greet',
        target: Object,
        instance: { greet: handler },
        parameters: schema,
      } as RegisteredTool);

      const result = await executor.callTool('greet', { name: 'world' }, ctx);
      expect(handler).toHaveBeenCalledWith({ name: 'world' }, ctx);
      expect(result).toEqual({ content: [{ type: 'text', text: 'hello' }] });
    });

    it('throws ToolExecutionError when tool not found', async () => {
      await expect(executor.callTool('missing', {}, ctx)).rejects.toThrow(ToolExecutionError);
      await expect(executor.callTool('missing', {}, ctx)).rejects.toThrow(
        "Tool 'missing' not found",
      );
    });

    it('returns isError tool result for invalid input (per MCP spec)', async () => {
      const schema = z.object({ count: z.number() });
      const handler = vi.fn();
      registry.registerTool({
        name: 'count',
        description: 'Count',
        methodName: 'count',
        target: Object,
        instance: { count: handler },
        parameters: schema,
      } as RegisteredTool);

      const result = await executor.callTool('count', { count: 'not-a-number' }, ctx);
      expect(result.isError).toBe(true);
      expect(result.content[0]).toMatchObject({ type: 'text' });
      expect((result.content[0] as { text: string }).text).toContain('Invalid parameters');
      expect((result.content[0] as { text: string }).text).toContain('[count]');
      expect(handler).not.toHaveBeenCalled();
    });

    it('passes parsed/coerced args to handler', async () => {
      const handler = vi.fn().mockResolvedValue('ok');
      const schema = z.object({ name: z.string().default('anon') });
      registry.registerTool({
        name: 'test',
        description: 'Test',
        methodName: 'test',
        target: Object,
        instance: { test: handler },
        parameters: schema,
      } as RegisteredTool);

      await executor.callTool('test', {}, ctx);
      expect(handler).toHaveBeenCalledWith({ name: 'anon' }, ctx);
    });

    it('wraps generic errors in ToolExecutionError', async () => {
      const handler = vi.fn().mockRejectedValue(new Error('boom'));
      registry.registerTool({
        name: 'fail',
        description: 'Fail',
        methodName: 'fail',
        target: Object,
        instance: { fail: handler },
      } as RegisteredTool);

      await expect(executor.callTool('fail', {}, ctx)).rejects.toThrow(ToolExecutionError);
      await expect(executor.callTool('fail', {}, ctx)).rejects.toThrow('boom');
    });

    it('re-throws ToolExecutionError without wrapping', async () => {
      const original = new ToolExecutionError('fail', 'already wrapped');
      const handler = vi.fn().mockRejectedValue(original);
      registry.registerTool({
        name: 'fail',
        description: 'Fail',
        methodName: 'fail',
        target: Object,
        instance: { fail: handler },
      } as RegisteredTool);

      await expect(executor.callTool('fail', {}, ctx)).rejects.toBe(original);
    });

    it('re-throws ValidationError without wrapping', async () => {
      const original = new ValidationError('bad input', []);
      const handler = vi.fn().mockRejectedValue(original);
      registry.registerTool({
        name: 'fail',
        description: 'Fail',
        methodName: 'fail',
        target: Object,
        instance: { fail: handler },
      } as RegisteredTool);

      await expect(executor.callTool('fail', {}, ctx)).rejects.toBe(original);
    });

    it('wraps non-Error throws in ToolExecutionError', async () => {
      const handler = vi.fn().mockRejectedValue('string error');
      registry.registerTool({
        name: 'fail',
        description: 'Fail',
        methodName: 'fail',
        target: Object,
        instance: { fail: handler },
      } as RegisteredTool);

      await expect(executor.callTool('fail', {}, ctx)).rejects.toThrow(ToolExecutionError);
    });
  });

  // --- outputSchema / structuredContent ---

  describe('outputSchema', () => {
    it('attaches structuredContent from a plain-object handler return', async () => {
      const outputSchema = z.object({ count: z.number(), label: z.string() });
      registry.registerTool({
        name: 'metric',
        description: 'metric',
        methodName: 'metric',
        target: Object,
        instance: { metric: vi.fn().mockResolvedValue({ count: 5, label: 'ok' }) },
        outputSchema,
      } as RegisteredTool);

      const result = await executor.callTool('metric', {}, ctx);
      expect(result.structuredContent).toEqual({ count: 5, label: 'ok' });
    });

    it('uses validated data (with defaults) for structuredContent', async () => {
      const outputSchema = z.object({
        count: z.number(),
        label: z.string().default('default'),
      });
      registry.registerTool({
        name: 'metric',
        description: 'metric',
        methodName: 'metric',
        target: Object,
        instance: { metric: vi.fn().mockResolvedValue({ count: 5 }) },
        outputSchema,
      } as RegisteredTool);

      const result = await executor.callTool('metric', {}, ctx);
      expect(result.structuredContent).toEqual({ count: 5, label: 'default' });
    });

    it('throws ToolExecutionError when handler output fails outputSchema', async () => {
      const outputSchema = z.object({ count: z.number() });
      registry.registerTool({
        name: 'metric',
        description: 'metric',
        methodName: 'metric',
        target: Object,
        instance: { metric: vi.fn().mockResolvedValue({ count: 'not-a-number' }) },
        outputSchema,
      } as RegisteredTool);

      await expect(executor.callTool('metric', {}, ctx)).rejects.toThrow(
        /outputSchema validation failed/,
      );
    });

    it('skips structuredContent when handler returns a content-shaped result', async () => {
      const outputSchema = z.object({ count: z.number() });
      registry.registerTool({
        name: 'metric',
        description: 'metric',
        methodName: 'metric',
        target: Object,
        instance: {
          metric: vi.fn().mockResolvedValue({ content: [{ type: 'text', text: 'pre-formed' }] }),
        },
        outputSchema,
      } as RegisteredTool);

      const result = await executor.callTool('metric', {}, ctx);
      expect(result.content).toEqual([{ type: 'text', text: 'pre-formed' }]);
      expect(result.structuredContent).toBeUndefined();
    });

    it('does not run outputSchema when isError is true', async () => {
      const outputSchema = z.object({ count: z.number() });
      registry.registerTool({
        name: 'metric',
        description: 'metric',
        methodName: 'metric',
        target: Object,
        instance: {
          metric: vi.fn().mockResolvedValue({
            content: [{ type: 'text', text: 'oops' }],
            isError: true,
          }),
        },
        outputSchema,
      } as RegisteredTool);

      const result = await executor.callTool('metric', {}, ctx);
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toBeUndefined();
    });
  });

  // --- normalizeToolResult (via callTool) ---

  describe('normalizeToolResult', () => {
    function registerSimpleTool(returnValue: unknown) {
      const handler = vi.fn().mockResolvedValue(returnValue);
      registry.registerTool({
        name: 'test',
        description: 'Test',
        methodName: 'test',
        target: Object,
        instance: { test: handler },
      } as RegisteredTool);
    }

    it('returns empty text for null', async () => {
      registerSimpleTool(null);
      const result = await executor.callTool('test', {}, ctx);
      expect(result).toEqual({ content: [{ type: 'text', text: '' }] });
    });

    it('returns empty text for undefined', async () => {
      registerSimpleTool(undefined);
      const result = await executor.callTool('test', {}, ctx);
      expect(result).toEqual({ content: [{ type: 'text', text: '' }] });
    });

    it('wraps string in text content', async () => {
      registerSimpleTool('hello');
      const result = await executor.callTool('test', {}, ctx);
      expect(result).toEqual({ content: [{ type: 'text', text: 'hello' }] });
    });

    it('passes through object with content property', async () => {
      const toolResult = { content: [{ type: 'text', text: 'direct' }] };
      registerSimpleTool(toolResult);
      const result = await executor.callTool('test', {}, ctx);
      expect(result).toBe(toolResult);
    });

    it('serializes plain objects to JSON text', async () => {
      registerSimpleTool({ foo: 'bar' });
      const result = await executor.callTool('test', {}, ctx);
      expect(result).toEqual({ content: [{ type: 'text', text: '{"foo":"bar"}' }] });
    });
  });

  // --- listResources ---

  describe('listResources', () => {
    it('includes size and annotations when declared, and omits them otherwise', async () => {
      const annotations = {
        audience: ['assistant' as const],
        priority: 0.5,
        lastModified: '2026-01-12T15:00:58Z',
      };
      registry.registerResource({
        uri: 'file:///big.bin',
        name: 'big',
        size: 1024,
        annotations,
        methodName: 'read',
        target: Object,
        instance: { read: vi.fn() },
      } as RegisteredResource);
      registry.registerResource({
        uri: 'file:///plain.txt',
        name: 'plain',
        methodName: 'read',
        target: Object,
        instance: { read: vi.fn() },
      } as RegisteredResource);

      const { items } = await executor.listResources();
      const big = items.find((item) => item.uri === 'file:///big.bin');
      const plain = items.find((item) => item.uri === 'file:///plain.txt');

      expect(big).toMatchObject({ size: 1024, annotations });
      expect(plain).not.toHaveProperty('size');
      expect(plain).not.toHaveProperty('annotations');
    });

    it('keeps a size of zero', async () => {
      registry.registerResource({
        uri: 'file:///empty',
        name: 'empty',
        size: 0,
        methodName: 'read',
        target: Object,
        instance: { read: vi.fn() },
      } as RegisteredResource);

      const { items } = await executor.listResources();
      expect(items[0]).toMatchObject({ size: 0 });
    });

    it('formats resources with required and optional fields', async () => {
      registry.registerResource({
        uri: 'file:///config.json',
        name: 'config',
        description: 'App config',
        mimeType: 'application/json',
        methodName: 'getConfig',
        target: Object,
        instance: { getConfig: vi.fn() },
      } as RegisteredResource);

      const result = await executor.listResources();
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          uri: 'file:///config.json',
          name: 'config',
          description: 'App config',
          mimeType: 'application/json',
        }),
      );
    });

    it('omits description and mimeType when not present', async () => {
      registry.registerResource({
        uri: 'file:///bare.txt',
        name: 'bare',
        methodName: 'get',
        target: Object,
        instance: { get: vi.fn() },
      } as RegisteredResource);

      const result = await executor.listResources();
      expect(result.items[0]).not.toHaveProperty('description');
      expect(result.items[0]).not.toHaveProperty('mimeType');
    });

    it('returns PaginatedResult with no nextCursor for small lists', async () => {
      const result = await executor.listResources();
      expect(result.nextCursor).toBeUndefined();
    });

    it('includes title, icons, and _meta when present', async () => {
      registry.registerResource({
        uri: 'file:///rich.json',
        name: 'rich',
        methodName: 'get',
        target: Object,
        instance: { get: vi.fn() },
        title: 'Rich Resource',
        icons: { light: 'res-light.png' },
        _meta: { version: 2 },
      } as unknown as RegisteredResource);

      const result = await executor.listResources();
      expect(result.items[0].title).toBe('Rich Resource');
      expect(result.items[0].icons).toEqual({ light: 'res-light.png' });
      expect(result.items[0]._meta).toEqual({ version: 2 });
    });
  });

  // --- listResourceTemplates ---

  describe('listResourceTemplates annotations', () => {
    it('includes annotations when declared', async () => {
      const annotations = { audience: ['user' as const] };
      registry.registerResourceTemplate({
        uriTemplate: 'file:///logs/{day}',
        name: 'logs',
        annotations,
        methodName: 'read',
        target: Object,
        instance: { read: vi.fn() },
      } as RegisteredResourceTemplate);

      const { items } = await executor.listResourceTemplates();
      expect(items[0]).toMatchObject({ uriTemplate: 'file:///logs/{day}', annotations });
    });
  });

  describe('listResourceTemplates', () => {
    it('formats resource templates with required and optional fields', async () => {
      registry.registerResourceTemplate({
        uriTemplate: 'file:///users/{userId}',
        name: 'user',
        description: 'User resource',
        mimeType: 'application/json',
        methodName: 'getUser',
        target: Object,
        instance: { getUser: vi.fn() },
      } as RegisteredResourceTemplate);

      const result = await executor.listResourceTemplates();
      expect(result.items).toHaveLength(1);
      expect(result.items[0]).toEqual(
        expect.objectContaining({
          uriTemplate: 'file:///users/{userId}',
          name: 'user',
          description: 'User resource',
          mimeType: 'application/json',
        }),
      );
    });

    it('omits description and mimeType when not present', async () => {
      registry.registerResourceTemplate({
        uriTemplate: 'file:///docs/{name}',
        name: 'doc',
        methodName: 'getDoc',
        target: Object,
        instance: { getDoc: vi.fn() },
      } as RegisteredResourceTemplate);

      const result = await executor.listResourceTemplates();
      expect(result.items[0]).not.toHaveProperty('description');
      expect(result.items[0]).not.toHaveProperty('mimeType');
    });

    it('returns PaginatedResult with no nextCursor for small lists', async () => {
      const result = await executor.listResourceTemplates();
      expect(result.nextCursor).toBeUndefined();
    });

    it('includes title, icons, and _meta when present', async () => {
      registry.registerResourceTemplate({
        uriTemplate: 'file:///rich/{id}',
        name: 'rich-template',
        methodName: 'get',
        target: Object,
        instance: { get: vi.fn() },
        title: 'Rich Template',
        icons: { light: 'tmpl-light.png' },
        _meta: { owner: 'system' },
      } as unknown as RegisteredResourceTemplate);

      const result = await executor.listResourceTemplates();
      expect(result.items[0].title).toBe('Rich Template');
      expect(result.items[0].icons).toEqual({ light: 'tmpl-light.png' });
      expect(result.items[0]._meta).toEqual({ owner: 'system' });
    });
  });

  // --- readResource ---

  describe('readResource', () => {
    it('reads an exact-match resource', async () => {
      const handler = vi.fn().mockResolvedValue('config data');
      registry.registerResource({
        uri: 'file:///config.json',
        name: 'config',
        methodName: 'getConfig',
        target: Object,
        instance: { getConfig: handler },
      } as RegisteredResource);

      const result = await executor.readResource('file:///config.json', ctx);
      expect(handler).toHaveBeenCalledWith(expect.any(URL), ctx);
      expect(result).toEqual({ contents: [{ uri: 'file:///config.json', text: 'config data' }] });
    });

    it('reads a template-match resource', async () => {
      const handler = vi.fn().mockResolvedValue('user data');
      registry.resourceTemplates.set('file:///users/{userId}', {
        uriTemplate: 'file:///users/{userId}',
        name: 'user',
        methodName: 'getUser',
        target: Object,
        instance: { getUser: handler },
      } as RegisteredResourceTemplate);

      const result = await executor.readResource('file:///users/42', ctx);
      expect(handler).toHaveBeenCalledWith(
        expect.any(URL),
        expect.objectContaining({ userId: '42' }),
        ctx,
      );
      expect(result).toEqual({ contents: [{ uri: 'file:///users/42', text: 'user data' }] });
    });

    it('reports a missing resource as Invalid params with the uri', async () => {
      await expect(executor.readResource('file:///missing', ctx)).rejects.toMatchObject({
        message: 'Resource not found: file:///missing',
        code: -32602,
        data: { uri: 'file:///missing' },
      });
    });

    it('refuses a resource whose URI is not a valid URL, without calling its handler', async () => {
      const handler = vi.fn();
      registry.registerResource({
        uri: 'back_office://profile://me',
        name: 'profile',
        methodName: 'getProfile',
        target: Object,
        instance: { getProfile: handler },
      } as RegisteredResource);
      registry.resourceTemplates.set('users/{userId}', {
        uriTemplate: 'users/{userId}',
        name: 'user',
        methodName: 'getUser',
        target: Object,
        instance: { getUser: handler },
      } as RegisteredResourceTemplate);

      await expect(executor.readResource('back_office://profile://me', ctx)).rejects.toMatchObject({
        message: 'Resource "back_office://profile://me" cannot be read: its URI is not a valid URL',
        code: -32602,
        data: { uri: 'back_office://profile://me' },
      });
      await expect(executor.readResource('users/42', ctx)).rejects.toMatchObject({
        message: 'Resource "users/42" cannot be read: its URI is not a valid URL',
        code: -32602,
      });
      expect(handler).not.toHaveBeenCalled();
    });

    it('passes through result with contents property', async () => {
      const directResult = { contents: [{ uri: 'file:///x', text: 'raw' }] };
      const handler = vi.fn().mockResolvedValue(directResult);
      registry.registerResource({
        uri: 'file:///x',
        name: 'x',
        methodName: 'getX',
        target: Object,
        instance: { getX: handler },
      } as RegisteredResource);

      const result = await executor.readResource('file:///x', ctx);
      expect(result).toBe(directResult);
    });

    it('returns binary results as a base64 blob with the declared mime type', async () => {
      registry.registerResource({
        uri: 'file:///logo.png',
        name: 'logo',
        mimeType: 'image/png',
        methodName: 'getLogo',
        target: Object,
        instance: { getLogo: vi.fn().mockResolvedValue(Buffer.from([0x89, 0x50, 0x4e, 0x47])) },
      } as RegisteredResource);

      const result = await executor.readResource('file:///logo.png', ctx);
      expect(result).toEqual({
        contents: [{ uri: 'file:///logo.png', mimeType: 'image/png', blob: 'iVBORw==' }],
      });
    });

    it('attaches the declared mime type to text results', async () => {
      registry.registerResource({
        uri: 'file:///notes.md',
        name: 'notes',
        mimeType: 'text/markdown',
        methodName: 'getNotes',
        target: Object,
        instance: { getNotes: vi.fn().mockResolvedValue('# Notes') },
      } as RegisteredResource);

      const result = await executor.readResource('file:///notes.md', ctx);
      expect(result).toEqual({
        contents: [{ uri: 'file:///notes.md', mimeType: 'text/markdown', text: '# Notes' }],
      });
    });

    it('uses the variables matched by the SDK for templates the built-in matcher cannot parse', async () => {
      const handler = vi.fn().mockResolvedValue('file body');
      registry.resourceTemplates.set('repo://files/{+path}', {
        uriTemplate: 'repo://files/{+path}',
        name: 'repo-file',
        methodName: 'read',
        target: Object,
        instance: { read: handler },
      } as RegisteredResourceTemplate);

      const result = await executor.readResource('repo://files/src/main.ts', ctx, {
        uriTemplate: 'repo://files/{+path}',
        variables: { path: 'src/main.ts', tags: ['a', 'b'] },
      });

      expect(handler).toHaveBeenCalledWith(
        expect.any(URL),
        { path: 'src/main.ts', tags: 'a,b' },
        ctx,
      );
      expect(result.contents[0]?.text).toBe('file body');
    });

    it('prefers the built-in matcher, and ignores an SDK match for another template', async () => {
      const handler = vi.fn().mockResolvedValue('user data');
      registry.resourceTemplates.set('file:///users/{userId}', {
        uriTemplate: 'file:///users/{userId}',
        name: 'user',
        methodName: 'getUser',
        target: Object,
        instance: { getUser: handler },
      } as RegisteredResourceTemplate);

      await executor.readResource('file:///users/42', ctx, {
        uriTemplate: 'file:///users/{userId}',
        variables: { userId: 'from-sdk' },
      });
      expect(handler).toHaveBeenCalledWith(expect.any(URL), { userId: '42' }, ctx);

      await expect(
        executor.readResource('other://thing', ctx, {
          uriTemplate: 'other://{+rest}',
          variables: { rest: 'thing' },
        }),
      ).rejects.toMatchObject({ code: -32602 });
    });

    it('serializes non-string/non-contents results to JSON', async () => {
      const handler = vi.fn().mockResolvedValue({ key: 'value' });
      registry.registerResource({
        uri: 'file:///data',
        name: 'data',
        methodName: 'getData',
        target: Object,
        instance: { getData: handler },
      } as RegisteredResource);

      const result = await executor.readResource('file:///data', ctx);
      expect(result).toEqual({
        contents: [{ uri: 'file:///data', text: '{"key":"value"}' }],
      });
    });
  });

  // --- listPrompts ---

  describe('listPrompts', () => {
    it('formats prompts with arguments from extractZodDescriptions', async () => {
      const schema = z.object({
        name: z.string().describe('The name'),
      });
      registry.registerPrompt({
        name: 'greet',
        description: 'Greeting prompt',
        methodName: 'greet',
        target: Object,
        instance: { greet: vi.fn() },
        parameters: schema,
      } as RegisteredPrompt);

      const result = await executor.listPrompts();
      expect(result.items).toHaveLength(1);
      expect(result.items[0].name).toBe('greet');
      expect(result.items[0].description).toBe('Greeting prompt');
      expect(result.items[0].arguments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'name', description: 'The name', required: true }),
        ]),
      );
    });

    it('omits arguments when no parameters', async () => {
      registry.registerPrompt({
        name: 'simple',
        description: 'Simple',
        methodName: 'simple',
        target: Object,
        instance: { simple: vi.fn() },
      } as RegisteredPrompt);

      const result = await executor.listPrompts();
      expect(result.items[0]).not.toHaveProperty('arguments');
    });

    it('returns PaginatedResult with no nextCursor for small lists', async () => {
      registry.registerPrompt({
        name: 'p1',
        description: 'Prompt 1',
        methodName: 'p1',
        target: Object,
        instance: { p1: vi.fn() },
      } as RegisteredPrompt);

      const result = await executor.listPrompts();
      expect(result).toHaveProperty('items');
      expect(result).toHaveProperty('nextCursor', undefined);
    });

    it('includes title, icons, and _meta when present', async () => {
      registry.registerPrompt({
        name: 'rich-prompt',
        description: 'Rich',
        methodName: 'rich',
        target: Object,
        instance: { rich: vi.fn() },
        title: 'Rich Prompt',
        icons: { light: 'prompt-light.png' },
        _meta: { tier: 'premium' },
      } as unknown as RegisteredPrompt);

      const result = await executor.listPrompts();
      expect(result.items[0].title).toBe('Rich Prompt');
      expect(result.items[0].icons).toEqual({ light: 'prompt-light.png' });
      expect(result.items[0]._meta).toEqual({ tier: 'premium' });
    });
  });

  // --- getPrompt ---

  describe('getPrompt', () => {
    it('calls handler and returns result with messages', async () => {
      const messages = [{ role: 'user', content: { type: 'text', text: 'Hi' } }];
      const handler = vi.fn().mockResolvedValue({ messages });
      registry.registerPrompt({
        name: 'greet',
        description: 'Greeting',
        methodName: 'greet',
        target: Object,
        instance: { greet: handler },
      } as RegisteredPrompt);

      const result = await executor.getPrompt('greet', {}, ctx);
      expect(handler).toHaveBeenCalledWith({}, ctx);
      expect(result).toEqual({ messages });
    });

    it('validates args when parameters schema exists', async () => {
      const schema = z.object({ name: z.string() });
      registry.registerPrompt({
        name: 'greet',
        description: 'Greeting',
        methodName: 'greet',
        target: Object,
        instance: { greet: vi.fn() },
        parameters: schema,
      } as RegisteredPrompt);

      // biome-ignore lint/suspicious/noExplicitAny: intentionally passing wrong type for validation test
      await expect(executor.getPrompt('greet', { name: 123 as any }, ctx)).rejects.toThrow(
        ValidationError,
      );
    });

    it('throws when prompt not found', async () => {
      await expect(executor.getPrompt('missing', {}, ctx)).rejects.toThrow(ToolExecutionError);
      await expect(executor.getPrompt('missing', {}, ctx)).rejects.toThrow(
        "Prompt 'missing' not found",
      );
    });

    it('throws when handler does not return messages', async () => {
      const handler = vi.fn().mockResolvedValue({ text: 'no messages' });
      registry.registerPrompt({
        name: 'bad',
        description: 'Bad prompt',
        methodName: 'bad',
        target: Object,
        instance: { bad: handler },
      } as RegisteredPrompt);

      await expect(executor.getPrompt('bad', {}, ctx)).rejects.toThrow(
        'Prompt handler must return { messages: [...] }',
      );
    });
  });

  // --- complete ---

  describe('complete', () => {
    it('calls custom handler when one is registered', async () => {
      const handler = vi.fn().mockResolvedValue({ values: ['ts', 'js'] });
      // Manually set up a completion handler via private map
      (registry as unknown as { completionHandlers: Map<string, unknown> }).completionHandlers.set(
        'prompt::code_review',
        {
          refType: 'ref/prompt',
          refName: 'code_review',
          methodName: 'complete',
          instance: { complete: handler },
        },
      );

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'code_review' },
        argument: { name: 'language', value: 'ty' },
      });

      expect(handler).toHaveBeenCalledWith('language', 'ty', undefined);
      expect(result.values).toEqual(['ts', 'js']);
    });

    it('falls back to default prompt completion with enum values', async () => {
      const schema = z.object({
        language: z.enum(['typescript', 'javascript', 'python', 'ruby']),
      });
      registry.registerPrompt({
        name: 'review',
        description: 'Review',
        methodName: 'review',
        target: Object,
        instance: { review: vi.fn() },
        parameters: schema,
      } as RegisteredPrompt);

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'review' },
        argument: { name: 'language', value: 'type' },
      });

      expect(result.values).toEqual(['typescript']);
    });

    it('returns empty for non-enum prompt fields', async () => {
      const schema = z.object({ name: z.string() });
      registry.registerPrompt({
        name: 'greet',
        description: 'Greet',
        methodName: 'greet',
        target: Object,
        instance: { greet: vi.fn() },
        parameters: schema,
      } as RegisteredPrompt);

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'greet' },
        argument: { name: 'name', value: 'Jo' },
      });

      expect(result.values).toEqual([]);
    });

    it('rejects completion for an unknown prompt with Invalid params', async () => {
      await expect(
        executor.complete({
          ref: { type: 'ref/prompt', name: 'nonexistent' },
          argument: { name: 'arg', value: 'val' },
        }),
      ).rejects.toMatchObject({ code: -32602 });
    });

    it('returns empty for resource completion without custom handler', async () => {
      registry.registerResourceTemplate({
        uriTemplate: 'file:///{path}',
        name: 'files',
        description: 'Files',
        methodName: 'read',
        target: Object,
        instance: {},
      } as RegisteredResourceTemplate);

      const result = await executor.complete({
        ref: { type: 'ref/resource', uri: 'file:///{path}' },
        argument: { name: 'path', value: '/sr' },
      });

      expect(result.values).toEqual([]);
    });

    it('rejects completion for an unknown resource template with Invalid params', async () => {
      await expect(
        executor.complete({
          ref: { type: 'ref/resource', uri: 'missing:///{id}' },
          argument: { name: 'id', value: '' },
        }),
      ).rejects.toMatchObject({ code: -32602 });
    });

    it('caps values at 100 and sets hasMore', async () => {
      const manyValues = Array.from({ length: 150 }, (_, i) => `val${i}`);
      const handler = vi.fn().mockResolvedValue({ values: manyValues });
      (registry as unknown as { completionHandlers: Map<string, unknown> }).completionHandlers.set(
        'prompt::big',
        {
          refType: 'ref/prompt',
          refName: 'big',
          methodName: 'complete',
          instance: { complete: handler },
        },
      );

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'big' },
        argument: { name: 'arg', value: '' },
      });

      expect(result.values).toHaveLength(100);
      expect(result.hasMore).toBe(true);
      expect(result.total).toBe(150);
    });

    it('normalizes non-object result to empty', async () => {
      const handler = vi.fn().mockResolvedValue('bad');
      (registry as unknown as { completionHandlers: Map<string, unknown> }).completionHandlers.set(
        'prompt::bad',
        {
          refType: 'ref/prompt',
          refName: 'bad',
          methodName: 'complete',
          instance: { complete: handler },
        },
      );

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'bad' },
        argument: { name: 'arg', value: '' },
      });

      expect(result.values).toEqual([]);
    });

    it('returns empty for unknown ref type', async () => {
      const result = await executor.complete({
        ref: { type: 'ref/unknown' as 'ref/prompt', name: 'whatever' },
        argument: { name: 'arg', value: 'val' },
      });

      expect(result.values).toEqual([]);
    });

    it('sets hasMore when handler returns hasMore: true (no truncation)', async () => {
      const handler = vi.fn().mockResolvedValue({ values: ['a', 'b'], hasMore: true });
      (registry as unknown as { completionHandlers: Map<string, unknown> }).completionHandlers.set(
        'prompt::paged',
        {
          refType: 'ref/prompt',
          refName: 'paged',
          methodName: 'complete',
          instance: { complete: handler },
        },
      );

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'paged' },
        argument: { name: 'arg', value: '' },
      });

      expect(result.values).toEqual(['a', 'b']);
      expect(result.hasMore).toBe(true);
    });

    it('uses explicit total from handler when no truncation occurs', async () => {
      const handler = vi.fn().mockResolvedValue({ values: ['x'], total: 42 });
      (registry as unknown as { completionHandlers: Map<string, unknown> }).completionHandlers.set(
        'prompt::totaled',
        {
          refType: 'ref/prompt',
          refName: 'totaled',
          methodName: 'complete',
          instance: { complete: handler },
        },
      );

      const result = await executor.complete({
        ref: { type: 'ref/prompt', name: 'totaled' },
        argument: { name: 'arg', value: '' },
      });

      expect(result.values).toEqual(['x']);
      expect(result.total).toBe(42);
    });
  });

  // --- configurable page size ---

  describe('pagination configuration', () => {
    it('uses custom page size from options', async () => {
      const customRegistry = new McpRegistryService();
      const customExecutor = new McpExecutorService(
        customRegistry,
        new McpExceptionFilterRunner(new Reflector()),
        {
          ...defaultOptions,
          pagination: { defaultPageSize: 2 },
        },
      );

      for (let i = 0; i < 5; i++) {
        customRegistry.registerTool({
          name: `tool${i}`,
          description: `Tool ${i}`,
          methodName: `tool${i}`,
          target: Object,
          instance: { [`tool${i}`]: vi.fn() },
        } as RegisteredTool);
      }

      const first = await customExecutor.listTools();
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).toBeDefined();

      const second = await customExecutor.listTools(first.nextCursor);
      expect(second.items).toHaveLength(2);
      expect(second.nextCursor).toBeDefined();

      const third = await customExecutor.listTools(second.nextCursor);
      expect(third.items).toHaveLength(1);
      expect(third.nextCursor).toBeUndefined();
    });
  });

  // --- request-scoped provider resolution ---

  describe('scoped provider resolution', () => {
    class ScopedTool {
      greet(args: Record<string, unknown>) {
        return `hello ${args.name}`;
      }
    }

    function makeScopedExecutor(moduleRef?: {
      resolve: ReturnType<typeof vi.fn>;
      registerRequestByContextId: ReturnType<typeof vi.fn>;
    }) {
      const exec = new McpExecutorService(
        registry,
        new McpExceptionFilterRunner(new Reflector()),
        defaultOptions,
        moduleRef as unknown as import('@nestjs/core').ModuleRef,
      );
      registry.registerTool({
        name: 'scoped-greet',
        description: 'Scoped tool',
        methodName: 'greet',
        target: ScopedTool,
        scopedTarget: ScopedTool,
      } as RegisteredTool);
      return exec;
    }

    it('resolves a fresh instance per call via ModuleRef', async () => {
      const moduleRef = {
        resolve: vi.fn(async () => new ScopedTool()),
        registerRequestByContextId: vi.fn(),
      };
      const exec = makeScopedExecutor(moduleRef);

      const result = await exec.callTool('scoped-greet', { name: 'ada' }, ctx);
      expect(result.content).toEqual([{ type: 'text', text: 'hello ada' }]);
      expect(moduleRef.resolve).toHaveBeenCalledWith(ScopedTool, expect.anything(), {
        strict: false,
      });

      await exec.callTool('scoped-greet', { name: 'bob' }, ctx);
      expect(moduleRef.resolve).toHaveBeenCalledTimes(2);
    });

    it('registers the request on the context id so @Inject(REQUEST) works', async () => {
      const moduleRef = {
        resolve: vi.fn(async () => new ScopedTool()),
        registerRequestByContextId: vi.fn(),
      };
      const exec = makeScopedExecutor(moduleRef);
      const request = { headers: { 'x-tenant': 'acme' } };

      await exec.callTool('scoped-greet', { name: 'ada' }, mockMcpContext({ request }));
      expect(moduleRef.registerRequestByContextId).toHaveBeenCalledWith(request, expect.anything());
    });

    it('does not register a request when the context has none', async () => {
      const moduleRef = {
        resolve: vi.fn(async () => new ScopedTool()),
        registerRequestByContextId: vi.fn(),
      };
      const exec = makeScopedExecutor(moduleRef);

      await exec.callTool('scoped-greet', { name: 'ada' }, ctx);
      expect(moduleRef.registerRequestByContextId).not.toHaveBeenCalled();
    });

    it('resolves by the injection token when the provider is registered under one', async () => {
      const moduleRef = {
        resolve: vi.fn(async () => new ScopedTool()),
        registerRequestByContextId: vi.fn(),
      };
      const exec = makeScopedExecutor(moduleRef);
      registry.registerTool({
        name: 'token-greet',
        description: 'Scoped tool provided under a custom token',
        methodName: 'greet',
        target: ScopedTool,
        scopedTarget: ScopedTool,
        scopedToken: 'SCOPED_TOOLS',
      } as RegisteredTool);

      const result = await exec.callTool('token-greet', { name: 'ada' }, ctx);
      expect(result.content).toEqual([{ type: 'text', text: 'hello ada' }]);
      expect(moduleRef.resolve).toHaveBeenCalledWith('SCOPED_TOOLS', expect.anything(), {
        strict: false,
      });
    });

    it('registers the request when resolving a scoped completion provider', async () => {
      class ScopedCompletions {
        suggest() {
          return { values: ['acme'] };
        }
      }
      const moduleRef = {
        resolve: vi.fn(async () => new ScopedCompletions()),
        registerRequestByContextId: vi.fn(),
      };
      const exec = makeScopedExecutor(moduleRef);
      registry.registerCompletionHandler({
        refType: 'ref/prompt',
        refName: 'tenant-prompt',
        methodName: 'suggest',
        scopedTarget: ScopedCompletions,
      });
      const request = { headers: { 'x-tenant': 'acme' } };

      const result = await exec.complete(
        {
          ref: { type: 'ref/prompt', name: 'tenant-prompt' },
          argument: { name: 'tenant', value: 'a' },
        },
        mockMcpContext({ request }),
      );

      expect(result.values).toEqual(['acme']);
      expect(moduleRef.registerRequestByContextId).toHaveBeenCalledWith(request, expect.anything());
    });

    it('throws ToolExecutionError when a scoped tool has no ModuleRef available', async () => {
      const exec = makeScopedExecutor(undefined);

      await expect(exec.callTool('scoped-greet', { name: 'ada' }, ctx)).rejects.toThrow(
        ToolExecutionError,
      );
    });
  });

  // --- securitySchemes advertisement ---

  describe('securitySchemes advertisement', () => {
    function makeAdvertisingExecutor(options: Partial<McpModuleOptions> = {}) {
      return new McpExecutorService(registry, new McpExceptionFilterRunner(new Reflector()), {
        ...defaultOptions,
        advertiseSecuritySchemes: true,
        ...options,
      });
    }

    function registerTool(extra: Partial<RegisteredTool> = {}) {
      registry.registerTool({
        name: 'a-tool',
        description: 'A tool',
        methodName: 'run',
        target: Object,
        instance: { run: vi.fn() },
        ...extra,
      } as RegisteredTool);
    }

    it('does not emit securitySchemes by default', async () => {
      registerTool({ requiredScopes: ['read:data'] });
      const result = await executor.listTools();
      expect(result.items[0]._meta).toBeUndefined();
    });

    it('emits oauth2 with scopes for tools with @Scopes metadata', async () => {
      registerTool({ requiredScopes: ['read:data', 'write:data'] });
      const result = await makeAdvertisingExecutor().listTools();
      expect(result.items[0]._meta).toEqual({
        securitySchemes: [{ type: 'oauth2', scopes: ['read:data', 'write:data'] }],
      });
    });

    it('emits noauth for public tools', async () => {
      registerTool({ isPublic: true });
      const result = await makeAdvertisingExecutor().listTools();
      expect(result.items[0]._meta).toEqual({ securitySchemes: [{ type: 'noauth' }] });
    });

    it('emits bare oauth2 for unmarked tools when the module gates requests', async () => {
      registerTool();
      const exec = makeAdvertisingExecutor({
        transportOptions: { streamableHttp: { oauth: { enabled: true } } },
      });
      const result = await exec.listTools();
      expect(result.items[0]._meta).toEqual({ securitySchemes: [{ type: 'oauth2' }] });
    });

    it('emits noauth for unmarked tools when nothing gates requests', async () => {
      registerTool();
      const result = await makeAdvertisingExecutor().listTools();
      expect(result.items[0]._meta).toEqual({ securitySchemes: [{ type: 'noauth' }] });
    });

    it('merges securitySchemes into existing _meta', async () => {
      registerTool({ isPublic: true, _meta: { vendor: 'x' } });
      const result = await makeAdvertisingExecutor().listTools();
      expect(result.items[0]._meta).toEqual({
        vendor: 'x',
        securitySchemes: [{ type: 'noauth' }],
      });
    });
  });
});
