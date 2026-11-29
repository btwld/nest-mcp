import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import type { McpAuthInfo, McpExecutionContext, McpModuleOptions } from '@nest-mcp/common';
import { MCP_OPTIONS, McpTransportType } from '@nest-mcp/common';
import { Inject, Injectable, Logger, type OnModuleDestroy, Optional } from '@nestjs/common';
import {
  DEFAULT_PING_INTERVAL,
  DEFAULT_SSE_ENDPOINT,
  DEFAULT_SSE_MESSAGES_ENDPOINT,
} from '../../constants/module.constants';
import type {
  RegisteredPrompt,
  RegisteredResource,
  RegisteredResourceTemplate,
  RegisteredTool,
} from '../../discovery/registry.service';
import { McpRegistryService } from '../../discovery/registry.service';
import { McpContextFactory } from '../../execution/context.factory';
import { McpExecutorService } from '../../execution/executor.service';
import { ExecutionPipelineService } from '../../execution/pipeline.service';
import { createMcpServer } from '../../server/server.factory';
import { ResourceSubscriptionManager } from '../../subscription/resource-subscription.manager';
import { TaskManager } from '../../task/task.manager';
import { validateHostAndOrigin } from '../host-origin.util';
import type { HttpResponse } from '../http-response.interface';
import { rawRequestOf, rawResponseOf } from '../raw-http.util';
import {
  registerHandlers,
  registerPromptOnServer,
  registerResourceOnServer,
  registerResourceTemplateOnServer,
  registerToolOnServer,
} from '../register-handlers';
import type { SdkHandle } from '../register-handlers';

/**
 * Strip trailing slashes with a linear scan — the URL is client-controlled, so
 * a backtracking pattern such as `/\/+$/` must not run over it.
 */
function stripTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end--;
  return path.slice(0, end);
}

/**
 * Derive the messages-endpoint path advertised to the client in the SSE
 * `endpoint` event. When the app mounts controllers behind a path prefix
 * (`app.setGlobalPrefix`, `RouterModule`), the incoming SSE request path
 * carries that prefix — the advertised messages path must carry it too or
 * clients POST their JSON-RPC messages to the unprefixed (404) route.
 *
 * Exported for tests.
 */
export function resolveMessagesPath(
  req: unknown,
  sseEndpoint: string,
  messagesEndpoint: string,
): string {
  const messagesPath = messagesEndpoint.startsWith('/') ? messagesEndpoint : `/${messagesEndpoint}`;
  const r = req as
    | { originalUrl?: string; url?: string; raw?: { originalUrl?: string; url?: string } }
    | undefined;
  const rawUrl = r?.originalUrl ?? r?.raw?.originalUrl ?? r?.url ?? r?.raw?.url;
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return messagesPath;

  const path = stripTrailingSlashes(rawUrl.split('?')[0]);
  const ssePath = sseEndpoint.startsWith('/') ? sseEndpoint : `/${sseEndpoint}`;
  if (path === ssePath || !path.endsWith(ssePath)) return messagesPath;

  return `${path.slice(0, -ssePath.length)}${messagesPath}`;
}

/** The parts of an Express/Fastify request the SSE service reads. */
interface SseRequest {
  headers?: Record<string, string | string[] | undefined>;
  /** Verified bearer identity set by `McpBearerGuard`. */
  auth?: McpAuthInfo;
}

@Injectable()
export class SseService implements OnModuleDestroy {
  private readonly logger = new Logger(SseService.name);
  private readonly transports = new Map<string, SSEServerTransport>();
  private readonly servers = new Map<string, McpServer>();
  private readonly contexts = new Map<string, McpExecutionContext>();
  private readonly pingIntervals = new Map<string, NodeJS.Timeout>();
  /** SDK handles per session, keyed by item name/uri for removal. */
  private readonly sdkHandles = new Map<string, Map<string, SdkHandle>>();
  /** Principal each session was opened by (oauth session binding). */
  private readonly sessionAuth = new Map<string, { sub?: string; clientId: string }>();

  private readonly registryListeners: Array<{
    event: string;
    listener: (...args: unknown[]) => void;
  }> = [];

  constructor(
    @Inject(MCP_OPTIONS) private readonly options: McpModuleOptions,
    private readonly registry: McpRegistryService,
    private readonly executor: McpExecutorService,
    private readonly pipeline: ExecutionPipelineService,
    private readonly contextFactory: McpContextFactory,
    @Optional() private readonly subscriptionManager?: ResourceSubscriptionManager,
    @Optional() private readonly taskManager?: TaskManager,
  ) {
    this.subscribeToRegistryEvents();
  }

  async createConnection(req: unknown, res: unknown): Promise<void> {
    if (this.rejectInvalidHostOrOrigin(req, res)) return;

    const messagesEndpoint =
      this.options.transportOptions?.sse?.messagesEndpoint ?? DEFAULT_SSE_MESSAGES_ENDPOINT;
    const sseEndpoint = this.options.transportOptions?.sse?.endpoint ?? DEFAULT_SSE_ENDPOINT;
    const advertisedPath = resolveMessagesPath(req, sseEndpoint, messagesEndpoint);

    // The SDK writes the event stream directly — hand it the raw Node response
    // (Fastify's reply wrapper is not a ServerResponse).
    const rawRes = rawResponseOf(res);
    const sse = this.options.transportOptions?.sse;
    const transport = new SSEServerTransport(advertisedPath, rawRes, {
      enableDnsRebindingProtection: sse?.enableDnsRebindingProtection ?? false,
      allowedHosts: sse?.allowedHosts,
      allowedOrigins: sse?.allowedOrigins,
    });
    const sessionId = transport.sessionId;

    const server = createMcpServer(this.registry, this.options, this.taskManager);
    const subMgr = this.subscriptionManager;
    const ctx = this.contextFactory.createContext({
      sessionId,
      transport: McpTransportType.SSE,
      request: req,
      mcpServer: server,
      notifyResourceUpdated: subMgr ? (uri) => subMgr.notifyResourceUpdated(uri) : undefined,
    });

    registerHandlers(
      server,
      this.registry,
      this.pipeline,
      ctx,
      this.options,
      this.subscriptionManager,
    );

    this.transports.set(sessionId, transport);
    this.servers.set(sessionId, server);
    this.contexts.set(sessionId, ctx);
    this.sdkHandles.set(sessionId, new Map());

    // Remember who opened the session, so only that principal can post to it.
    const auth = (req as SseRequest).auth;
    if (sse?.oauth?.enabled && sse.oauth.bindSessionToUser !== false && auth) {
      this.sessionAuth.set(sessionId, {
        sub: auth.extra?.sub as string | undefined,
        clientId: auth.clientId,
      });
    }

    // Setup ping — written to the raw stream, same channel the SDK uses.
    const pingInterval = this.options.transportOptions?.sse?.pingInterval ?? DEFAULT_PING_INTERVAL;
    if (pingInterval > 0) {
      const interval = setInterval(() => {
        try {
          rawRes.write(':ping\n\n');
        } catch {
          clearInterval(interval);
        }
      }, pingInterval);
      this.pingIntervals.set(sessionId, interval);
    }

    // Cleanup on close — the raw response emits 'close' on both frameworks.
    rawRes.on('close', () => this.cleanupSession(sessionId));

    await server.connect(transport);
    this.logger.log(`SSE connection: ${sessionId}`);
  }

  async handleMessage(req: unknown, res: unknown, parsedBody?: unknown): Promise<void> {
    if (this.rejectInvalidHostOrOrigin(req, res)) return;

    const reqObj = req as { url: string; headers: { host: string } };
    const url = new URL(reqObj.url, `http://${reqObj.headers.host}`);
    const sessionId = url.searchParams.get('sessionId');

    if (!sessionId || !this.transports.has(sessionId)) {
      const resObj = res as HttpResponse;
      resObj.status?.(404)?.json?.({ error: 'Session not found' }) ??
        resObj.code?.(404)?.send?.({ error: 'Session not found' });
      return;
    }

    if (!this.isSessionOwner(sessionId, req)) {
      this.sendJsonRpcError(res, 403, 'Session does not belong to this principal');
      return;
    }

    const transport = this.transports.get(sessionId);
    if (transport) {
      // Body parsed by an upstream middleware (global `express.json()`, Fastify's
      // built-in parser, …) means the raw stream is consumed — hand it to the SDK
      // as `parsedBody` or it hangs trying to re-read the stream.
      await transport.handlePostMessage(
        rawRequestOf(req),
        rawResponseOf(res),
        parsedBody ?? (req as { body?: unknown }).body,
      );
    }
  }

  /**
   * DNS-rebinding protection for both SSE endpoints. The SDK transport only
   * checks message POSTs; the event stream itself is covered here. Answers
   * 403 and returns true when the request must not proceed.
   */
  private rejectInvalidHostOrOrigin(req: unknown, res: unknown): boolean {
    const reason = validateHostAndOrigin(
      (req as SseRequest).headers,
      this.options.transportOptions?.sse,
    );
    if (!reason) return false;
    this.logger.warn(`Rejected SSE request: ${reason}`);
    this.sendJsonRpcError(res, 403, reason);
    return true;
  }

  /**
   * True when the request comes from the principal the session was opened by.
   * Sessions without a recorded principal (oauth off, binding disabled, or an
   * anonymous connection) accept any caller that knows the session id.
   */
  private isSessionOwner(sessionId: string, req: unknown): boolean {
    const bound = this.sessionAuth.get(sessionId);
    if (!bound) return true;
    const auth = (req as SseRequest).auth;
    const sub = auth?.extra?.sub as string | undefined;
    return Boolean(auth) && auth?.clientId === bound.clientId && sub === bound.sub;
  }

  private sendJsonRpcError(res: unknown, status: number, message: string): void {
    const body = { jsonrpc: '2.0', error: { code: -32000, message }, id: null };
    const resObj = res as HttpResponse;
    resObj.status?.(status)?.json?.(body) ?? resObj.code?.(status)?.send?.(body);
  }

  private subscribeToRegistryEvents(): void {
    const onToolRegistered = (tool: RegisteredTool) => {
      for (const [sessionId, server] of this.servers) {
        const ctx = this.contexts.get(sessionId);
        if (!ctx) continue;
        const handle = registerToolOnServer(server, tool, this.pipeline, ctx);
        this.sdkHandles.get(sessionId)?.set(`tool:${tool.name}`, handle);
      }
    };

    const onToolUnregistered = (name: string) => {
      for (const [sessionId] of this.servers) {
        const handle = this.sdkHandles.get(sessionId)?.get(`tool:${name}`);
        if (handle) {
          handle.remove();
          this.sdkHandles.get(sessionId)?.delete(`tool:${name}`);
        }
      }
    };

    const onResourceRegistered = (resource: RegisteredResource) => {
      for (const [sessionId, server] of this.servers) {
        const ctx = this.contexts.get(sessionId);
        if (!ctx) continue;
        const handle = registerResourceOnServer(server, resource, this.pipeline, ctx);
        this.sdkHandles.get(sessionId)?.set(`resource:${resource.uri}`, handle);
      }
    };

    const onResourceUnregistered = (uri: string) => {
      for (const [sessionId] of this.servers) {
        const handle = this.sdkHandles.get(sessionId)?.get(`resource:${uri}`);
        if (handle) {
          handle.remove();
          this.sdkHandles.get(sessionId)?.delete(`resource:${uri}`);
        }
      }
    };

    const onPromptRegistered = (prompt: RegisteredPrompt) => {
      for (const [sessionId, server] of this.servers) {
        const ctx = this.contexts.get(sessionId);
        if (!ctx) continue;
        const handle = registerPromptOnServer(server, prompt, this.pipeline, ctx);
        this.sdkHandles.get(sessionId)?.set(`prompt:${prompt.name}`, handle);
      }
    };

    const onPromptUnregistered = (name: string) => {
      for (const [sessionId] of this.servers) {
        const handle = this.sdkHandles.get(sessionId)?.get(`prompt:${name}`);
        if (handle) {
          handle.remove();
          this.sdkHandles.get(sessionId)?.delete(`prompt:${name}`);
        }
      }
    };

    const onResourceTemplateRegistered = (template: RegisteredResourceTemplate) => {
      for (const [sessionId, server] of this.servers) {
        const ctx = this.contexts.get(sessionId);
        if (!ctx) continue;
        const handle = registerResourceTemplateOnServer(server, template, this.pipeline, ctx);
        this.sdkHandles.get(sessionId)?.set(`resourceTemplate:${template.uriTemplate}`, handle);
      }
    };

    const onResourceTemplateUnregistered = (uriTemplate: string) => {
      for (const [sessionId] of this.servers) {
        const handle = this.sdkHandles.get(sessionId)?.get(`resourceTemplate:${uriTemplate}`);
        if (handle) {
          handle.remove();
          this.sdkHandles.get(sessionId)?.delete(`resourceTemplate:${uriTemplate}`);
        }
      }
    };

    const onOutboundNotification = ({
      method,
      params,
    }: { method: string; params: Record<string, unknown> }) => {
      for (const server of this.servers.values()) {
        (server.server as unknown as { notification: (n: unknown) => Promise<void> })
          .notification({ method, params })
          .catch((err: unknown) =>
            this.logger.warn(`Failed to forward notification to session: ${err}`),
          );
      }
    };

    this.registry.events.on('tool.registered', onToolRegistered);
    this.registry.events.on('tool.unregistered', onToolUnregistered);
    this.registry.events.on('resource.registered', onResourceRegistered);
    this.registry.events.on('resource.unregistered', onResourceUnregistered);
    this.registry.events.on('prompt.registered', onPromptRegistered);
    this.registry.events.on('prompt.unregistered', onPromptUnregistered);
    this.registry.events.on('resourceTemplate.registered', onResourceTemplateRegistered);
    this.registry.events.on('resourceTemplate.unregistered', onResourceTemplateUnregistered);
    this.registry.events.on('notification.outbound', onOutboundNotification);

    this.registryListeners.push(
      { event: 'tool.registered', listener: onToolRegistered as (...args: unknown[]) => void },
      { event: 'tool.unregistered', listener: onToolUnregistered as (...args: unknown[]) => void },
      {
        event: 'resource.registered',
        listener: onResourceRegistered as (...args: unknown[]) => void,
      },
      {
        event: 'resource.unregistered',
        listener: onResourceUnregistered as (...args: unknown[]) => void,
      },
      { event: 'prompt.registered', listener: onPromptRegistered as (...args: unknown[]) => void },
      {
        event: 'prompt.unregistered',
        listener: onPromptUnregistered as (...args: unknown[]) => void,
      },
      {
        event: 'resourceTemplate.registered',
        listener: onResourceTemplateRegistered as (...args: unknown[]) => void,
      },
      {
        event: 'resourceTemplate.unregistered',
        listener: onResourceTemplateUnregistered as (...args: unknown[]) => void,
      },
      {
        event: 'notification.outbound',
        listener: onOutboundNotification as (...args: unknown[]) => void,
      },
    );
  }

  private async cleanupSession(sessionId: string): Promise<void> {
    this.subscriptionManager?.removeSession(sessionId);
    this.taskManager?.removeSession(sessionId);

    const pingInterval = this.pingIntervals.get(sessionId);
    if (pingInterval) {
      clearInterval(pingInterval);
      this.pingIntervals.delete(sessionId);
    }

    const transport = this.transports.get(sessionId);
    const server = this.servers.get(sessionId);

    if (transport) {
      await transport.close();
      this.transports.delete(sessionId);
    }
    if (server) {
      await server.close();
      this.servers.delete(sessionId);
    }

    this.contexts.delete(sessionId);
    this.sdkHandles.delete(sessionId);
    this.sessionAuth.delete(sessionId);

    this.logger.log(`SSE session cleaned up: ${sessionId}`);
  }

  async onModuleDestroy(): Promise<void> {
    for (const { event, listener } of this.registryListeners) {
      this.registry.events.removeListener(event, listener);
    }
    this.registryListeners.length = 0;

    for (const sessionId of this.transports.keys()) {
      await this.cleanupSession(sessionId);
    }
  }
}
