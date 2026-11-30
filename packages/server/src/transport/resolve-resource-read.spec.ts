import { describe, expect, it } from 'vitest';
import type { RegisteredResource, RegisteredResourceTemplate } from '../discovery/registry.service';
import {
  normalizeResourceUri,
  normalizeResourceUriTemplate,
  resolveResourceRead,
} from './resolve-resource-read';

function registryOf(uris: string[], uriTemplates: string[] = []) {
  const resources = uris.map((uri) => ({ uri, name: uri }) as RegisteredResource);
  const templates = uriTemplates.map(
    (uriTemplate) => ({ uriTemplate, name: uriTemplate }) as RegisteredResourceTemplate,
  );
  return {
    getResource: (uri: string) => resources.find((resource) => resource.uri === uri),
    getAllResources: () => resources,
    getAllResourceTemplates: () => templates,
  };
}

describe('normalizeResourceUri', () => {
  it('returns the form a URL parser gives the URI', () => {
    expect(normalizeResourceUri('app://config')).toBe('app://config');
    expect(normalizeResourceUri('crm://profile://me')).toBe('crm://profile//me');
    expect(normalizeResourceUri('crm://file:///a')).toBe('crm://file///a');
    expect(normalizeResourceUri('FILE:///docs/../My File.txt')).toBe('file:///My%20File.txt');
  });

  it('returns undefined for a URI that is not a valid URL', () => {
    expect(normalizeResourceUri('users/42')).toBeUndefined();
    expect(normalizeResourceUri('back_office://profile://me')).toBeUndefined();
    expect(normalizeResourceUri('crm://urn:isbn:123')).toBeUndefined();
  });
});

describe('normalizeResourceUriTemplate', () => {
  it('normalizes the literal text and keeps the expressions', () => {
    expect(normalizeResourceUriTemplate('notes://{id}')).toBe('notes://{id}');
    expect(normalizeResourceUriTemplate('crm://notes://{id}')).toBe('crm://notes//{id}');
    expect(normalizeResourceUriTemplate('crm://file:///logs/{name}{?tail,since}')).toBe(
      'crm://file///logs/{name}{?tail,since}',
    );
    expect(normalizeResourceUriTemplate('crm://{tenant}://files/{+path}')).toBe(
      'crm://{tenant}//files/{+path}',
    );
  });

  it('returns undefined when the literal text does not form a valid URL', () => {
    expect(normalizeResourceUriTemplate('back_office://notes://{id}')).toBeUndefined();
    expect(normalizeResourceUriTemplate('notes/{id}')).toBeUndefined();
  });

  it('returns undefined when normalizing would drop an expression', () => {
    expect(normalizeResourceUriTemplate('crm://x/{a}/..')).toBeUndefined();
  });
});

describe('resolveResourceRead', () => {
  const under = (uriTemplate: string, variables: Record<string, string>) => ({
    uriTemplate,
    variables,
  });

  describe('resources', () => {
    it('resolves a URI that is registered as requested', () => {
      const registry = registryOf(['app://config']);

      expect(resolveResourceRead(registry, 'app://config')).toEqual({ uri: 'app://config' });
    });

    it('resolves a request by its normalized form, as the SDK does', () => {
      const registry = registryOf(['file:///docs/readme.md']);

      expect(resolveResourceRead(registry, 'FILE:///docs/guides/../readme.md')).toEqual({
        uri: 'file:///docs/readme.md',
      });
    });

    it('resolves a declared URI that normalization would change, as sent', () => {
      const registry = registryOf(['crm://profile://me', 'crm://file:///a']);

      expect(resolveResourceRead(registry, 'crm://profile://me')).toEqual({
        uri: 'crm://profile://me',
      });
      expect(resolveResourceRead(registry, 'crm://file:///a')).toEqual({ uri: 'crm://file:///a' });
    });

    it('resolves the normalized form of a declared URI to the URI as declared', () => {
      const registry = registryOf(['crm://profile://me', 'docs://guides/Getting Started.md']);

      expect(resolveResourceRead(registry, 'crm://profile//me')).toEqual({
        uri: 'crm://profile://me',
      });
      expect(resolveResourceRead(registry, 'docs://guides/Getting%20Started.md')).toEqual({
        uri: 'docs://guides/Getting Started.md',
      });
    });

    it('resolves a declared URI that is not a valid URL, as sent', () => {
      const registry = registryOf(['back_office://profile://me', 'users/42']);

      expect(resolveResourceRead(registry, 'back_office://profile://me')).toEqual({
        uri: 'back_office://profile://me',
      });
      expect(resolveResourceRead(registry, 'users/42')).toEqual({ uri: 'users/42' });
    });

    it('prefers the resource registered under the normalized form', () => {
      const registry = registryOf(['crm://profile://me', 'crm://profile//me']);

      expect(resolveResourceRead(registry, 'crm://profile//me')).toEqual({
        uri: 'crm://profile//me',
      });
    });

    it('prefers a declared resource over a template whose text normalization changes', () => {
      const registry = registryOf(['crm://notes://42'], ['crm://notes://{id}']);

      expect(resolveResourceRead(registry, 'crm://notes://42')).toEqual({
        uri: 'crm://notes://42',
      });
      expect(resolveResourceRead(registry, 'crm://notes//42')).toEqual({
        uri: 'crm://notes://42',
      });
    });

    it('keeps a request on the template its normalized form matched before', () => {
      const registry = registryOf(['App://config'], ['app://{name}']);

      expect(resolveResourceRead(registry, 'App://config')).toEqual({
        uri: 'app://config',
        match: under('app://{name}', { name: 'config' }),
      });
    });

    it('returns undefined for a URI nothing is registered for', () => {
      const registry = registryOf(['app://config'], ['notes://{id}']);

      expect(resolveResourceRead(registry, 'app://other')).toBeUndefined();
      expect(resolveResourceRead(registry, 'not a uri')).toBeUndefined();
      expect(resolveResourceRead(registry, '')).toBeUndefined();
    });
  });

  describe('resource templates', () => {
    it('resolves a URI under a template with the variables the SDK matcher extracts', () => {
      const registry = registryOf([], ['notes://{id}', 'repo://files/{+path}']);

      expect(resolveResourceRead(registry, 'notes://42')).toEqual({
        uri: 'notes://42',
        match: under('notes://{id}', { id: '42' }),
      });
      expect(resolveResourceRead(registry, 'repo://files/src/main.ts')).toEqual({
        uri: 'repo://files/src/main.ts',
        match: under('repo://files/{+path}', { path: 'src/main.ts' }),
      });
    });

    it('matches the normalized form of the request, as the SDK does', () => {
      const registry = registryOf([], ['file:///logs/{name}']);

      expect(resolveResourceRead(registry, 'file:///logs/old/../app log.txt')).toMatchObject({
        uri: 'file:///logs/app%20log.txt',
        match: { uriTemplate: 'file:///logs/{name}' },
      });
    });

    it('resolves a URI under a template whose text normalization changes', () => {
      const registry = registryOf([], ['crm://notes://{id}', 'crm://file:///logs/{name}']);

      expect(resolveResourceRead(registry, 'crm://notes://42')).toEqual({
        uri: 'crm://notes//42',
        match: under('crm://notes://{id}', { id: '42' }),
      });
      expect(resolveResourceRead(registry, 'crm://file:///logs/app.log')).toEqual({
        uri: 'crm://file///logs/app.log',
        match: under('crm://file:///logs/{name}', { name: 'app.log' }),
      });
    });

    it('resolves the normalized form of such a URI to the same variables, decoded', () => {
      const registry = registryOf([], ['crm://notes://{id}', 'crm://files://{+path}']);

      const asSent = resolveResourceRead(registry, 'crm://notes://release%20plan');
      const normalized = resolveResourceRead(registry, 'crm://notes//release%20plan');

      expect(normalized).toEqual({
        uri: 'crm://notes//release%20plan',
        match: under('crm://notes://{id}', { id: 'release plan' }),
      });
      expect(asSent).toEqual(normalized);
      expect(resolveResourceRead(registry, 'crm://files//src/main.ts')).toEqual({
        uri: 'crm://files//src/main.ts',
        match: under('crm://files://{+path}', { path: 'src/main.ts' }),
      });
    });

    it('never matches the request as sent, so dot segments do not reach the variables', () => {
      const registry = registryOf(
        [],
        ['file:///docs/{+path}', 'file:///notes/{name}', 'crm://kb://docs/{+path}'],
      );

      expect(resolveResourceRead(registry, 'file:///docs/../../etc/passwd')).toBeUndefined();
      expect(resolveResourceRead(registry, 'file:///notes/%2e%2e')).toBeUndefined();
      expect(
        resolveResourceRead(registry, 'crm://kb://docs/a/../../../etc/passwd'),
      ).toBeUndefined();
      expect(resolveResourceRead(registry, 'crm://kb://docs/a/../b')).toEqual({
        uri: 'crm://kb//docs/b',
        match: under('crm://kb://docs/{+path}', { path: 'b' }),
      });
    });

    it('lets the SDK matcher decide, which reads literal template text as written', () => {
      const registry = registryOf([], ['reports://{year}.csv']);

      expect(resolveResourceRead(registry, 'reports://2024Xcsv')).toBeUndefined();
      expect(resolveResourceRead(registry, 'reports://2024.csv')).toMatchObject({
        match: under('reports://{year}.csv', { year: '2024' }),
      });
    });

    it('resolves a request that is not a valid URL against the template text as sent', () => {
      const registry = registryOf([], ['back_office://notes://{id}']);

      expect(resolveResourceRead(registry, 'back_office://notes://42')).toEqual({
        uri: 'back_office://notes://42',
        match: under('back_office://notes://{id}', { id: '42' }),
      });
    });

    it('takes the first registered template that matches', () => {
      const registry = registryOf([], ['notes://{id}', 'notes://{slug}']);

      expect(resolveResourceRead(registry, 'notes://42')?.match?.uriTemplate).toBe('notes://{id}');
    });

    it('resolves a malformed percent-escape without decoding it', () => {
      const registry = registryOf([], ['notes://{id}', 'crm://notes://{id}']);

      expect(resolveResourceRead(registry, 'notes://100%')?.match?.variables).toEqual({
        id: '100%',
      });
      expect(resolveResourceRead(registry, 'crm://notes://100%')?.match?.variables).toEqual({
        id: '100%',
      });
    });

    it('returns undefined when no template matches', () => {
      const registry = registryOf([], ['notes://{id}', 'crm://notes://{id}']);

      expect(resolveResourceRead(registry, 'notes://a/b')).toBeUndefined();
      expect(resolveResourceRead(registry, 'crm://tasks//42')).toBeUndefined();
    });
  });
});
