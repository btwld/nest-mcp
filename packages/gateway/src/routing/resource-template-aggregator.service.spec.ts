import type { UpstreamManagerService } from '../upstream/upstream-manager.service';
import { ResourceTemplateAggregatorService } from './resource-template-aggregator.service';
import type { RouterService } from './router.service';

describe('ResourceTemplateAggregatorService', () => {
  let service: ResourceTemplateAggregatorService;
  let upstreamManager: {
    getAllNames: ReturnType<typeof vi.fn>;
    getClient: ReturnType<typeof vi.fn>;
    isHealthy: ReturnType<typeof vi.fn>;
  };
  let router: {
    getPrefixForUpstream: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    upstreamManager = {
      getAllNames: vi.fn().mockReturnValue([]),
      getClient: vi.fn(),
      isHealthy: vi.fn().mockReturnValue(true),
    };

    router = {
      getPrefixForUpstream: vi.fn(),
    };

    service = new ResourceTemplateAggregatorService(
      upstreamManager as unknown as UpstreamManagerService,
      router as unknown as RouterService,
    );
  });

  describe('aggregateAll', () => {
    it('should return empty array when no upstreams exist', async () => {
      const templates = await service.aggregateAll();
      expect(templates).toEqual([]);
    });

    it('should collect and prefix resource templates from upstreams', async () => {
      upstreamManager.getAllNames.mockReturnValue(['files']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [
            {
              uriTemplate: 'file:///{path}',
              name: 'file',
              description: 'A file resource',
              mimeType: 'application/octet-stream',
            },
          ],
        }),
      });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue('fs');

      const templates = await service.aggregateAll();

      expect(templates).toHaveLength(1);
      expect(templates[0]).toEqual({
        uriTemplate: 'fs://file:///{path}',
        name: 'file',
        description: 'A file resource',
        mimeType: 'application/octet-stream',
        upstreamName: 'files',
        originalUriTemplate: 'file:///{path}',
      });
    });

    it('lists a template whose prefixed form cannot be a valid URL in the fallback form', async () => {
      upstreamManager.getAllNames.mockReturnValue(['office', 'catalog']);
      upstreamManager.getClient.mockImplementation((name: string) => ({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates:
            name === 'office'
              ? [{ uriTemplate: 'notes://{id}', name: 'note' }]
              : [
                  { uriTemplate: 'urn:isbn:{isbn}', name: 'book' },
                  { uriTemplate: 'shelf://{genre}', name: 'shelf' },
                  { uriTemplate: 'item:{id}', name: 'item' },
                ],
        }),
      }));
      router.getPrefixForUpstream.mockImplementation((name: string) =>
        name === 'office' ? 'back_office' : 'catalog',
      );

      const templates = await service.aggregateAll();

      expect(templates.map((t) => [t.uriTemplate, t.originalUriTemplate, t.upstreamName])).toEqual([
        ['gateway:back_office:notes%3A%2F%2F{id}', 'notes://{id}', 'office'],
        ['gateway:catalog:urn%3Aisbn%3A{isbn}', 'urn:isbn:{isbn}', 'catalog'],
        // Valid under the prefix: listed as before.
        ['catalog://shelf://{genre}', 'shelf://{genre}', 'catalog'],
        // Numeric ids are valid URLs under the prefix, so it stays as well.
        ['catalog://item:{id}', 'item:{id}', 'catalog'],
      ]);
    });

    it('keeps the fallback templates of one upstream apart from those of an unprefixed one', async () => {
      upstreamManager.getAllNames.mockReturnValue(['catalog', 'plain']);
      upstreamManager.getClient.mockImplementation((name: string) => ({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [
            name === 'catalog'
              ? { uriTemplate: 'urn:isbn:{isbn}', name: 'book' }
              : // What another gateway lists for its own `catalog` upstream.
                { uriTemplate: 'gateway:catalog:urn%3Aisbn%3A{isbn}', name: 'nested book' },
          ],
        }),
      }));
      router.getPrefixForUpstream.mockImplementation((name: string) =>
        name === 'catalog' ? 'catalog' : '',
      );

      const templates = await service.aggregateAll();

      expect(templates.map((t) => [t.uriTemplate, t.originalUriTemplate, t.upstreamName])).toEqual([
        ['gateway:catalog:urn%3Aisbn%3A{isbn}', 'urn:isbn:{isbn}', 'catalog'],
        [
          'gateway::gateway%3Acatalog%3Aurn%253Aisbn%253A{isbn}',
          'gateway:catalog:urn%3Aisbn%3A{isbn}',
          'plain',
        ],
      ]);
    });

    it('should use raw uriTemplate when no prefix exists', async () => {
      upstreamManager.getAllNames.mockReturnValue(['files']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file' }],
        }),
      });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue(undefined);

      const templates = await service.aggregateAll();

      expect(templates[0].uriTemplate).toBe('file:///{path}');
    });

    it('should aggregate templates from multiple upstreams', async () => {
      upstreamManager.getAllNames.mockReturnValue(['files', 'db']);
      upstreamManager.getClient
        .mockReturnValueOnce({
          listResourceTemplates: vi.fn().mockResolvedValue({
            resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file' }],
          }),
        })
        .mockReturnValueOnce({
          listResourceTemplates: vi.fn().mockResolvedValue({
            resourceTemplates: [{ uriTemplate: 'db:///{table}', name: 'table' }],
          }),
        });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValueOnce('fs').mockReturnValueOnce('data');

      const templates = await service.aggregateAll();

      expect(templates).toHaveLength(2);
      expect(templates[0].upstreamName).toBe('files');
      expect(templates[1].upstreamName).toBe('db');
    });

    it('should handle rejected promises gracefully', async () => {
      upstreamManager.getAllNames.mockReturnValue(['failing', 'working']);
      upstreamManager.getClient
        .mockReturnValueOnce({
          listResourceTemplates: vi.fn().mockRejectedValue(new Error('connection lost')),
        })
        .mockReturnValueOnce({
          listResourceTemplates: vi.fn().mockResolvedValue({
            resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file' }],
          }),
        });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue(undefined);

      const templates = await service.aggregateAll();

      expect(templates).toHaveLength(1);
      expect(templates[0].originalUriTemplate).toBe('file:///{path}');
    });

    it('should skip unhealthy upstreams', async () => {
      upstreamManager.getAllNames.mockReturnValue(['unhealthy']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file' }],
        }),
      });
      upstreamManager.isHealthy.mockReturnValue(false);

      const templates = await service.aggregateAll();

      expect(templates).toEqual([]);
    });

    it('should return empty when getClient returns undefined', async () => {
      upstreamManager.getAllNames.mockReturnValue(['missing']);
      upstreamManager.getClient.mockReturnValue(undefined);

      const templates = await service.aggregateAll();

      expect(templates).toEqual([]);
    });

    it('should update cached templates after aggregation', async () => {
      upstreamManager.getAllNames.mockReturnValue(['up']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file' }],
        }),
      });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue(undefined);

      await service.aggregateAll();

      expect(service.getCachedTemplates()).toHaveLength(1);
    });

    it('should collect multiple templates from a single upstream', async () => {
      upstreamManager.getAllNames.mockReturnValue(['files']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [
            { uriTemplate: 'file:///{path}', name: 'file' },
            { uriTemplate: 'file:///logs/{name}', name: 'log' },
          ],
        }),
      });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue(undefined);

      const templates = await service.aggregateAll();

      expect(templates).toHaveLength(2);
      expect(templates[0].originalUriTemplate).toBe('file:///{path}');
      expect(templates[1].originalUriTemplate).toBe('file:///logs/{name}');
    });

    it('should paginate through all templates when nextCursor is present', async () => {
      const listResourceTemplates = vi
        .fn()
        .mockResolvedValueOnce({
          resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file' }],
          nextCursor: 'page2',
        })
        .mockResolvedValueOnce({
          resourceTemplates: [{ uriTemplate: 'db:///{table}', name: 'table' }],
        });

      upstreamManager.getAllNames.mockReturnValue(['store']);
      upstreamManager.getClient.mockReturnValue({ listResourceTemplates });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue(undefined);

      const templates = await service.aggregateAll();

      expect(templates).toHaveLength(2);
      expect(listResourceTemplates).toHaveBeenCalledTimes(2);
    });
  });

  describe('getCachedTemplates', () => {
    it('should return empty array before first aggregation', () => {
      expect(service.getCachedTemplates()).toEqual([]);
    });
  });

  describe('name fallback', () => {
    it('falls back to uriTemplate when name is absent', async () => {
      upstreamManager.getAllNames.mockReturnValue(['store']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [{ uriTemplate: 'db:///{table}' }], // no name field
        }),
      });
      upstreamManager.isHealthy.mockReturnValue(true);
      router.getPrefixForUpstream.mockReturnValue(undefined);

      const templates = await service.aggregateAll();

      expect(templates[0].name).toBe('db:///{table}');
    });
  });

  describe('metadata passthrough', () => {
    it('keeps title, icons, annotations and _meta', async () => {
      upstreamManager.getAllNames.mockReturnValue(['files']);
      upstreamManager.getClient.mockReturnValue({
        listResourceTemplates: vi.fn().mockResolvedValue({
          resourceTemplates: [
            {
              uriTemplate: 'file:///{p}',
              name: 'file',
              title: 'File',
              icons: [{ src: 'https://example.com/f.png' }],
              annotations: { priority: 1 },
              _meta: { k: 'v' },
            },
          ],
        }),
      });
      router.getPrefixForUpstream.mockReturnValue('fs');

      const [template] = await service.aggregateAll();

      expect(template).toMatchObject({
        uriTemplate: 'fs://file:///{p}',
        title: 'File',
        icons: [{ src: 'https://example.com/f.png' }],
        annotations: { priority: 1 },
        _meta: { k: 'v' },
      });
    });
  });

  describe('refreshUpstream', () => {
    it("replaces only that upstream's cached templates", async () => {
      const listA = vi
        .fn()
        .mockResolvedValue({ resourceTemplates: [{ uriTemplate: 'a://{x}', name: 'x' }] });
      const listB = vi
        .fn()
        .mockResolvedValue({ resourceTemplates: [{ uriTemplate: 'b://{x}', name: 'x' }] });
      upstreamManager.getAllNames.mockReturnValue(['a', 'b']);
      upstreamManager.getClient.mockImplementation((name: string) => ({
        listResourceTemplates: name === 'a' ? listA : listB,
      }));
      await service.aggregateAll();

      listA.mockResolvedValue({ resourceTemplates: [{ uriTemplate: 'a://{y}', name: 'y' }] });
      await service.refreshUpstream('a');

      expect(
        service
          .getCachedTemplates()
          .map((t) => t.uriTemplate)
          .sort(),
      ).toEqual(['a://{y}', 'b://{x}']);
    });

    it('returns undefined and keeps the cache when the listing fails', async () => {
      const listResourceTemplates = vi
        .fn()
        .mockResolvedValueOnce({ resourceTemplates: [{ uriTemplate: 'a://{x}', name: 'x' }] })
        .mockRejectedValueOnce(new Error('boom'));
      upstreamManager.getAllNames.mockReturnValue(['a']);
      upstreamManager.getClient.mockReturnValue({ listResourceTemplates });
      await service.aggregateAll();

      await expect(service.refreshUpstream('a')).resolves.toBeUndefined();
      expect(service.getCachedTemplates()).toHaveLength(1);
    });
  });
});
