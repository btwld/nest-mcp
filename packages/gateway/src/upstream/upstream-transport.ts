import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { assertUpstreamAuthConfig } from './upstream-credentials';
import type { UpstreamConfig, UpstreamCredentials } from './upstream.interface';

interface HttpTransportOptions {
  requestInit?: RequestInit;
  authProvider?: OAuthClientProvider;
  fetch?: FetchLike;
}

/**
 * Build the SDK client transport for an upstream.
 *
 * Without `credentials` this is the gateway's shared connection, which
 * carries the upstream's own `headers`, `authProvider` and `fetch`. With
 * `credentials` it is a per-caller connection, which carries those
 * credentials and nothing from the upstream's static ones.
 */
export function createUpstreamTransport(
  config: UpstreamConfig,
  credentials?: UpstreamCredentials,
): Transport {
  assertUpstreamAuthConfig(config);

  switch (config.transport) {
    case 'stdio': {
      if (credentials) {
        throw new Error(
          `Upstream "${config.name}" uses stdio transport, which does not support per-caller connections`,
        );
      }
      if (!config.command) {
        throw new Error(
          `Upstream "${config.name}" uses stdio transport but is missing required "command" field`,
        );
      }
      return new StdioClientTransport({
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
      });
    }
    case 'streamable-http': {
      const url = requireUrl(config);
      const options = httpTransportOptions(credentials ?? config);
      return options
        ? new StreamableHTTPClientTransport(url, options)
        : new StreamableHTTPClientTransport(url);
    }
    case 'sse': {
      const url = requireUrl(config);
      const options = httpTransportOptions(credentials ?? config);
      return options ? new SSEClientTransport(url, options) : new SSEClientTransport(url);
    }
    default:
      throw new Error(`Unsupported upstream transport: ${config.transport}`);
  }
}

function requireUrl(config: UpstreamConfig): URL {
  if (!config.url) {
    throw new Error(
      `Upstream "${config.name}" uses ${config.transport} transport but is missing required "url" field`,
    );
  }
  return new URL(config.url);
}

/** SDK transport options for a set of credentials, or `undefined` when there are none. */
function httpTransportOptions(credentials: UpstreamCredentials): HttpTransportOptions | undefined {
  const options: HttpTransportOptions = {};
  if (credentials.headers && Object.keys(credentials.headers).length > 0) {
    options.requestInit = { headers: { ...credentials.headers } };
  }
  if (credentials.authProvider) options.authProvider = credentials.authProvider;
  if (credentials.fetch) options.fetch = credentials.fetch;
  return Object.keys(options).length > 0 ? options : undefined;
}
