/** Options controlling `Host` / `Origin` validation (DNS-rebinding protection). */
export interface HostOriginOptions {
  enableDnsRebindingProtection?: boolean;
  allowedHosts?: string[];
  allowedOrigins?: string[];
}

type HeaderBag = Record<string, string | string[] | undefined> | undefined;

function headerValue(headers: HeaderBag, name: string): string | undefined {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Validate the `Host` and `Origin` request headers the same way the SDK's
 * Streamable HTTP transport does: only when protection is enabled, the `Host`
 * header must be listed in `allowedHosts` (when configured) and an `Origin`
 * header, if the request carries one, must be listed in `allowedOrigins`
 * (when configured). Returns the reason the request is rejected, or
 * `undefined` when it is acceptable.
 */
export function validateHostAndOrigin(
  headers: HeaderBag,
  options: HostOriginOptions | undefined,
): string | undefined {
  if (!options?.enableDnsRebindingProtection) return undefined;

  if (options.allowedHosts?.length) {
    const host = headerValue(headers, 'host');
    if (!host || !options.allowedHosts.includes(host)) {
      return `Invalid Host header: ${host}`;
    }
  }

  if (options.allowedOrigins?.length) {
    const origin = headerValue(headers, 'origin');
    if (origin && !options.allowedOrigins.includes(origin)) {
      return `Invalid Origin header: ${origin}`;
    }
  }

  return undefined;
}
