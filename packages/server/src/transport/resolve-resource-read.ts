import { UriTemplate } from '@modelcontextprotocol/sdk/shared/uriTemplate.js';
import { matchUriTemplate } from '@nest-mcp/common';
import type {
  McpRegistryService,
  RegisteredResource,
  RegisteredResourceTemplate,
} from '../discovery/registry.service';
import type { ResourceTemplateMatch } from '../execution/executor.service';

/** What a `resources/read` request resolves to. */
export interface ResolvedResourceRead {
  /**
   * The URI to read: the registered URI of a resource, or the form of the
   * requested URI that matched a resource template.
   */
  uri: string;
  /** The matched template and its variables, when `uri` matched a template. */
  match?: ResourceTemplateMatch;
}

type ResourceRegistry = Pick<
  McpRegistryService,
  'getResource' | 'getAllResources' | 'getAllResourceTemplates'
>;

type TemplateVariables = ResourceTemplateMatch['variables'];

/**
 * The form a URL parser gives a URI (`new URL(uri).href`), or `undefined` when
 * the URI is not a valid URL. Parsing is not the identity: it drops an empty
 * port (`a://b://c` becomes `a://b//c`), lowercases the scheme, resolves dot
 * segments and percent-encodes.
 */
export function normalizeResourceUri(uri: string): string | undefined {
  try {
    return new URL(uri).href;
  } catch {
    return undefined;
  }
}

const TEMPLATE_EXPRESSION = /\{[^}]*\}/g;
/** Stands in for a template expression while the text around it is normalized. */
const PLACEHOLDER_PREFIX = 'uritemplateexpression';
const PLACEHOLDER = new RegExp(`${PLACEHOLDER_PREFIX}(\\d+)x`, 'g');

/**
 * The template that the normalized forms of its expansions match: the
 * literal text is normalized like a URI, the expressions are kept as written.
 * `undefined` when the literal text does not form a valid URL, or when
 * normalizing it would drop an expression.
 */
export function normalizeResourceUriTemplate(uriTemplate: string): string | undefined {
  if (uriTemplate.toLowerCase().includes(PLACEHOLDER_PREFIX)) return undefined;
  const expressions: string[] = [];
  const literal = uriTemplate.replace(TEMPLATE_EXPRESSION, (expression) => {
    expressions.push(expression);
    return `${PLACEHOLDER_PREFIX}${expressions.length - 1}x`;
  });
  const normalized = normalizeResourceUri(literal);
  // Dot-segment resolution can swallow an expression (`a://b/{c}/..`).
  if (
    normalized === undefined ||
    (normalized.match(PLACEHOLDER)?.length ?? 0) !== expressions.length
  ) {
    return undefined;
  }
  return normalized.replace(
    PLACEHOLDER,
    (_placeholder, index: string) => expressions[Number(index)],
  );
}

/** One template text and the SDK's matcher for it. */
interface TemplatePattern {
  uriTemplate: string;
  sdk?: UriTemplate;
}

interface CompiledTemplate {
  registered: TemplatePattern;
  /** Present when normalizing the template changes it. */
  normalized?: TemplatePattern;
}

function toPattern(uriTemplate: string): TemplatePattern {
  try {
    return { uriTemplate, sdk: new UriTemplate(uriTemplate) };
  } catch {
    return { uriTemplate };
  }
}

/**
 * Variables of `uri` under a template according to the SDK's matcher, which
 * decides whether a template matches, as it did when the SDK dispatched reads.
 */
function sdkVariables(pattern: TemplatePattern, uri: string): TemplateVariables | undefined {
  try {
    return pattern.sdk?.match(uri) ?? undefined;
  } catch {
    // The SDK refuses over-long input.
    return undefined;
  }
}

/** Percent-decoded variables from the built-in matcher, when it parses the template. */
function decodedVariables(pattern: TemplatePattern, uri: string): TemplateVariables | undefined {
  try {
    return matchUriTemplate(pattern.uriTemplate, uri)?.params;
  } catch {
    // A malformed percent-escape.
    return undefined;
  }
}

const normalizedUris = new WeakMap<RegisteredResource, string | undefined>();
const compiledTemplates = new WeakMap<RegisteredResourceTemplate, CompiledTemplate>();

function normalizedUriOf(resource: RegisteredResource): string | undefined {
  if (!normalizedUris.has(resource)) {
    normalizedUris.set(resource, normalizeResourceUri(resource.uri));
  }
  return normalizedUris.get(resource);
}

function compile(template: RegisteredResourceTemplate): CompiledTemplate {
  let compiled = compiledTemplates.get(template);
  if (!compiled) {
    const normalized = normalizeResourceUriTemplate(template.uriTemplate);
    compiled = {
      registered: toPattern(template.uriTemplate),
      ...(normalized !== undefined && normalized !== template.uriTemplate
        ? { normalized: toPattern(normalized) }
        : {}),
    };
    compiledTemplates.set(template, compiled);
  }
  return compiled;
}

/** First template, in registration order, whose registered text matches `uri`. */
function matchRegistered(
  templates: CompiledTemplate[],
  uri: string,
): ResolvedResourceRead | undefined {
  for (const { registered } of templates) {
    const variables = sdkVariables(registered, uri);
    if (variables) return { uri, match: { uriTemplate: registered.uriTemplate, variables } };
  }
  return undefined;
}

/** First template whose normalized text matches the normalized request. */
function matchNormalized(
  templates: CompiledTemplate[],
  normalized: string,
): ResolvedResourceRead | undefined {
  for (const template of templates) {
    if (!template.normalized) continue;
    const variables = sdkVariables(template.normalized, normalized);
    if (!variables) continue;
    // The registered text does not match `normalized`, so the executor cannot
    // derive the variables itself: hand them over decoded, as it would.
    return {
      uri: normalized,
      match: {
        uriTemplate: template.registered.uriTemplate,
        variables: decodedVariables(template.normalized, normalized) ?? variables,
      },
    };
  }
  return undefined;
}

/** A resource declared under a URI that normalization changes. */
function findDeclaredResource(
  registry: ResourceRegistry,
  requested: string,
  normalized: string,
): RegisteredResource | undefined {
  return (
    registry.getResource(requested) ??
    registry.getAllResources().find((resource) => normalizedUriOf(resource) === normalized)
  );
}

/**
 * Resolve the URI of a `resources/read` request to a registered resource or
 * resource template.
 *
 * Registered URIs are kept exactly as they were declared, while clients may
 * send a URI as listed or in the form their URL parser gives it. The request
 * is resolved in this order:
 *
 * 1. Its normalized form against the registered text, resources before
 *    templates. This is how the SDK matches a read, so every read it resolves
 *    is resolved the same way here.
 * 2. A resource declared under a URI that normalization changes
 *    (`a://b://c`): the request as sent, then the normalized forms of both
 *    sides for a client that normalizes before sending.
 * 3. A template whose text normalization changes, by the normalized forms of
 *    both sides.
 *
 * Template variables always come from the normalized request, so a handler
 * never sees `.` or `..` segments that a URL parser would have resolved.
 *
 * A request that is not a valid URL can only stand for a registration with
 * that exact text; the executor refuses to read it and says why.
 */
export function resolveResourceRead(
  registry: ResourceRegistry,
  requested: string,
): ResolvedResourceRead | undefined {
  const templates = () => registry.getAllResourceTemplates().map(compile);
  const normalized = normalizeResourceUri(requested);
  if (normalized === undefined) {
    const declared = registry.getResource(requested);
    return declared ? { uri: declared.uri } : matchRegistered(templates(), requested);
  }

  const registered = registry.getResource(normalized);
  if (registered) return { uri: registered.uri };
  const compiled = templates();
  const underTemplate = matchRegistered(compiled, normalized);
  if (underTemplate) return underTemplate;

  const declared = findDeclaredResource(registry, requested, normalized);
  if (declared) return { uri: declared.uri };
  return matchNormalized(compiled, normalized);
}
