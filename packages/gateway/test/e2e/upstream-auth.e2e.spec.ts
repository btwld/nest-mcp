import 'reflect-metadata';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpTransportType } from '@nest-mcp/common';
import type { McpAuthInfo, McpExecutionContext } from '@nest-mcp/common';
import {
  Completion,
  McpAuthModule,
  McpModule,
  McpRequestContextService,
  Prompt,
  Resource,
  Tool,
} from '@nest-mcp/server';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import {
  AuthorizationError,
  McpGatewayModule,
  UpstreamManagerService,
  callerTokenPassthrough,
} from '../../src';
import type { UpstreamCallerCredentialsResolver, UpstreamConfig } from '../../src';
import { connect, createApp, postInitialize } from './helpers';
import type { E2eApp } from './helpers';

const expiresAt = Math.floor(Date.now() / 1000) + 3600;

function identity(token: string, sub: string): McpAuthInfo {
  return { token, clientId: 'e2e-client', scopes: [], expiresAt, extra: { sub } };
}

/** Tokens issued for the upstream. The gateway's callers never hold one. */
const CRM_TOKENS: Record<string, McpAuthInfo> = {
  'crm-service-token': identity('crm-service-token', 'gateway-service'),
  'crm-token-alice': identity('crm-token-alice', 'alice'),
  'crm-token-alice-rotated': identity('crm-token-alice-rotated', 'alice'),
  'crm-token-bob': identity('crm-token-bob', 'bob'),
};

/** Tokens issued for the gateway. The upstream does not accept them. */
const GATEWAY_TOKENS: Record<string, McpAuthInfo> = {
  'gateway-token-alice': identity('gateway-token-alice', 'alice'),
  'gateway-token-bob': identity('gateway-token-bob', 'bob'),
  // Carol may use the gateway but has no account on the upstream.
  'gateway-token-carol': identity('gateway-token-carol', 'carol'),
};

/** Every bearer token the upstream was presented with, valid or not. */
const presentedToCrm: string[] = [];

const crmVerifier = {
  verify: async (token: string) => {
    presentedToCrm.push(token);
    return CRM_TOKENS[token] ?? null;
  },
};

const gatewayVerifier = { verify: async (token: string) => GATEWAY_TOKENS[token] ?? null };

/** Stands in for an OAuth token exchange: gateway subject -> token for the upstream. */
const exchangedTokens: Record<string, string> = {
  alice: 'crm-token-alice',
  bob: 'crm-token-bob',
};

const exchangeToken: UpstreamCallerCredentialsResolver = async ({ authInfo, upstreamName }) => {
  const subject = authInfo?.extra?.sub;
  const token = typeof subject === 'string' ? exchangedTokens[subject] : undefined;
  if (!token) throw new AuthorizationError(`No ${upstreamName} account for this caller`);
  return { headers: { Authorization: `Bearer ${token}` } };
};

function subjectOf(ctx: McpExecutionContext | undefined): string {
  return String(ctx?.authInfo?.extra?.sub ?? 'nobody');
}

/** Upstream capabilities that answer with the identity the upstream authenticated. */
@Injectable()
class CrmCapabilities {
  constructor(private readonly requestContext: McpRequestContextService) {}

  @Tool({ name: 'whoami', description: 'The caller as the CRM sees it', parameters: z.object({}) })
  whoami(_args: unknown, ctx: McpExecutionContext) {
    return `crm sees ${subjectOf(ctx)}`;
  }

  // The URI is shaped so that its gateway form, `crm://accounts:1001/profile`,
  // is already what URL normalization produces: the downstream server looks
  // resources up by their normalized URI.
  @Resource({
    uri: 'accounts:1001/profile',
    name: 'profile',
    description: 'Profile of the caller',
    mimeType: 'text/plain',
  })
  profile(_uri: URL, ctx: McpExecutionContext) {
    return `profile of ${subjectOf(ctx)}`;
  }

  @Prompt({
    name: 'greet',
    description: 'Greeting for the caller',
    parameters: z.object({ tone: z.string() }),
  })
  greet({ tone }: { tone: string }, ctx: McpExecutionContext) {
    return {
      messages: [
        { role: 'user', content: { type: 'text', text: `${tone} greeting for ${subjectOf(ctx)}` } },
      ],
    };
  }

  @Completion({ refType: 'ref/prompt', refName: 'greet' })
  completeTone() {
    const subject = subjectOf(this.requestContext.getContext());
    return { values: [`${subject}-formal`, `${subject}-casual`] };
  }
}

function authModule(verifier: { verify: (token: string) => Promise<McpAuthInfo | null> }) {
  return McpAuthModule.forRoot({
    resource: 'http://localhost/mcp',
    authorizationServers: ['https://issuer.example.com'],
    verifier,
  });
}

/** An upstream MCP server that requires a bearer token on every request. */
function createCrm(verifier = crmVerifier): Promise<E2eApp> {
  return createApp({
    imports: [
      authModule(verifier),
      McpModule.forRoot({
        name: 'crm',
        version: '1.0.0',
        transport: McpTransportType.STREAMABLE_HTTP,
        transportOptions: { streamableHttp: { oauth: { enabled: true } } },
      }),
    ],
    providers: [CrmCapabilities],
  });
}

function createGateway(upstream: UpstreamConfig, requireToken = true): Promise<E2eApp> {
  return createApp({
    imports: [
      ...(requireToken ? [authModule(gatewayVerifier)] : []),
      McpGatewayModule.forRoot({
        server: {
          name: 'gateway',
          version: '1.0.0',
          transport: McpTransportType.STREAMABLE_HTTP,
          ...(requireToken
            ? { transportOptions: { streamableHttp: { oauth: { enabled: true } } } }
            : {}),
        },
        upstreams: [upstream],
      }),
    ],
  });
}

function textOf(result: Awaited<ReturnType<Client['callTool']>>): string {
  return (result.content as Array<{ text?: string }>).map((part) => part.text ?? '').join('');
}

async function whoami(client: Client): Promise<string> {
  return textOf(await client.callTool({ name: 'crm_whoami', arguments: {} }));
}

describe('gateway upstream authentication e2e', () => {
  let crm: E2eApp;
  let gateway: E2eApp;
  let alice: Client;
  let bob: Client;
  let carol: Client;

  beforeAll(async () => {
    crm = await createCrm();
    gateway = await createGateway({
      name: 'crm',
      transport: 'streamable-http',
      url: `${crm.baseUrl}/mcp`,
      toolPrefix: 'crm',
      // The gateway's own identity: lists and health checks.
      headers: { Authorization: 'Bearer crm-service-token' },
      // Each caller's identity: everything done on their behalf.
      callerCredentials: exchangeToken,
    });
    alice = await connect(gateway.baseUrl, 'gateway-token-alice');
    bob = await connect(gateway.baseUrl, 'gateway-token-bob');
    carol = await connect(gateway.baseUrl, 'gateway-token-carol');
  });

  afterAll(async () => {
    await Promise.all([alice, bob, carol].map((client) => client?.close()));
    await gateway?.close();
    await crm?.close();
  });

  const callerConnections = () =>
    gateway.app.get(UpstreamManagerService).getCallerConnectionCount('crm');

  it('the upstream refuses requests without a valid bearer token', async () => {
    expect((await postInitialize(crm.baseUrl)).status).toBe(401);
    expect((await postInitialize(crm.baseUrl, 'gateway-token-alice')).status).toBe(401);
    await expect(connect(crm.baseUrl)).rejects.toThrow();

    const direct = await connect(crm.baseUrl, 'crm-token-alice');
    try {
      expect(textOf(await direct.callTool({ name: 'whoami', arguments: {} }))).toBe(
        'crm sees alice',
      );
    } finally {
      await direct.close();
    }
  });

  it('aggregates the upstream catalog with the static credentials of the gateway', async () => {
    const tools = (await alice.listTools()).tools.map((tool) => tool.name);
    const prompts = (await alice.listPrompts()).prompts.map((prompt) => prompt.name);
    const resources = (await alice.listResources()).resources.map((resource) => resource.uri);

    expect(tools).toEqual(['crm_whoami']);
    expect(prompts).toEqual(['crm_greet']);
    expect(resources).toEqual(['crm://accounts:1001/profile']);
    expect(presentedToCrm).toContain('crm-service-token');
    expect(gateway.app.get(UpstreamManagerService).isHealthy('crm')).toBe(true);
  });

  it('opens no per-caller connection until a caller makes a call', () => {
    expect(callerConnections()).toBe(0);
  });

  it('runs the tool calls of two callers with their own upstream credentials', async () => {
    expect(await whoami(alice)).toBe('crm sees alice');
    expect(await whoami(bob)).toBe('crm sees bob');

    expect(presentedToCrm).toContain('crm-token-alice');
    expect(presentedToCrm).toContain('crm-token-bob');
  });

  it('keeps concurrent callers apart', async () => {
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, index) => whoami(index % 2 === 0 ? alice : bob)),
    );

    expect(answers).toEqual([
      'crm sees alice',
      'crm sees bob',
      'crm sees alice',
      'crm sees bob',
      'crm sees alice',
      'crm sees bob',
    ]);
  });

  it('reads resources, gets prompts and completes arguments as the caller', async () => {
    const read = (client: Client) => client.readResource({ uri: 'crm://accounts:1001/profile' });
    const greet = (client: Client) =>
      client.getPrompt({ name: 'crm_greet', arguments: { tone: 'warm' } });
    const complete = (client: Client) =>
      client.complete({
        ref: { type: 'ref/prompt', name: 'crm_greet' },
        argument: { name: 'tone', value: '' },
      });

    expect((await read(alice)).contents[0]).toMatchObject({ text: 'profile of alice' });
    expect((await read(bob)).contents[0]).toMatchObject({ text: 'profile of bob' });
    expect((await greet(alice)).messages[0].content).toMatchObject({
      text: 'warm greeting for alice',
    });
    expect((await greet(bob)).messages[0].content).toMatchObject({ text: 'warm greeting for bob' });
    expect((await complete(alice)).completion.values).toEqual(['alice-formal', 'alice-casual']);
    expect((await complete(bob)).completion.values).toEqual(['bob-formal', 'bob-casual']);
  });

  it('keeps one pooled connection per caller, shared by their sessions', async () => {
    const secondSession = await connect(gateway.baseUrl, 'gateway-token-alice');
    try {
      expect(await whoami(secondSession)).toBe('crm sees alice');
    } finally {
      await secondSession.close();
    }

    expect(callerConnections()).toBe(2);
  });

  it('refuses a caller without credentials for the upstream', async () => {
    const result = await carol.callTool({ name: 'crm_whoami', arguments: {} });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe('No crm account for this caller');
    await expect(carol.readResource({ uri: 'crm://accounts:1001/profile' })).rejects.toThrow(
      'No crm account for this caller',
    );
    await expect(
      carol.getPrompt({ name: 'crm_greet', arguments: { tone: 'warm' } }),
    ).rejects.toThrow('No crm account for this caller');
    // The catalog comes from the shared connection, so she can still see it.
    expect((await carol.listTools()).tools.map((tool) => tool.name)).toEqual(['crm_whoami']);
    expect(callerConnections()).toBe(2);
  });

  it('refuses a caller without a valid token at the gateway', async () => {
    const anonymous = await postInitialize(gateway.baseUrl);
    const forged = await postInitialize(gateway.baseUrl, 'crm-token-alice');

    expect(anonymous.status).toBe(401);
    expect(anonymous.challenge).toContain('Bearer');
    expect(forged.status).toBe(401);
    await expect(connect(gateway.baseUrl)).rejects.toThrow();
  });

  it('never presents a token of the gateway audience to the upstream', async () => {
    const downstreamTokens = Object.keys(GATEWAY_TOKENS);

    // The only one the upstream ever saw is the direct request of the first test.
    expect(presentedToCrm.filter((token) => downstreamTokens.includes(token))).toEqual([
      'gateway-token-alice',
    ]);
    expect(new Set(presentedToCrm)).toEqual(
      new Set(['gateway-token-alice', 'crm-service-token', 'crm-token-alice', 'crm-token-bob']),
    );
  });

  it('opens a new connection for a caller whose credentials were rotated', async () => {
    exchangedTokens.alice = 'crm-token-alice-rotated';
    try {
      expect(await whoami(alice)).toBe('crm sees alice');
      expect(presentedToCrm).toContain('crm-token-alice-rotated');
      expect(await whoami(bob)).toBe('crm sees bob');
      // Alice's previous connection stays pooled until it has been idle long enough.
      expect(callerConnections()).toBe(3);
    } finally {
      exchangedTokens.alice = 'crm-token-alice';
    }

    expect(await whoami(alice)).toBe('crm sees alice');
    expect(callerConnections()).toBe(3);
  });
});

describe('gateway upstream authentication e2e: gateway without edge authentication', () => {
  let crm: E2eApp;
  let gateway: E2eApp;

  beforeAll(async () => {
    crm = await createCrm();
    gateway = await createGateway(
      {
        name: 'crm',
        transport: 'streamable-http',
        url: `${crm.baseUrl}/mcp`,
        toolPrefix: 'crm',
        headers: { Authorization: 'Bearer crm-service-token' },
        callerCredentials: exchangeToken,
      },
      false,
    );
  });

  afterAll(async () => {
    await gateway?.close();
    await crm?.close();
  });

  it('never lends the gateway credentials to an unauthenticated caller', async () => {
    const before = presentedToCrm.length;
    const anonymous = await connect(gateway.baseUrl);
    try {
      expect((await anonymous.listTools()).tools.map((tool) => tool.name)).toEqual(['crm_whoami']);

      const result = await anonymous.callTool({ name: 'crm_whoami', arguments: {} });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe('No crm account for this caller');
      // Nothing reached the upstream on behalf of the anonymous caller.
      expect(presentedToCrm.slice(before)).toEqual([]);
      expect(gateway.app.get(UpstreamManagerService).getCallerConnectionCount('crm')).toBe(0);
    } finally {
      await anonymous.close();
    }
  });
});

describe('gateway upstream authentication e2e: lifecycle and passthrough', () => {
  it('closes the per-caller connections when the gateway shuts down', async () => {
    const crm = await createCrm();
    const gateway = await createGateway({
      name: 'crm',
      transport: 'streamable-http',
      url: `${crm.baseUrl}/mcp`,
      toolPrefix: 'crm',
      headers: { Authorization: 'Bearer crm-service-token' },
      callerCredentials: exchangeToken,
    });
    const manager = gateway.app.get(UpstreamManagerService);
    try {
      const alice = await connect(gateway.baseUrl, 'gateway-token-alice');
      expect(await whoami(alice)).toBe('crm sees alice');
      await alice.close();
      expect(manager.getCallerConnectionCount('crm')).toBe(1);
    } finally {
      await gateway.close();
      await crm.close();
    }

    expect(manager.getCallerConnectionCount('crm')).toBe(0);
  });

  it('closes an idle per-caller connection after idleTimeoutMs', async () => {
    const crm = await createCrm();
    const gateway = await createGateway({
      name: 'crm',
      transport: 'streamable-http',
      url: `${crm.baseUrl}/mcp`,
      toolPrefix: 'crm',
      headers: { Authorization: 'Bearer crm-service-token' },
      callerCredentials: exchangeToken,
      callerPool: { idleTimeoutMs: 100 },
    });
    const manager = gateway.app.get(UpstreamManagerService);
    const alice = await connect(gateway.baseUrl, 'gateway-token-alice');
    try {
      expect(await whoami(alice)).toBe('crm sees alice');
      expect(manager.getCallerConnectionCount('crm')).toBe(1);

      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(manager.getCallerConnectionCount('crm')).toBe(0);

      // The next call opens a new connection.
      expect(await whoami(alice)).toBe('crm sees alice');
      expect(manager.getCallerConnectionCount('crm')).toBe(1);
    } finally {
      await alice.close();
      await gateway.close();
      await crm.close();
    }
  });

  it('forwards the caller token only with the explicit passthrough resolver', async () => {
    // Same audience on both sides: the upstream accepts the tokens the gateway accepts.
    const presented: string[] = [];
    const sameAudience = await createCrm({
      verify: async (token: string) => {
        presented.push(token);
        return GATEWAY_TOKENS[token] ?? null;
      },
    });
    const gateway = await createGateway({
      name: 'crm',
      transport: 'streamable-http',
      url: `${sameAudience.baseUrl}/mcp`,
      toolPrefix: 'crm',
      headers: { Authorization: 'Bearer gateway-token-carol' },
      callerCredentials: callerTokenPassthrough(),
    });
    const alice = await connect(gateway.baseUrl, 'gateway-token-alice');
    const bob = await connect(gateway.baseUrl, 'gateway-token-bob');
    try {
      expect(await whoami(alice)).toBe('crm sees alice');
      expect(await whoami(bob)).toBe('crm sees bob');
      expect(presented).toContain('gateway-token-alice');
      expect(presented).toContain('gateway-token-bob');
    } finally {
      await alice.close();
      await bob.close();
      await gateway.close();
      await sameAudience.close();
    }
  });
});
