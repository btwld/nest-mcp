import 'reflect-metadata';
import type { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpTransportType } from '@nest-mcp/common';
import type { McpAuthInfo } from '@nest-mcp/common';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { McpAuthModule, McpModule, Scopes, Tool } from '../../src';
import { connectStreamable, createMcpApp } from './helpers';
import type { E2eApp } from './helpers';

const expiresAt = Math.floor(Date.now() / 1000) + 3600;

/** Opaque test tokens the fake verifier recognizes. */
const TOKENS: Record<string, McpAuthInfo> = {
  'reader-token': {
    token: 'reader-token',
    clientId: 'client-1',
    scopes: ['notes:read'],
    expiresAt,
    extra: { sub: 'alice' },
  },
  'writer-token': {
    token: 'writer-token',
    clientId: 'client-1',
    scopes: ['notes:read', 'notes:write'],
    expiresAt,
    extra: { sub: 'alice' },
  },
  'bob-token': {
    token: 'bob-token',
    clientId: 'client-1',
    scopes: ['notes:read'],
    expiresAt,
    extra: { sub: 'bob' },
  },
};

const verifier = { verify: async (token: string) => TOKENS[token] ?? null };

@Injectable()
class NotesTools {
  @Tool({ name: 'read-note', description: 'Read a note', parameters: z.object({}) })
  @Scopes(['notes:read'])
  readNote() {
    return 'note';
  }

  @Tool({ name: 'write-note', description: 'Write a note', parameters: z.object({}) })
  @Scopes(['notes:write'])
  writeNote() {
    return 'written';
  }
}

function bearer(token: string) {
  return { authorization: `Bearer ${token}` };
}

function authImports(scopeChallenge?: boolean) {
  return [
    McpAuthModule.forRoot({
      resource: 'http://localhost/mcp',
      authorizationServers: ['https://issuer.example.com'],
      verifier,
    }),
    McpModule.forRoot({
      name: 'auth-server',
      version: '1.0.0',
      transport: [McpTransportType.STREAMABLE_HTTP, McpTransportType.SSE],
      transportOptions: {
        streamableHttp: {
          oauth: { enabled: true, ...(scopeChallenge === undefined ? {} : { scopeChallenge }) },
        },
        sse: { oauth: { enabled: true } },
      },
    }),
  ];
}

describe('scope step-up challenge e2e', () => {
  let server: E2eApp;

  beforeAll(async () => {
    server = await createMcpApp({ imports: authImports(), providers: [NotesTools] });
  });

  afterAll(async () => {
    await server.close();
  });

  it('answers a tools/call lacking the tool scopes with 403 and an insufficient_scope challenge', async () => {
    const client = await connectStreamable(server.baseUrl, { headers: bearer('reader-token') });
    try {
      const sessionId = (client.transport as StreamableHTTPClientTransport).sessionId;
      const response = await fetch(`${server.baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-session-id': String(sessionId),
          ...bearer('reader-token'),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'write-note', arguments: {} },
        }),
      });

      expect(response.status).toBe(403);
      const challenge = response.headers.get('www-authenticate') ?? '';
      expect(challenge).toContain('Bearer error="insufficient_scope"');
      expect(challenge).toContain('scope="notes:write"');
      expect(challenge).toContain(
        'resource_metadata="http://localhost/.well-known/oauth-protected-resource/mcp"',
      );
      expect(await response.json()).toEqual({
        error: 'insufficient_scope',
        error_description: "Tool 'write-note' requires scopes: notes:write",
      });
    } finally {
      await client.close();
    }
  });

  it('surfaces the challenge to an SDK client as an HTTP 403 error', async () => {
    const client = await connectStreamable(server.baseUrl, { headers: bearer('reader-token') });
    try {
      await expect(client.callTool({ name: 'write-note', arguments: {} })).rejects.toMatchObject({
        code: 403,
      });
    } finally {
      await client.close();
    }
  });

  it('still serves calls the token is allowed to make', async () => {
    const reader = await connectStreamable(server.baseUrl, { headers: bearer('reader-token') });
    const writer = await connectStreamable(server.baseUrl, { headers: bearer('writer-token') });
    try {
      const read = await reader.callTool({ name: 'read-note', arguments: {} });
      expect(read.content).toEqual([{ type: 'text', text: 'note' }]);
      expect((await reader.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
        'read-note',
        'write-note',
      ]);

      const written = await writer.callTool({ name: 'write-note', arguments: {} });
      expect(written.content).toEqual([{ type: 'text', text: 'written' }]);
    } finally {
      await reader.close();
      await writer.close();
    }
  });
});

describe('scope challenge disabled e2e', () => {
  let server: E2eApp;

  beforeAll(async () => {
    server = await createMcpApp({ imports: authImports(false), providers: [NotesTools] });
  });

  afterAll(async () => {
    await server.close();
  });

  it('reports missing scopes in-band as a tool error', async () => {
    const client = await connectStreamable(server.baseUrl, { headers: bearer('reader-token') });
    try {
      const result = await client.callTool({ name: 'write-note', arguments: {} });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain('requires scopes');
    } finally {
      await client.close();
    }
  });
});

describe('SSE session binding e2e', () => {
  let server: E2eApp;

  beforeAll(async () => {
    server = await createMcpApp({ imports: authImports(), providers: [NotesTools] });
  });

  afterAll(async () => {
    await server.close();
  });

  /** Open an SSE stream and return the messages URL from its `endpoint` event. */
  async function openSse(token: string, signal: AbortSignal): Promise<string> {
    const stream = await fetch(`${server.baseUrl}/sse`, {
      headers: { accept: 'text/event-stream', ...bearer(token) },
      signal,
    });
    expect(stream.status).toBe(200);
    const reader = stream.body?.getReader();
    if (!reader) throw new Error('SSE response has no body');
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    const endpoint = /data: (\S+)/.exec(text)?.[1];
    if (!endpoint) throw new Error(`No endpoint event in: ${text}`);
    return `${server.baseUrl}${endpoint}`;
  }

  function postMessage(url: string, token: string) {
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...bearer(token) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
  }

  it('rejects messages posted to a session by another principal', async () => {
    const controller = new AbortController();
    try {
      const messagesUrl = await openSse('reader-token', controller.signal);

      const hijack = await postMessage(messagesUrl, 'bob-token');
      expect(hijack.status).toBe(403);
      expect(await hijack.json()).toEqual({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Session does not belong to this principal' },
        id: null,
      });

      const owner = await postMessage(messagesUrl, 'reader-token');
      expect(owner.status).toBe(202);
    } finally {
      controller.abort();
    }
  });
});
