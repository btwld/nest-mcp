import 'reflect-metadata';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpTransportType } from '@nest-mcp/common';
import { McpModule, Resource, ResourceTemplate } from '@nest-mcp/server';
import { Injectable } from '@nestjs/common';
import { McpGatewayModule } from '../../src';
import { connect, createApp } from './helpers';
import type { E2eApp } from './helpers';

/**
 * Upstream resources whose URIs cover the shapes servers use in practice.
 * Every handler answers with the URI the upstream was asked for, so a test
 * can tell that the gateway mapped its own URI back to the upstream one.
 */
@Injectable()
class RecordsCapabilities {
  @Resource({
    uri: 'file:///reports/q3.txt',
    name: 'q3-report',
    description: 'Quarterly report',
    mimeType: 'text/plain',
  })
  report(uri: URL) {
    return `upstream read ${uri.href}`;
  }

  @Resource({
    uri: 'profile://me',
    name: 'profile',
    description: 'Profile of the caller',
    mimeType: 'text/plain',
  })
  profile(uri: URL) {
    return `upstream read ${uri.href}`;
  }

  @Resource({
    uri: 'https://example.com/docs/intro',
    name: 'intro',
    description: 'Introduction page',
    mimeType: 'text/plain',
  })
  intro(uri: URL) {
    return `upstream read ${uri.href}`;
  }

  // Under the `crm` prefix this one is already what URL normalization produces.
  @Resource({
    uri: 'accounts:1001/profile',
    name: 'account',
    description: 'Account profile',
    mimeType: 'text/plain',
  })
  account(uri: URL) {
    return `upstream read ${uri.href}`;
  }

  @ResourceTemplate({
    uriTemplate: 'notes://{id}',
    name: 'note',
    description: 'A note by id',
    mimeType: 'text/plain',
  })
  note(uri: URL, params: { id: string }) {
    return `upstream read ${uri.href} as note "${params.id}"`;
  }

  @ResourceTemplate({
    uriTemplate: 'file:///logs/{name}',
    name: 'log',
    description: 'A log file by name',
    mimeType: 'text/plain',
  })
  log(uri: URL, params: { name: string }) {
    return `upstream read ${uri.href} as log "${params.name}"`;
  }
}

function createRecords(): Promise<E2eApp> {
  return createApp({
    imports: [
      McpModule.forRoot({
        name: 'records',
        version: '1.0.0',
        transport: McpTransportType.STREAMABLE_HTTP,
      }),
    ],
    providers: [RecordsCapabilities],
  });
}

function createGateway(upstreamUrl: string): Promise<E2eApp> {
  return createApp({
    imports: [
      McpGatewayModule.forRoot({
        server: {
          name: 'gateway',
          version: '1.0.0',
          transport: McpTransportType.STREAMABLE_HTTP,
        },
        upstreams: [
          { name: 'crm', transport: 'streamable-http', url: upstreamUrl, toolPrefix: 'crm' },
        ],
      }),
    ],
  });
}

interface TextContent {
  uri: string;
  text?: string;
}

async function read(client: Client, uri: string): Promise<TextContent> {
  const result = await client.readResource({ uri });
  return result.contents[0] as TextContent;
}

/** Upstream URI and the URI the gateway lists it under. */
const RESOURCES = [
  ['file:///reports/q3.txt', 'crm://file:///reports/q3.txt'],
  ['profile://me', 'crm://profile://me'],
  ['https://example.com/docs/intro', 'crm://https://example.com/docs/intro'],
  ['accounts:1001/profile', 'crm://accounts:1001/profile'],
] as const;

/** Gateway URI, the upstream URI it stands for, and the template variable. */
const TEMPLATE_READS = [
  ['crm://notes://42', 'notes://42', 'note "42"'],
  ['crm://notes://release%20plan', 'notes://release%20plan', 'note "release plan"'],
  ['crm://file:///logs/app.log', 'file:///logs/app.log', 'log "app.log"'],
] as const;

describe('gateway resource URIs e2e', () => {
  let records: E2eApp;
  let gateway: E2eApp;
  let client: Client;

  beforeAll(async () => {
    records = await createRecords();
    gateway = await createGateway(`${records.baseUrl}/mcp`);
    client = await connect(gateway.baseUrl);
  });

  afterAll(async () => {
    await client?.close();
    await gateway?.close();
    await records?.close();
  });

  it('lists upstream resources and templates under the upstream prefix', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual(
      RESOURCES.map(([, gatewayUri]) => gatewayUri).sort(),
    );

    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate).sort()).toEqual([
      'crm://file:///logs/{name}',
      'crm://notes://{id}',
    ]);
  });

  it.each(RESOURCES)('reads %s through its gateway URI %s', async (upstreamUri, gatewayUri) => {
    const content = await read(client, gatewayUri);

    expect(content.text).toBe(`upstream read ${upstreamUri}`);
    expect(content.uri).toBe(gatewayUri);
  });

  it.each(RESOURCES)(
    'reads %s when the client sends the URL-normalized form of %s',
    async (upstreamUri, gatewayUri) => {
      const content = await read(client, new URL(gatewayUri).href);

      expect(content.text).toBe(`upstream read ${upstreamUri}`);
      expect(content.uri).toBe(gatewayUri);
    },
  );

  it.each(TEMPLATE_READS)(
    'reads %s from the upstream template as %s',
    async (gatewayUri, upstreamUri, variable) => {
      const content = await read(client, gatewayUri);

      expect(content.text).toBe(`upstream read ${upstreamUri} as ${variable}`);
      expect(content.uri).toBe(gatewayUri);
    },
  );

  it.each(TEMPLATE_READS)(
    'reads the URL-normalized form of %s from the upstream template',
    async (gatewayUri, upstreamUri, variable) => {
      const content = await read(client, new URL(gatewayUri).href);

      expect(content.text).toBe(`upstream read ${upstreamUri} as ${variable}`);
      expect(content.uri).toBe(gatewayUri);
    },
  );

  it('rejects a URI that no upstream resource or template stands behind', async () => {
    await expect(client.readResource({ uri: 'crm://profile://nobody' })).rejects.toMatchObject({
      code: -32602,
    });
  });
});

/** An upstream whose resource URI has no `//` after the scheme. */
@Injectable()
class CatalogCapabilities {
  @Resource({
    uri: 'urn:isbn:9780131103627',
    name: 'book',
    description: 'A book by ISBN',
    mimeType: 'text/plain',
  })
  book(uri: URL) {
    return `upstream read ${uri.href}`;
  }
}

describe('gateway URIs that are not valid URLs e2e', () => {
  let records: E2eApp;
  let catalog: E2eApp;
  let gateway: E2eApp;
  let client: Client;

  beforeAll(async () => {
    records = await createRecords();
    catalog = await createApp({
      imports: [
        McpModule.forRoot({
          name: 'catalog',
          version: '1.0.0',
          transport: McpTransportType.STREAMABLE_HTTP,
        }),
      ],
      providers: [CatalogCapabilities],
    });
    gateway = await createApp({
      imports: [
        McpGatewayModule.forRoot({
          server: {
            name: 'gateway',
            version: '1.0.0',
            transport: McpTransportType.STREAMABLE_HTTP,
          },
          upstreams: [
            {
              name: 'back-office',
              transport: 'streamable-http',
              url: `${records.baseUrl}/mcp`,
              toolPrefix: 'back_office',
            },
            {
              name: 'catalog',
              transport: 'streamable-http',
              url: `${catalog.baseUrl}/mcp`,
              toolPrefix: 'catalog',
            },
          ],
        }),
      ],
    });
    client = await connect(gateway.baseUrl);
  });

  afterAll(async () => {
    await client?.close();
    await gateway?.close();
    await catalog?.close();
    await records?.close();
  });

  it('lists them', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      'back_office://accounts:1001/profile',
      'back_office://file:///reports/q3.txt',
      'back_office://https://example.com/docs/intro',
      'back_office://profile://me',
      'catalog://urn:isbn:9780131103627',
    ]);
  });

  // A prefix that is not a URI scheme, an upstream URI whose text after the
  // scheme reads as a port, and a URI under a template with such a prefix.
  it.each([
    'back_office://profile://me',
    'catalog://urn:isbn:9780131103627',
    'back_office://notes://42',
  ])('refuses to read %s and says why', async (gatewayUri) => {
    await expect(client.readResource({ uri: gatewayUri })).rejects.toMatchObject({
      code: -32602,
      message: expect.stringContaining(
        `Resource "${gatewayUri}" cannot be read: its URI is not a valid URL`,
      ),
    });
  });
});
