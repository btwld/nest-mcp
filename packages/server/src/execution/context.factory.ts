import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type {
  McpAuthenticatedUser,
  McpCreateMessage,
  McpExecutionContext,
  McpProgress,
  McpRoot,
  McpSamplingParams,
  McpSamplingParamsWithTools,
  McpSamplingResult,
  McpSamplingResultWithTools,
  McpTransportType,
} from '@nest-mcp/common';
import { Injectable, Logger } from '@nestjs/common';

/** Options that tie a server-to-client request to the client request being handled. */
export interface RelatedRequestOptions {
  relatedRequestId?: string | number;
  signal?: AbortSignal;
}

/**
 * Build the `createMessage` (sampling) function exposed on the execution
 * context. `requestOptions` ties the server-to-client request to the client
 * request being handled, so Streamable HTTP delivers it on that request's
 * response stream and cancelling the request cancels the sampling call.
 */
export function buildCreateMessage(
  server: McpServer,
  requestOptions?: RelatedRequestOptions,
): McpCreateMessage {
  const createMessage = async (
    params: McpSamplingParams | McpSamplingParamsWithTools,
  ): Promise<McpSamplingResult | McpSamplingResultWithTools> => {
    const capabilities = server.server.getClientCapabilities();
    if (!capabilities?.sampling) {
      throw new Error('Connected client does not support sampling');
    }
    // `thisServer` / `allServers` may only be sent to clients that declare the
    // `sampling.context` capability; leave the field out otherwise (it then
    // defaults to `none`).
    const { includeContext, ...rest } = params;
    const sendContext =
      includeContext !== undefined &&
      (includeContext === 'none' || Boolean(capabilities.sampling.context));
    const request = sendContext ? { ...rest, includeContext } : rest;

    const result = await server.server.createMessage(
      request as Parameters<typeof server.server.createMessage>[0],
      requestOptions,
    );
    return {
      role: result.role,
      content: result.content as McpSamplingResultWithTools['content'],
      model: result.model,
      stopReason: result.stopReason,
    };
  };
  return createMessage as McpCreateMessage;
}

/**
 * Build the `listRoots` function exposed on the execution context. The SDK
 * rejects the request when the client did not declare the `roots` capability.
 */
export function buildListRoots(
  server: McpServer,
  requestOptions?: RelatedRequestOptions,
): (options?: { signal?: AbortSignal }) => Promise<McpRoot[]> {
  return async (options) => {
    const result = await server.server.listRoots(undefined, {
      ...requestOptions,
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    return result.roots as McpRoot[];
  };
}

@Injectable()
export class McpContextFactory {
  createContext(options: {
    sessionId: string;
    transport: McpTransportType;
    request?: unknown;
    user?: McpAuthenticatedUser;
    progressCallback?: (progress: McpProgress) => Promise<void>;
    signal?: AbortSignal;
    mcpServer?: McpServer;
    notifyResourceUpdated?: (uri: string) => Promise<void>;
  }): McpExecutionContext {
    const logger = new Logger(`MCP:${options.sessionId.slice(0, 8)}`);
    const loggerName = `MCP:${options.sessionId.slice(0, 8)}`;
    const server = options.mcpServer;
    // `logging/setLevel` stores the client's level keyed by the TRANSPORT
    // session id (SDK `Server`). Pass the same key on every message or the
    // SDK's per-session level filtering never applies.
    const transportSessionId = () => server?.server?.transport?.sessionId;

    return {
      sessionId: options.sessionId,
      transport: options.transport,
      request: options.request,
      user: options.user,
      metadata: {},
      signal: options.signal,
      reportProgress: options.progressCallback ?? (async () => {}),
      ...(options.notifyResourceUpdated
        ? { notifyResourceUpdated: options.notifyResourceUpdated }
        : {}),
      ...(server
        ? { createMessage: buildCreateMessage(server), listRoots: buildListRoots(server) }
        : {}),
      log: {
        debug: (message, data) => {
          logger.debug(message, data);
          server
            ?.sendLoggingMessage(
              {
                level: 'debug',
                logger: loggerName,
                data: data ? { message, ...data } : message,
              },
              transportSessionId(),
            )
            .catch(() => {});
        },
        info: (message, data) => {
          logger.log(message, data);
          server
            ?.sendLoggingMessage(
              {
                level: 'info',
                logger: loggerName,
                data: data ? { message, ...data } : message,
              },
              transportSessionId(),
            )
            .catch(() => {});
        },
        warn: (message, data) => {
          logger.warn(message, data);
          server
            ?.sendLoggingMessage(
              {
                level: 'warning',
                logger: loggerName,
                data: data ? { message, ...data } : message,
              },
              transportSessionId(),
            )
            .catch(() => {});
        },
        error: (message, data) => {
          logger.error(message, data);
          server
            ?.sendLoggingMessage(
              {
                level: 'error',
                logger: loggerName,
                data: data ? { message, ...data } : message,
              },
              transportSessionId(),
            )
            .catch(() => {});
        },
      },
    };
  }
}
