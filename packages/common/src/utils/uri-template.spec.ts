import { describe, expect, it } from 'vitest';
import {
  expandUriTemplate,
  getTemplateParams,
  matchUriTemplate,
  parseUriTemplate,
} from './uri-template';

describe('parseUriTemplate', () => {
  it('should parse a template with one parameter', () => {
    const result = parseUriTemplate('/users/{id}');
    expect(result.paramNames).toEqual(['id']);
    expect(result.regex).toBeInstanceOf(RegExp);
  });

  it('should parse a template with multiple parameters', () => {
    const result = parseUriTemplate('/users/{userId}/posts/{postId}');
    expect(result.paramNames).toEqual(['userId', 'postId']);
  });

  it('should parse a template with no parameters', () => {
    const result = parseUriTemplate('/static/path');
    expect(result.paramNames).toEqual([]);
  });

  it('should generate a regex that matches the template pattern', () => {
    const { regex } = parseUriTemplate('/users/{id}');
    expect(regex.test('/users/123')).toBe(true);
    expect(regex.test('/users/')).toBe(false);
    expect(regex.test('/other/123')).toBe(false);
  });
});

describe('matchUriTemplate', () => {
  it('should match a URI and extract parameters', () => {
    const result = matchUriTemplate('/users/{id}', '/users/42');
    expect(result).toEqual({ params: { id: '42' } });
  });

  it('should match multiple parameters', () => {
    const result = matchUriTemplate('/users/{userId}/posts/{postId}', '/users/1/posts/99');
    expect(result).toEqual({ params: { userId: '1', postId: '99' } });
  });

  it('should return null for non-matching URI', () => {
    const result = matchUriTemplate('/users/{id}', '/posts/42');
    expect(result).toBeNull();
  });

  it('should decode URI-encoded parameter values', () => {
    const result = matchUriTemplate('/files/{name}', '/files/hello%20world');
    expect(result).toEqual({ params: { name: 'hello world' } });
  });
});

describe('expandUriTemplate', () => {
  it('should expand a template with parameters', () => {
    const result = expandUriTemplate('/users/{id}', { id: '42' });
    expect(result).toBe('/users/42');
  });

  it('should expand multiple parameters', () => {
    const result = expandUriTemplate('/users/{userId}/posts/{postId}', {
      userId: '1',
      postId: '99',
    });
    expect(result).toBe('/users/1/posts/99');
  });

  it('should URI-encode parameter values', () => {
    const result = expandUriTemplate('/files/{name}', {
      name: 'hello world',
    });
    expect(result).toBe('/files/hello%20world');
  });

  it('should throw on missing parameter', () => {
    expect(() => expandUriTemplate('/users/{id}', {})).toThrow(
      'Missing URI template parameter: id',
    );
  });
});

describe('getTemplateParams', () => {
  it('should return parameter names from a template', () => {
    expect(getTemplateParams('/users/{id}')).toEqual(['id']);
  });

  it('should return multiple parameter names', () => {
    expect(getTemplateParams('/users/{userId}/posts/{postId}')).toEqual(['userId', 'postId']);
  });

  it('should return empty array for no parameters', () => {
    expect(getTemplateParams('/static/path')).toEqual([]);
  });
});

describe('edge cases', () => {
  it('matchUriTemplate matches static template (no params)', () => {
    const result = matchUriTemplate('/static/path', '/static/path');
    expect(result).toEqual({ params: {} });
  });

  it('matchUriTemplate returns null for partial path match', () => {
    const result = matchUriTemplate('/users/{id}', '/users/42/extra');
    expect(result).toBeNull();
  });

  it('expandUriTemplate with no template variables returns literal string', () => {
    const result = expandUriTemplate('/static/path', {});
    expect(result).toBe('/static/path');
  });

  it('parseUriTemplate handles template with no leading slash', () => {
    const { paramNames, regex } = parseUriTemplate('users/{id}');
    expect(paramNames).toEqual(['id']);
    expect(regex.test('users/123')).toBe(true);
  });
});

describe('RFC 6570 query expansion ({?param})', () => {
  it('extracts declared query params from the URI', () => {
    const result = matchUriTemplate(
      'users/{id}{?expand,fields}',
      'users/42?expand=true&fields=name',
    );
    expect(result).toEqual({
      params: { id: '42', expand: 'true', fields: 'name' },
    });
  });

  it('ignores query params that are not declared in the template', () => {
    const result = matchUriTemplate('users/{id}{?expand}', 'users/42?expand=true&unknown=ignore');
    expect(result).toEqual({ params: { id: '42', expand: 'true' } });
  });

  it('matches when declared query params are absent from the URI', () => {
    const result = matchUriTemplate('users/{id}{?expand}', 'users/42');
    expect(result).toEqual({ params: { id: '42' } });
  });

  it('matches a path-only URI when the template declares query params', () => {
    const result = matchUriTemplate('items{?limit,offset}', 'items?limit=10&offset=0');
    expect(result).toEqual({ params: { limit: '10', offset: '0' } });
  });

  it('decodes URL-encoded query values', () => {
    const result = matchUriTemplate('search{?q}', 'search?q=hello%20world');
    expect(result).toEqual({ params: { q: 'hello world' } });
  });

  it("decodes '+' as space (form-encoded query semantics)", () => {
    const result = matchUriTemplate('search{?q}', 'search?q=hello+world');
    expect(result).toEqual({ params: { q: 'hello world' } });
  });

  it('matches literal template text as written, not as a regular expression', () => {
    expect(matchUriTemplate('reports://{year}.csv', 'reports://2024.csv')).toEqual({
      params: { year: '2024' },
    });
    expect(matchUriTemplate('reports://{year}.csv', 'reports://2024Xcsv')).toBeNull();
    expect(matchUriTemplate('gh-v2+x://notes://{id}', 'gh-v2+x://notes://42')).toEqual({
      params: { id: '42' },
    });
    expect(matchUriTemplate('docs://(v2)/{id}', 'docs://(v2)/intro')).toEqual({
      params: { id: 'intro' },
    });
    expect(matchUriTemplate('wiki://a|b/{id}', 'wiki://a/x')).toBeNull();
  });

  it('expandUriTemplate strips {?...} blocks (path-only expansion)', () => {
    const result = expandUriTemplate('users/{id}{?expand}', { id: '42' });
    expect(result).toBe('users/42');
  });

  it('getTemplateParams returns path then query param names', () => {
    expect(getTemplateParams('users/{id}{?expand,fields}')).toEqual(['id', 'expand', 'fields']);
  });
});
