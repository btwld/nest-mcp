import 'reflect-metadata';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Module } from '@nestjs/common';
import type { INestApplication, ModuleMetadata } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

export interface E2eApp {
  app: INestApplication;
  baseUrl: string;
  close(): Promise<void>;
}

/** Boot a real Nest app (Express) from module metadata on an ephemeral port. */
export async function createApp(metadata: ModuleMetadata): Promise<E2eApp> {
  @Module(metadata)
  class E2eRootModule {}

  // bodyParser must stay off: the SDK transports read the raw request stream
  // themselves (same setup as every app under apps/).
  const app = await NestFactory.create(E2eRootModule, {
    logger: false,
    abortOnError: false,
    bodyParser: false,
  });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return {
    app,
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => app.close(),
  };
}

/** Connect a real SDK client over streamable HTTP, optionally with a bearer token. */
export async function connect(baseUrl: string, token?: string): Promise<Client> {
  const client = new Client({ name: 'e2e-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${baseUrl}/mcp`),
    token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : undefined,
  );
  await client.connect(transport);
  return client;
}

/** Outcome of an `initialize` request sent without the SDK. */
export interface RawInitializeResult {
  status: number;
  /** The `WWW-Authenticate` challenge, when the server sent one. */
  challenge: string | null;
}

/** Send an `initialize` request without the SDK and report how the server answered. */
export async function postInitialize(
  baseUrl: string,
  token?: string,
): Promise<RawInitializeResult> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'e2e-raw-client', version: '1.0.0' },
      },
    }),
  });
  await response.body?.cancel();
  return { status: response.status, challenge: response.headers.get('www-authenticate') };
}
