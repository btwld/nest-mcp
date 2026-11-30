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

/** An upstream whose URIs have no `//` after the scheme. */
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

  // Valid under the `catalog` prefix, so it is listed in the normal form.
  @Resource({
    uri: 'shelf://fiction',
    name: 'shelf',
    description: 'A shelf',
    mimeType: 'text/plain',
  })
  shelf(uri: URL) {
    return `upstream read ${uri.href}`;
  }

  @ResourceTemplate({
    uriTemplate: 'urn:issn:{issn}',
    name: 'journal',
    description: 'A journal by ISSN',
    mimeType: 'text/plain',
  })
  journal(uri: URL, params: { issn: string }) {
    return `upstream read ${uri.href} as journal "${params.issn}"`;
  }
}

/** Upstream URI and the URI the gateway lists it under. */
const FALLBACK_RESOURCES = [
  // A prefix that is not a URI scheme: every resource of the upstream.
  ['accounts:1001/profile', 'gateway:back_office:accounts%3A1001%2Fprofile'],
  ['file:///reports/q3.txt', 'gateway:back_office:file%3A%2F%2F%2Freports%2Fq3.txt'],
  [
    'https://example.com/docs/intro',
    'gateway:back_office:https%3A%2F%2Fexample.com%2Fdocs%2Fintro',
  ],
  ['profile://me', 'gateway:back_office:profile%3A%2F%2Fme'],
  // An upstream URI whose text after the scheme would read as a port.
  ['urn:isbn:9780131103627', 'gateway:catalog:urn%3Aisbn%3A9780131103627'],
] as const;

/** Gateway URI, the upstream URI it stands for, and the template variable. */
const FALLBACK_TEMPLATE_READS = [
  ['gateway:back_office:notes%3A%2F%2F42', 'notes://42', 'note "42"'],
  [
    'gateway:back_office:notes%3A%2F%2Frelease%20plan',
    'notes://release%20plan',
    'note "release plan"',
  ],
  // Values holding characters the literal text of the template is made of.
  ['gateway:back_office:notes%3A%2F%2Fa%2Fb', 'notes://a%2Fb', 'note "a/b"'],
  ['gateway:back_office:notes%3A%2F%2Fa%3Ab', 'notes://a%3Ab', 'note "a:b"'],
  ['gateway:back_office:file%3A%2F%2F%2Flogs%2Fapp.log', 'file:///logs/app.log', 'log "app.log"'],
  ['gateway:catalog:urn%3Aissn%3A2049-3630', 'urn:issn:2049-3630', 'journal "2049-3630"'],
] as const;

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

  it('lists them in the fallback form, as valid URLs that parsing leaves unchanged', async () => {
    const { resources } = await client.listResources();
    const uris = resources.map((resource) => resource.uri).sort();
    expect(uris).toEqual(
      [
        ...FALLBACK_RESOURCES.map(([, gatewayUri]) => gatewayUri),
        'catalog://shelf://fiction',
      ].sort(),
    );

    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates.map((template) => template.uriTemplate).sort()).toEqual([
      'gateway:back_office:file%3A%2F%2F%2Flogs%2F{name}',
      'gateway:back_office:notes%3A%2F%2F{id}',
      'gateway:catalog:urn%3Aissn%3A{issn}',
    ]);

    for (const [, gatewayUri] of FALLBACK_RESOURCES) {
      expect(new URL(gatewayUri).href).toBe(gatewayUri);
    }
  });

  it.each(FALLBACK_RESOURCES)(
    'reads %s through its gateway URI %s',
    async (upstreamUri, gatewayUri) => {
      const content = await read(client, gatewayUri);

      expect(content.text).toBe(`upstream read ${upstreamUri}`);
      expect(content.uri).toBe(gatewayUri);
    },
  );

  it('still reads a resource of the same upstream that is a valid URL under the prefix', async () => {
    const content = await read(client, 'catalog://shelf://fiction');

    expect(content.text).toBe('upstream read shelf://fiction');
    expect(content.uri).toBe('catalog://shelf://fiction');
  });

  it.each(FALLBACK_TEMPLATE_READS)(
    'reads %s from the upstream template as %s',
    async (gatewayUri, upstreamUri, variable) => {
      const content = await read(client, gatewayUri);

      expect(content.text).toBe(`upstream read ${upstreamUri} as ${variable}`);
      expect(content.uri).toBe(gatewayUri);
    },
  );

  // The form these resources were listed under before, which is not a URL.
  it.each(['back_office://profile://me', 'catalog://urn:isbn:9780131103627'])(
    'no longer knows %s',
    async (uri) => {
      await expect(client.readResource({ uri })).rejects.toMatchObject({
        code: expect.any(Number),
      });
    },
  );

  // A prefix no upstream has, and a URI no resource or template stands behind.
  it.each([
    'gateway:front_office:profile%3A%2F%2Fme',
    'gateway:catalog:urn%3Aisbn%3A0000000000000',
  ])('rejects the unknown fallback URI %s', async (uri) => {
    await expect(client.readResource({ uri })).rejects.toMatchObject({ code: -32602 });
  });
});
