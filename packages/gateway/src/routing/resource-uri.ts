/**
 * The URIs the gateway lists upstream resources and resource templates under.
 *
 * The normal form is `{prefix}://{upstream URI}`. Resource handlers receive
 * the requested URI as a `URL`, so a listed URI has to be a valid URL to be
 * readable. When the normal form is not one, because the prefix cannot be a
 * URI scheme (`back_office`) or the upstream URI does not read as an authority
 * (`urn:isbn:123`, where `isbn:123` would be a port), the resource is listed
 * in the fallback form instead:
 *
 *     gateway:{prefix}:{upstream URI}
 *
 * with both parts percent-encoded by `encodeURIComponent`. That form is a
 * valid URL for every prefix and every upstream URI, and a URL parser returns
 * it unchanged: there is no authority to lowercase and no hierarchical path to
 * resolve dot segments in. It cannot equal a URI of the normal form, which
 * always contains `://`, while a fallback URI contains no `/` at all. Neither
 * encoded part contains a raw `:`, so the one after the prefix separates the
 * two unambiguously.
 *
 * An upstream with an empty prefix has no `{prefix}://` in front of its URIs,
 * so one of them can have the shape of the fallback form itself, typically
 * when that upstream is another gateway. Such a URI is not passed through: it
 * is listed in the fallback form of the empty prefix (`gateway::...`), which
 * keeps the fallback URIs of the other upstreams theirs alone.
 */

/** Scheme of the fallback form. */
export const GATEWAY_FALLBACK_URI_SCHEME = 'gateway';

const TEMPLATE_EXPRESSION = /\{[^}]*\}/g;
const TEMPLATE_PARTS = /(\{[^}]*\})/;

/** The URI as a URL parser returns it, or `undefined` when it is not a valid URL. */
function parsedUrl(uri: string): string | undefined {
  try {
    return new URL(uri).href;
  } catch {
    return undefined;
  }
}

function isLoneSurrogate(character: string): boolean {
  return character.length === 1 && character >= '\uD800' && character <= '\uDFFF';
}

function encodePart(text: string): string {
  try {
    return encodeURIComponent(text);
  } catch {
    // `encodeURIComponent` refuses a lone surrogate. A URL parser reads one as
    // U+FFFD, so it is encoded as that.
    return encodeURIComponent(
      Array.from(text, (character) => (isLoneSurrogate(character) ? '\uFFFD' : character)).join(''),
    );
  }
}

/** Whether the text is what `encodePart` returns for some input. */
function isEncodedPart(text: string): boolean {
  try {
    return encodePart(decodeURIComponent(text)) === text;
  } catch {
    return false;
  }
}

/** Whether a parsed URL is one the fallback form produces for some prefix and upstream URI. */
function hasFallbackShape(href: string): boolean {
  const [scheme, ...parts] = href.split(':');
  return scheme === GATEWAY_FALLBACK_URI_SCHEME && parts.length === 2 && parts.every(isEncodedPart);
}

/**
 * Whether a URI of the normal form can be listed as it is: it is a valid URL
 * and a URL parser does not read it as a fallback URI. Only an upstream with
 * an empty prefix can fail the second condition, since every other URI of the
 * normal form contains `://`.
 */
function isListableAsIs(href: string | undefined): boolean {
  return href !== undefined && !hasFallbackShape(href);
}

function normalForm(prefix: string | undefined, upstreamUri: string): string {
  return prefix ? `${prefix}://${upstreamUri}` : upstreamUri;
}

/**
 * What every fallback URI of an upstream starts with: `gateway:{prefix}:`,
 * with the prefix percent-encoded.
 */
export function gatewayFallbackUriBase(prefix: string | undefined): string {
  return `${GATEWAY_FALLBACK_URI_SCHEME}:${encodePart(prefix ?? '')}:`;
}

/**
 * The URI the gateway lists an upstream resource under: `{prefix}://{uri}`
 * (the upstream URI itself for an empty prefix) when that is a valid URL that
 * does not read as a fallback URI, the fallback form otherwise.
 */
export function toGatewayResourceUri(prefix: string | undefined, upstreamUri: string): string {
  const uri = normalForm(prefix, upstreamUri);
  return isListableAsIs(parsedUrl(uri))
    ? uri
    : `${gatewayFallbackUriBase(prefix)}${encodePart(upstreamUri)}`;
}

/**
 * Whether a template of the normal form can be listed as it is: URIs under it
 * can be valid URLs, and it does not read as a fallback template. A template
 * is not a URL itself, so it is parsed with a letter and with a digit in place
 * of every expression: `crm://notes://{id}` parses either way,
 * `crm://item:{id}` only with a digit (the variable sits where a port would
 * be), and `catalog://urn:isbn:{isbn}` not at all.
 */
function isTemplateListableAsIs(uriTemplate: string): boolean {
  const parsed = ['x', '1']
    .map((value) => parsedUrl(uriTemplate.replace(TEMPLATE_EXPRESSION, value)))
    .filter((href) => href !== undefined);
  return parsed.length > 0 && parsed.every(isListableAsIs);
}

/**
 * The URI template the gateway lists an upstream resource template under:
 * `{prefix}://{template}` when its expansions can be valid URLs and it does
 * not read as a fallback template, the fallback form otherwise. In the fallback form the literal text is percent-encoded
 * and the expressions are kept as written, so the variables of a URI under
 * the listed template are those of the upstream template.
 *
 * A client percent-encodes variable values the same way, so literal text and
 * values are no longer told apart by their encoding: under
 * `gateway:crm:{a}%2F{b}` (upstream `{a}/{b}`), a value containing `/` reads
 * as part of the first variable.
 */
export function toGatewayResourceUriTemplate(
  prefix: string | undefined,
  upstreamUriTemplate: string,
): string {
  const uriTemplate = normalForm(prefix, upstreamUriTemplate);
  if (isTemplateListableAsIs(uriTemplate)) return uriTemplate;

  // Splitting on a pattern with one capture group alternates literal text
  // (even indexes) with expressions (odd indexes).
  const encoded = upstreamUriTemplate
    .split(TEMPLATE_PARTS)
    .map((part, index) => (index % 2 === 1 ? part : encodePart(part)))
    .join('');
  return `${gatewayFallbackUriBase(prefix)}${encoded}`;
}
