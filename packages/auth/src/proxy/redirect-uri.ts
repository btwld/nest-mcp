/** Hosts whose `http:` redirect URIs are loopback redirects (RFC 8252 §7.3, §8.3). */
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "[::1]", "localhost"]);

function parse(value: string): URL | undefined {
	try {
		return new URL(value);
	} catch {
		return undefined;
	}
}

function isLoopbackRedirect(url: URL): boolean {
	return (
		url.protocol === "http:" &&
		LOOPBACK_HOSTNAMES.has(url.hostname) &&
		url.username === "" &&
		url.password === "" &&
		url.hash === ""
	);
}

/**
 * Whether a client may use `presented` as its redirect URI: an exact match of
 * a registered one, or a loopback redirect (`http:` on 127.0.0.1, `[::1]` or
 * `localhost`) that differs from a registered loopback redirect only in its
 * port. RFC 8252 §7.3 requires any port for loopback redirects, since a native
 * app binds whichever port is free when the authorization starts.
 */
export function isRegisteredRedirectUri(registered: readonly string[], presented: string): boolean {
	if (registered.includes(presented)) return true;
	const url = parse(presented);
	if (url === undefined || !isLoopbackRedirect(url)) return false;
	return registered.some((candidate) => {
		const allowed = parse(candidate);
		return (
			allowed !== undefined &&
			isLoopbackRedirect(allowed) &&
			allowed.hostname === url.hostname &&
			allowed.pathname === url.pathname &&
			allowed.search === url.search
		);
	});
}
