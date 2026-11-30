import { expandUriTemplate, matchUriTemplate } from '@nest-mcp/common';
import {
  GATEWAY_FALLBACK_URI_SCHEME,
  gatewayFallbackUriBase,
  toGatewayResourceUri,
  toGatewayResourceUriTemplate,
} from './resource-uri';

describe('gateway resource URIs', () => {
  describe('toGatewayResourceUri', () => {
    // Valid URLs, whether or not parsing rewrites them: listed as before.
    it.each([
      ['crm', 'file:///reports/q3.txt', 'crm://file:///reports/q3.txt'],
      ['crm', 'profile://me', 'crm://profile://me'],
      ['crm', 'https://example.com/docs/intro', 'crm://https://example.com/docs/intro'],
      ['crm', 'accounts:1001/profile', 'crm://accounts:1001/profile'],
      ['crm', 'users/42', 'crm://users/42'],
      ['crm', 'mailto:someone@example.com', 'crm://mailto:someone@example.com'],
      ['CRM', 'file:///a', 'CRM://file:///a'],
      ['back-office', 'profile://me', 'back-office://profile://me'],
      ['gh-v2+x', 'repo://nest', 'gh-v2+x://repo://nest'],
      ['https', 'profile://me', 'https://profile://me'],
      ['gateway', 'profile://me', 'gateway://profile://me'],
      // A prefix holding a scheme and a colon leaves an opaque path, which parses.
      ['a:b', 'doc://a', 'a:b://doc://a'],
    ])('keeps prefix %s with upstream URI %s as %s', (prefix, upstreamUri, expected) => {
      expect(toGatewayResourceUri(prefix, upstreamUri)).toBe(expected);
    });

    it.each([
      // The prefix cannot be a URI scheme.
      ['back_office', 'profile://me', 'gateway:back_office:profile%3A%2F%2Fme'],
      [
        'back_office',
        'file:///reports/q3.txt',
        'gateway:back_office:file%3A%2F%2F%2Freports%2Fq3.txt',
      ],
      ['2fa', 'codes://current', 'gateway:2fa:codes%3A%2F%2Fcurrent'],
      ['my api/v2', 'doc://a', 'gateway:my%20api%2Fv2:doc%3A%2F%2Fa'],
      ['a?b', 'doc://a', 'gateway:a%3Fb:doc%3A%2F%2Fa'],
      // The text after the upstream scheme reads as a port.
      ['catalog', 'urn:isbn:9780131103627', 'gateway:catalog:urn%3Aisbn%3A9780131103627'],
      ['crm', 'tel:+15550100', 'gateway:crm:tel%3A%2B15550100'],
      ['crm', 'data:text/plain,hi', 'gateway:crm:data%3Atext%2Fplain%2Chi'],
      ['crm', 'item:99999', 'gateway:crm:item%3A99999'],
      // The upstream URI cannot be an authority.
      ['crm', 'my file', 'gateway:crm:my%20file'],
      // A special scheme checks its host.
      ['https', 'urn:isbn:1', 'gateway:https:urn%3Aisbn%3A1'],
      ['file', 'profile://me', 'gateway:file:profile%3A%2F%2Fme'],
      // The fallback scheme itself as a prefix.
      ['gateway', 'urn:isbn:1', 'gateway:gateway:urn%3Aisbn%3A1'],
      // A gateway behind a gateway.
      [
        'inner',
        'gateway:back_office:profile%3A%2F%2Fme',
        'gateway:inner:gateway%3Aback_office%3Aprofile%253A%252F%252Fme',
      ],
      ['back_office', '..', 'gateway:back_office:..'],
      ['back_office', 'docs/../é ñ', 'gateway:back_office:docs%2F..%2F%C3%A9%20%C3%B1'],
    ])('lists prefix %s with upstream URI %s as %s', (prefix, upstreamUri, expected) => {
      const uri = toGatewayResourceUri(prefix, upstreamUri);

      expect(uri).toBe(expected);
      // A valid URL that parsing leaves unchanged.
      expect(new URL(uri).href).toBe(uri);
    });

    it('lists the upstream URI itself without a prefix when it is a valid URL', () => {
      expect(toGatewayResourceUri('', 'file:///data.json')).toBe('file:///data.json');
      expect(toGatewayResourceUri(undefined, 'urn:isbn:1')).toBe('urn:isbn:1');
    });

    it('uses the fallback form without a prefix when the upstream URI is not a valid URL', () => {
      expect(toGatewayResourceUri('', 'users/42')).toBe('gateway::users%2F42');
      expect(toGatewayResourceUri(undefined, 'users/42')).toBe('gateway::users%2F42');
      expect(new URL('gateway::users%2F42').href).toBe('gateway::users%2F42');
    });

    // Without a prefix nothing separates an upstream URI from the fallback
    // form, so one that reads as a fallback URI is not passed through.
    it.each([
      ['gateway:catalog:urn%3Aisbn%3A1', 'gateway::gateway%3Acatalog%3Aurn%253Aisbn%253A1'],
      ['gateway::users%2F42', 'gateway::gateway%3A%3Ausers%252F42'],
      ['gateway:catalog:x', 'gateway::gateway%3Acatalog%3Ax'],
      // A URL parser reads these as `gateway:catalog:x` and `gateway:catalog:%C3%A9`.
      ['GATEWAY:catalog:x', 'gateway::GATEWAY%3Acatalog%3Ax'],
      [' gateway:catalog:x', 'gateway::%20gateway%3Acatalog%3Ax'],
      ['gateway:catalog:\u00E9', 'gateway::gateway%3Acatalog%3A%C3%A9'],
    ])('lists the unprefixed upstream URI %s as %s', (upstreamUri, expected) => {
      for (const prefix of ['', undefined]) {
        const uri = toGatewayResourceUri(prefix, upstreamUri);

        expect(uri).toBe(expected);
        expect(new URL(uri).href).toBe(uri);
        expect(decodeURIComponent(uri.slice('gateway::'.length))).toBe(upstreamUri);
      }
    });

    it.each([
      'gateway:status',
      'gateway://host/path',
      'gateway:a:b:c',
      'gateway:a:b/c',
      'gateway:a:b?c',
      'gateway:a:b#c',
      'gateway:a:b c',
      'gateway:catalog:urn%3aisbn',
    ])('keeps the unprefixed upstream URI %s, which no fallback URI equals', (upstreamUri) => {
      expect(toGatewayResourceUri('', upstreamUri)).toBe(upstreamUri);
    });

    it('never gives an unprefixed upstream the fallback URI of another upstream', () => {
      const prefixes = ['catalog', 'back_office', 'gateway', '', 'a:b', 'my api'];
      const upstreamUris = ['urn:isbn:1', 'users/42', 'x y', 'gateway:catalog:urn%3Aisbn%3A1', ''];
      const fallback = new Set(
        prefixes.flatMap((prefix) =>
          upstreamUris.map((uri) => `${gatewayFallbackUriBase(prefix)}${encodeURIComponent(uri)}`),
        ),
      );

      // Each of them as the URI of an upstream without a prefix.
      const unprefixed = [...fallback].map((uri) => toGatewayResourceUri('', uri));

      for (const uri of unprefixed) {
        expect(uri.startsWith('gateway::gateway%3A')).toBe(true);
        expect(new URL(uri).href).toBe(uri);
      }
      expect(new Set(unprefixed).size).toBe(fallback.size);
      expect(toGatewayResourceUri('catalog', 'urn:isbn:1')).not.toBe(
        toGatewayResourceUri('', 'gateway:catalog:urn%3Aisbn%3A1'),
      );
    });

    it('maps back to the prefix and the upstream URI', () => {
      const uri = toGatewayResourceUri('my api/v2', 'urn:isbn:978 0131103627?x=1#top');
      const [scheme, prefix, upstreamUri, ...rest] = uri.split(':');

      expect(scheme).toBe(GATEWAY_FALLBACK_URI_SCHEME);
      expect(decodeURIComponent(prefix)).toBe('my api/v2');
      expect(decodeURIComponent(upstreamUri)).toBe('urn:isbn:978 0131103627?x=1#top');
      expect(rest).toEqual([]);
    });

    it('gives distinct URIs to prefixes that differ only in a character a scheme cannot hold', () => {
      const uris = ['back_office', 'back-office', 'back office', 'back.office', 'Back_Office'].map(
        (prefix) => toGatewayResourceUri(prefix, 'urn:isbn:1'),
      );

      expect(new Set(uris).size).toBe(uris.length);
      expect(new Set(uris.map((uri) => new URL(uri).href)).size).toBe(uris.length);
    });

    it('gives distinct URIs to distinct upstream URIs of one upstream', () => {
      const upstreamUris = [
        'urn:isbn:1',
        'urn%3Aisbn%3A1',
        'urn:isbn:1/',
        'urn:ISBN:1',
        '/urn:isbn:1',
        'back_office/urn:isbn:1',
      ];
      const uris = upstreamUris.map((uri) => toGatewayResourceUri('catalog', uri));

      expect(new Set(uris).size).toBe(uris.length);
    });

    it('never shares a URI between the two forms', () => {
      const normal = [
        ...['back_office/x', '/x', '//x', 'x', 'back_office%3Ax'].map((uri) =>
          toGatewayResourceUri('gateway', uri),
        ),
        toGatewayResourceUri('gateway:back_office', 'x'),
      ];
      const fallback = ['back_office', '/', '//', 'a b', 'gateway'].flatMap((prefix) =>
        ['urn:isbn:1', 'x y', ':x', 'back_office:x'].map((uri) =>
          toGatewayResourceUri(prefix, uri),
        ),
      );

      // Every normal-form URI contains `://`, also under the prefix `gateway`;
      // a fallback URI contains no `/` at all.
      for (const uri of normal) expect(uri).toContain('://');
      for (const uri of fallback) {
        expect(uri.startsWith('gateway:')).toBe(true);
        expect(uri).not.toContain('/');
      }
    });

    it('encodes a lone surrogate the way a URL parser reads it', () => {
      const uri = toGatewayResourceUri('back_office', 'doc://\uD800');

      expect(uri).toBe('gateway:back_office:doc%3A%2F%2F%EF%BF%BD');
      expect(new URL(uri).href).toBe(uri);
    });
  });

  describe('toGatewayResourceUriTemplate', () => {
    it.each([
      ['crm', 'notes://{id}', 'crm://notes://{id}'],
      ['crm', 'file:///logs/{name}', 'crm://file:///logs/{name}'],
      ['crm', 'users/{id}/posts{?page}', 'crm://users/{id}/posts{?page}'],
      ['crm', '{id}', 'crm://{id}'],
      // The variable sits where a port would be: numeric values are valid URLs.
      ['crm', 'item:{id}', 'crm://item:{id}'],
      ['gateway', 'notes://{id}', 'gateway://notes://{id}'],
    ])('keeps prefix %s with upstream template %s as %s', (prefix, uriTemplate, expected) => {
      expect(toGatewayResourceUriTemplate(prefix, uriTemplate)).toBe(expected);
    });

    it.each([
      ['back_office', 'notes://{id}', 'gateway:back_office:notes%3A%2F%2F{id}'],
      ['back_office', 'file:///logs/{name}', 'gateway:back_office:file%3A%2F%2F%2Flogs%2F{name}'],
      ['catalog', 'urn:isbn:{isbn}', 'gateway:catalog:urn%3Aisbn%3A{isbn}'],
      [
        'catalog',
        'urn:{kind}:{id}/pages{?page}',
        'gateway:catalog:urn%3A{kind}%3A{id}%2Fpages{?page}',
      ],
      ['back_office', '{id}', 'gateway:back_office:{id}'],
      ['back_office', '{a}{b}', 'gateway:back_office:{a}{b}'],
      ['', 'users/{id}', 'gateway::users%2F{id}'],
    ])('lists prefix %s with upstream template %s as %s', (prefix, uriTemplate, expected) => {
      expect(toGatewayResourceUriTemplate(prefix, uriTemplate)).toBe(expected);
    });

    it('lists the upstream template itself without a prefix when it can form URLs', () => {
      expect(toGatewayResourceUriTemplate('', 'notes://{id}')).toBe('notes://{id}');
      expect(toGatewayResourceUriTemplate(undefined, 'urn:isbn:{isbn}')).toBe('urn:isbn:{isbn}');
    });

    it.each([
      [
        'gateway:catalog:urn%3Aisbn%3A{isbn}',
        'gateway::gateway%3Acatalog%3Aurn%253Aisbn%253A{isbn}',
      ],
      ['gateway::users%2F{id}', 'gateway::gateway%3A%3Ausers%252F{id}'],
      ['gateway:{prefix}:{uri}', 'gateway::gateway%3A{prefix}%3A{uri}'],
      ['GATEWAY:catalog:{id}', 'gateway::GATEWAY%3Acatalog%3A{id}'],
    ])('lists the unprefixed upstream template %s as %s', (uriTemplate, expected) => {
      expect(toGatewayResourceUriTemplate('', uriTemplate)).toBe(expected);
      expect(toGatewayResourceUriTemplate(undefined, uriTemplate)).toBe(expected);
    });

    it.each(['gateway:status/{id}', 'gateway://{id}', 'gateway:a:b:{c}', '{a}:{b}:{c}'])(
      'keeps the unprefixed upstream template %s, which no fallback template equals',
      (uriTemplate) => {
        expect(toGatewayResourceUriTemplate('', uriTemplate)).toBe(uriTemplate);
      },
    );

    it('reads the variables of an unprefixed template that is itself a fallback template', () => {
      const upstreamTemplate = toGatewayResourceUriTemplate('catalog', 'urn:isbn:{isbn}');
      const gatewayTemplate = toGatewayResourceUriTemplate('', upstreamTemplate);
      const gatewayUri = expandUriTemplate(gatewayTemplate, { isbn: '9780131103627' });

      expect(gatewayTemplate).not.toBe(upstreamTemplate);
      expect(new URL(gatewayUri).href).toBe(gatewayUri);
      expect(matchUriTemplate(gatewayTemplate, gatewayUri)?.params).toEqual({
        isbn: '9780131103627',
      });
    });

    it.each([
      ['catalog', 'urn:isbn:{isbn}', { isbn: '9780131103627' }],
      ['back_office', 'notes://{id}', { id: 'release plan' }],
      ['back_office', 'notes://{id}', { id: 'a/b' }],
      ['back_office', 'notes://{id}', { id: 'a:b' }],
      ['back_office', 'notes://{id}', { id: '%2F' }],
      ['back_office', 'file:///logs/{name}', { name: 'app.log' }],
      ['catalog', 'urn:{kind}:{id}', { kind: 'isbn', id: '1' }],
    ])(
      'reads the variables of the upstream template %s %s back from an expansion with %o',
      (prefix, upstreamTemplate, params: Record<string, string>) => {
        const gatewayTemplate = toGatewayResourceUriTemplate(prefix, upstreamTemplate);
        const gatewayUri = expandUriTemplate(gatewayTemplate, params);

        expect(gatewayUri.startsWith(gatewayFallbackUriBase(prefix))).toBe(true);
        expect(new URL(gatewayUri).href).toBe(gatewayUri);
        expect(matchUriTemplate(gatewayTemplate, gatewayUri)?.params).toEqual(params);
      },
    );

    it('expands to the fallback URI of the expanded upstream template for plain values', () => {
      const gatewayTemplate = toGatewayResourceUriTemplate('catalog', 'urn:isbn:{isbn}');

      expect(expandUriTemplate(gatewayTemplate, { isbn: '9780131103627' })).toBe(
        toGatewayResourceUri('catalog', 'urn:isbn:9780131103627'),
      );
    });

    it('reads a value holding the text between two variables into the first variable', () => {
      // Literal text and values are percent-encoded alike in the fallback form.
      const gatewayTemplate = toGatewayResourceUriTemplate('back_office', 'pairs:{a}/{b}');
      const gatewayUri = expandUriTemplate(gatewayTemplate, { a: 'x', b: 'y/z' });

      expect(gatewayTemplate).toBe('gateway:back_office:pairs%3A{a}%2F{b}');
      expect(matchUriTemplate(gatewayTemplate, gatewayUri)?.params).toEqual({ a: 'x/y', b: 'z' });
    });
  });

  describe('gatewayFallbackUriBase', () => {
    it('is what every fallback URI of the upstream starts with', () => {
      expect(gatewayFallbackUriBase('back_office')).toBe('gateway:back_office:');
      expect(gatewayFallbackUriBase('my api')).toBe('gateway:my%20api:');
      expect(gatewayFallbackUriBase('')).toBe('gateway::');
      expect(toGatewayResourceUri('my api', 'a://b').startsWith('gateway:my%20api:')).toBe(true);
    });
  });
});
