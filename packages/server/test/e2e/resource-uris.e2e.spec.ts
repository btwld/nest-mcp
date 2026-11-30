import 'reflect-metadata';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpTransportType } from '@nest-mcp/common';
import { Injectable } from '@nestjs/common';
import { McpModule, Resource, ResourceTemplate } from '../../src';
import { connectStreamable, createMcpApp } from './helpers';
import type { E2eApp } from './helpers';

/** Resources declared under URIs that a URL parser would and would not rewrite. */
@Injectable()
class LibraryCapabilities {
  @Resource({ uri: 'app://config', name: 'config', description: 'App config' })
  config(uri: URL) {
    return `read ${uri.href}`;
  }

  // Parsing percent-encodes the space.
  @Resource({
    uri: 'docs://guides/Getting Started.md',
    name: 'guide',
    description: 'Getting started guide',
  })
  guide(uri: URL) {
    return `read ${uri.href}`;
  }

  // Parsing drops the empty port after `profile`: `crm://profile//me`.
  @Resource({ uri: 'crm://profile://me', name: 'profile', description: 'Profile' })
  profile(uri: URL) {
    return `read ${uri.href}`;
  }

  @ResourceTemplate({
    uriTemplate: 'archive://notes://{id}',
    name: 'archived-note',
    description: 'An archived note by id',
  })
  note(uri: URL, params: { id: string }) {
    return `read ${uri.href} as note "${params.id}"`;
  }

  @ResourceTemplate({
    uriTemplate: 'repo://files/{+path}',
    name: 'repo-file',
    description: 'A repository file by path',
  })
  repoFile(_uri: URL, params: { path: string }) {
    return `path:${params.path}`;
  }
}

interface TextContent {
  uri: string;
  text?: string;
}

describe('resource URI matching e2e', () => {
  let server: E2eApp;
  let client: Client;

  async function read(uri: string): Promise<TextContent> {
    const result = await client.readResource({ uri });
    return result.contents[0] as TextContent;
  }

  beforeAll(async () => {
    server = await createMcpApp({
      imports: [
        McpModule.forRoot({
          name: 'library',
          version: '1.0.0',
          transport: McpTransportType.STREAMABLE_HTTP,
          // A resource the registry does not know about.
          serverMutator: (sdkServer) => {
            (sdkServer as McpServer).registerResource(
              'sdk-direct',
              'sdk://direct',
              { description: 'Registered on the SDK server' },
              async (uri) => ({ contents: [{ uri: uri.href, text: 'from the sdk' }] }),
            );
            return sdkServer;
          },
        }),
      ],
      providers: [LibraryCapabilities],
    });
    client = await connectStreamable(server.baseUrl);
  });

  afterAll(async () => {
    await client?.close();
    await server?.close();
  });

  it('lists every URI exactly as declared', async () => {
    const { resources } = await client.listResources();
    expect(resources.map((resource) => resource.uri).sort()).toEqual([
      'app://config',
      'crm://profile://me',
      'docs://guides/Getting Started.md',
    ]);
  });

  it.each(['docs://guides/Getting Started.md', 'crm://profile://me'])(
    'reads %s as listed, although a URL parser would rewrite it',
    async (uri) => {
      const content = await read(uri);

      expect(content).toMatchObject({ uri, text: `read ${new URL(uri).href}` });
    },
  );

  it.each(['docs://guides/Getting Started.md', 'crm://profile://me'])(
    'reads %s when the client sends its URL-normalized form',
    async (uri) => {
      const content = await read(new URL(uri).href);

      expect(content).toMatchObject({ uri, text: `read ${new URL(uri).href}` });
    },
  );

  it('still resolves a request by its normalized form', async () => {
    expect(await read('APP://config')).toMatchObject({
      uri: 'app://config',
      text: 'read app://config',
    });
  });

  it('reads a URI under a template whose text a URL parser would rewrite', async () => {
    expect(await read('archive://notes://42')).toMatchObject({
      uri: 'archive://notes//42',
      text: 'read archive://notes//42 as note "42"',
    });
  });

  it('reads the URL-normalized form of such a URI with the same variables', async () => {
    expect(await read('archive://notes//release%20plan')).toMatchObject({
      uri: 'archive://notes//release%20plan',
      text: 'read archive://notes//release%20plan as note "release plan"',
    });
  });

  it('matches a template against the normalized request first', async () => {
    const content = await read('repo://files/src/../README.md');

    expect(content).toMatchObject({ uri: 'repo://files/README.md', text: 'path:README.md' });
  });

  it('never hands a template handler the dot segments of a request as sent', async () => {
    // `archive://notes://..` parses to `archive://notes/`, which is under no template.
    await expect(client.readResource({ uri: 'archive://notes://..' })).rejects.toMatchObject({
      code: -32602,
    });
    // `repo://files/src/../../secret` parses to `repo://files/secret`.
    expect(await read('repo://files/src/../../secret')).toMatchObject({ text: 'path:secret' });
  });

  it('still reads a resource registered on the SDK server directly', async () => {
    expect(await read('sdk://direct')).toMatchObject({
      uri: 'sdk://direct',
      text: 'from the sdk',
    });
  });

  it('rejects a URI nothing is declared for, as the SDK does', async () => {
    await expect(client.readResource({ uri: 'app://missing' })).rejects.toMatchObject({
      code: -32602,
      message: expect.stringContaining('Resource app://missing not found'),
    });
    await expect(client.readResource({ uri: 'not a uri' })).rejects.toMatchObject({
      code: -32603,
    });
  });
});
