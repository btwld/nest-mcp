import 'reflect-metadata';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpTransportType } from '@nest-mcp/common';
import { McpModule, Tool } from '@nest-mcp/server';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { McpGatewayModule } from '../../src';
import { connect, createApp } from './helpers';
import type { E2eApp } from './helpers';

/** Calls that reached the upstream. A cache hit at the gateway adds none. */
let upstreamCalls = 0;

const searchParameters = z.object({
  filter: z.object({ owner: z.string(), tags: z.array(z.string()).optional() }),
});

@Injectable()
class CatalogCapabilities {
  @Tool({ name: 'search', description: 'Search the catalog', parameters: searchParameters })
  search({ filter }: z.infer<typeof searchParameters>) {
    upstreamCalls += 1;
    return `owner=${filter.owner} tags=${(filter.tags ?? []).join(',')} call=${upstreamCalls}`;
  }
}

describe('gateway response cache e2e', () => {
  let catalog: E2eApp;
  let gateway: E2eApp;
  let client: Client;

  const search = async (filter: Record<string, unknown>): Promise<string> => {
    const result = await client.callTool({ name: 'catalog_search', arguments: { filter } });
    return (result.content as Array<{ text?: string }>).map((part) => part.text ?? '').join('');
  };

  beforeAll(async () => {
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
              name: 'catalog',
              transport: 'streamable-http',
              url: `${catalog.baseUrl}/mcp`,
              toolPrefix: 'catalog',
            },
          ],
          cache: { enabled: true, defaultTtl: 60000 },
        }),
      ],
    });
    client = await connect(gateway.baseUrl);
  });

  afterAll(async () => {
    await client?.close();
    await gateway?.close();
    await catalog?.close();
  });

  it('keeps calls that differ only in a nested argument apart', async () => {
    expect(await search({ owner: 'a' })).toBe('owner=a tags= call=1');
    expect(await search({ owner: 'b' })).toBe('owner=b tags= call=2');
  });

  it('serves a repeated call from the cache', async () => {
    expect(await search({ owner: 'a' })).toBe('owner=a tags= call=1');
    expect(upstreamCalls).toBe(2);
  });

  it('serves the same nested arguments in another property order from the cache', async () => {
    expect(await search({ owner: 'c', tags: ['x', 'y'] })).toBe('owner=c tags=x,y call=3');
    expect(await search({ tags: ['x', 'y'], owner: 'c' })).toBe('owner=c tags=x,y call=3');
    expect(upstreamCalls).toBe(3);
  });

  it('keeps calls whose array elements are in another order apart', async () => {
    expect(await search({ owner: 'c', tags: ['y', 'x'] })).toBe('owner=c tags=y,x call=4');
  });
});
