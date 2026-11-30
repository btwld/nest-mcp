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
 */

/** Scheme of the fallback form. */
export const GATEWAY_FALLBACK_URI_SCHEME = 'gateway';

const TEMPLATE_EXPRESSION = /\{[^}]*\}/g;
const TEMPLATE_PARTS = /(\{[^}]*\})/;

function isValidUrl(uri: string): boolean {
  try {
    new URL(uri);
    return true;
  } catch {
    return false;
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
 * (the upstream URI itself for an empty prefix) when that is a valid URL, the
 * fallback form otherwise.
 */
export function toGatewayResourceUri(prefix: string | undefined, upstreamUri: string): string {
  const uri = normalForm(prefix, upstreamUri);
  return isValidUrl(uri) ? uri : `${gatewayFallbackUriBase(prefix)}${encodePart(upstreamUri)}`;
}

/**
 * Whether URIs under a template can be valid URLs. A template is not a URL
 * itself, so it is parsed with a letter and with a digit in place of every
 * expression: `crm://notes://{id}` parses either way, `crm://item:{id}` only
 * with a digit (the variable sits where a port would be), and
 * `catalog://urn:isbn:{isbn}` not at all.
 */
function canExpandToValidUrl(uriTemplate: string): boolean {
  return ['x', '1'].some((value) => isValidUrl(uriTemplate.replace(TEMPLATE_EXPRESSION, value)));
}

/**
 * The URI template the gateway lists an upstream resource template under:
 * `{prefix}://{template}` when its expansions can be valid URLs, the fallback
 * form otherwise. In the fallback form the literal text is percent-encoded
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
  if (canExpandToValidUrl(uriTemplate)) return uriTemplate;

  // Splitting on a pattern with one capture group alternates literal text
  // (even indexes) with expressions (odd indexes).
  const encoded = upstreamUriTemplate
    .split(TEMPLATE_PARTS)
    .map((part, index) => (index % 2 === 1 ? part : encodePart(part)))
    .join('');
  return `${gatewayFallbackUriBase(prefix)}${encoded}`;
}
