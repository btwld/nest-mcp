import 'reflect-metadata';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpTransportType } from '@nest-mcp/common';
import type { McpAuthInfo, McpGuard, McpGuardContext } from '@nest-mcp/common';
import { McpAuthModule, McpModule, Tool } from '@nest-mcp/server';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { McpGatewayModule } from '../../src';
import { connect, createApp } from './helpers';
import type { E2eApp } from './helpers';

const expiresAt = Math.floor(Date.now() / 1000) + 3600;

function identity(token: string, sub: string, scopes: string[]): McpAuthInfo {
  return { token, clientId: 'e2e-client', scopes, expiresAt, extra: { sub } };
}

const TOKENS: Record<string, McpAuthInfo> = {
  'token-alice': identity('token-alice', 'alice', ['reports:read']),
  'token-bob': identity('token-bob', 'bob', []),
  'token-ci': identity('token-ci', 'svc-ci', ['reports:read']),
};

/** Roles come from the application, not from the token. */
const ROLES: Record<string, string[]> = { alice: ['admin'], bob: ['developer'] };

class DirectoryRolesGuard implements McpGuard {
  canActivate(context: McpGuardContext): boolean {
    if (context.user) context.user.roles = ROLES[context.user.id] ?? [];
    return true;
  }
}

@Injectable()
class OpsCapabilities {
  @Tool({ name: 'deploy', description: 'Deploy the service', parameters: z.object({}) })
  deploy() {
    return 'deployed';
  }

  @Tool({ name: 'report', description: 'Read the report', parameters: z.object({}) })
  report() {
    return 'report';
  }

  @Tool({ name: 'status', description: 'Read the status', parameters: z.object({}) })
  status() {
    return 'ok';
  }
}

function createOps(): Promise<E2eApp> {
  return createApp({
    imports: [
      McpModule.forRoot({
        name: 'ops',
        version: '1.0.0',
        transport: McpTransportType.STREAMABLE_HTTP,
      }),
    ],
    providers: [OpsCapabilities],
  });
}

function createGateway(upstreamUrl: string): Promise<E2eApp> {
  return createApp({
    imports: [
      McpAuthModule.forRoot({
        resource: 'http://localhost/mcp',
        authorizationServers: ['https://issuer.example.com'],
        verifier: { verify: async (token: string) => TOKENS[token] ?? null },
      }),
      McpGatewayModule.forRoot({
        server: {
          name: 'gateway',
          version: '1.0.0',
          transport: McpTransportType.STREAMABLE_HTTP,
          transportOptions: { streamableHttp: { oauth: { enabled: true } } },
          guards: [DirectoryRolesGuard],
        },
        upstreams: [
          { name: 'ops', transport: 'streamable-http', url: upstreamUrl, toolPrefix: 'ops' },
        ],
        policies: {
          defaultEffect: 'deny',
          rules: [
            { pattern: 'ops_deploy', effect: 'allow', roles: ['admin'] },
            { pattern: 'ops_report', effect: 'allow', scopes: ['reports:read'] },
            {
              pattern: 'ops_status',
              effect: 'deny',
              userMatch: 'svc-*',
              reason: 'Not for service accounts',
            },
            { pattern: 'ops_status', effect: 'allow' },
          ],
        },
      }),
    ],
  });
}

interface Outcome {
  text: string;
  isError: boolean;
}

async function call(client: Client, name: string): Promise<Outcome> {
  const result = await client.callTool({ name, arguments: {} });
  return {
    text: (result.content as Array<{ text?: string }>).map((part) => part.text ?? '').join(''),
    isError: result.isError === true,
  };
}

describe('gateway policies e2e', () => {
  let ops: E2eApp;
  let gateway: E2eApp;
  let alice: Client;
  let bob: Client;
  let ci: Client;

  beforeAll(async () => {
    ops = await createOps();
    gateway = await createGateway(`${ops.baseUrl}/mcp`);
    alice = await connect(gateway.baseUrl, 'token-alice');
    bob = await connect(gateway.baseUrl, 'token-bob');
    ci = await connect(gateway.baseUrl, 'token-ci');
  });

  afterAll(async () => {
    await Promise.all([alice, bob, ci].map((client) => client?.close()));
    await gateway?.close();
    await ops?.close();
  });

  it('applies a rule with roles to the callers that have one of them', async () => {
    expect(await call(alice, 'ops_deploy')).toEqual({ text: 'deployed', isError: false });

    const denied = await call(bob, 'ops_deploy');
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('denied by policy');
  });

  it('applies a rule with scopes to the callers whose token has one of them', async () => {
    expect(await call(alice, 'ops_report')).toEqual({ text: 'report', isError: false });
    expect(await call(ci, 'ops_report')).toEqual({ text: 'report', isError: false });

    const denied = await call(bob, 'ops_report');
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('denied by policy');
  });

  it('applies a rule with userMatch to the callers whose id matches', async () => {
    expect(await call(alice, 'ops_status')).toEqual({ text: 'ok', isError: false });
    expect(await call(bob, 'ops_status')).toEqual({ text: 'ok', isError: false });

    const denied = await call(ci, 'ops_status');
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('Not for service accounts');
  });
});
