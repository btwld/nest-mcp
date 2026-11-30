import {
  AuthenticationError,
  AuthorizationError,
  type CompletionRequest,
  type CompletionResult,
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_PARAMS,
  MCP_OPTIONS,
  MCP_URL_ELICITATION_REQUIRED,
  McpError,
  type McpExecutionContext,
  type McpModuleOptions,
  type McpSecurityScheme,
  type PaginatedResult,
  type PromptGetResult,
  type ResourceReadResult,
  type ToolCallResult,
  ToolExecutionError,
  type ToolListEntry,
  ValidationError,
  extractZodDescriptions,
  matchUriTemplate,
  paginate,
  zodToJsonSchema,
} from '@nest-mcp/common';
import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { type ContextId, ContextIdFactory, ModuleRef } from '@nestjs/core';
import { ZodEnum, ZodObject, type ZodType } from 'zod';
import { McpRegistryService } from '../discovery/registry.service';
import type {
  ProviderBinding,
  RegisteredPrompt,
  RegisteredResource,
  RegisteredResourceTemplate,
  RegisteredTool,
} from '../discovery/registry.service';
import { isPlainRecord } from '../utils/coerce';
import { type FilterTarget, McpExceptionFilterRunner } from './exception-filter.runner';
import type { McpCapabilityCall } from './mcp-arguments-host';
import {
  type McpHandlerLayout,
  McpNestEnhancerService,
  describeHttpException,
  mapEnhancerException,
} from './nest-enhancer.service';

interface ZodIssueLike {
  path: ReadonlyArray<PropertyKey>;
  message: string;
}

function formatZodIssues(issues: ReadonlyArray<ZodIssueLike>): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '';
      return path ? `[${path}]: ${issue.message}` : issue.message;
    })
    .join('; ');
}

/** Tool result reporting rejected input, so the model can correct its arguments and retry. */
function invalidParametersResult(detail: string): ToolCallResult {
  return {
    isError: true,
    content: [{ type: 'text', text: `Invalid parameters: ${detail}` }],
  };
}

/** A provider object resolved for one call, with the context id it was resolved under. */
interface ResolvedBinding {
  instance: Record<string, unknown>;
  /** Set when the provider is request-scoped and was resolved for this call. */
  contextId?: ContextId;
  /** Id of the instance wrapper that owns the provider, when known. */
  inquirerId?: string;
}

/**
 * Structural type guard: "is this object already in the SDK's
 * `ToolCallResult` envelope shape?". Trusts the discriminator (`content`
 * key present) — same trust as the previous `as ToolCallResult` cast,
 * just localized to one predicate.
 */
function isToolCallResult(value: unknown): value is ToolCallResult {
  return isPlainRecord(value) && 'content' in value;
}

/** Coerce arbitrary handler returns into the SDK `ToolCallResult` envelope. */
function shapeToolResult(result: unknown): ToolCallResult {
  if (result === null || result === undefined) {
    return { content: [{ type: 'text', text: '' }] };
  }
  if (isToolCallResult(result)) return result;
  if (typeof result === 'string') {
    return { content: [{ type: 'text', text: result }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

/** Pick the structured payload from a raw handler return, or `undefined` when there isn't one. */
function extractStructuredCandidate(result: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(result) || isToolCallResult(result)) return undefined;
  return result;
}

/** A resource template and the variables the SDK extracted for a URI. */
export interface ResourceTemplateMatch {
  uriTemplate: string;
  variables: Record<string, string | string[]>;
}

/** Handlers receive string params; a list-valued variable is joined with commas. */
function flattenTemplateVariables(
  variables: Record<string, string | string[]>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(variables).map(([name, value]) => [
      name,
      Array.isArray(value) ? value.join(',') : value,
    ]),
  );
}

/**
 * Resource handlers receive the requested URI as a `URL`. A URI that is not a
 * valid URL cannot be handed over, so the read is refused.
 */
function toHandlerUrl(uri: string): URL {
  try {
    return new URL(uri);
  } catch {
    throw new McpError(
      `Resource "${uri}" cannot be read: its URI is not a valid URL`,
      JSON_RPC_INVALID_PARAMS,
      { uri },
    );
  }
}

@Injectable()
export class McpExecutorService {
  private readonly logger = new Logger(McpExecutorService.name);
  private readonly pageSize: number | undefined;
  private readonly advertiseSecuritySchemes: boolean;
  private readonly moduleRequiresAuth: boolean;
  /** Set only when the `nestEnhancers` option is on; handlers are invoked directly otherwise. */
  private readonly enhancers: McpNestEnhancerService | undefined;

  constructor(
    private readonly registry: McpRegistryService,
    private readonly exceptionFilters: McpExceptionFilterRunner,
    @Inject(MCP_OPTIONS) options: McpModuleOptions,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() nestEnhancers?: McpNestEnhancerService,
  ) {
    if (options.nestEnhancers && !nestEnhancers) {
      // Never fall back to direct invocation here: that would skip every guard.
      throw new McpError("'nestEnhancers' is enabled but McpNestEnhancerService is not available");
    }
    this.enhancers = options.nestEnhancers ? nestEnhancers : undefined;
    this.pageSize = options.pagination?.defaultPageSize;
    this.advertiseSecuritySchemes = options.advertiseSecuritySchemes ?? false;
    this.moduleRequiresAuth =
      Boolean(options.guards?.length) ||
      Boolean(options.transportOptions?.streamableHttp?.oauth?.enabled) ||
      Boolean(options.transportOptions?.sse?.oauth?.enabled);
  }

  /**
   * Resolve the provider object to invoke a capability on. Singleton
   * providers carry a live `instance` from scan time; request/transient-scoped
   * providers carry a `scopedTarget` class resolved fresh per call. When the
   * execution context has an HTTP request, it is registered on the context id
   * so `@Inject(REQUEST)` works inside scoped providers.
   */
  private async resolveBinding(
    binding: ProviderBinding,
    label: string,
    ctx?: McpExecutionContext,
  ): Promise<ResolvedBinding> {
    if (binding.instance) return { instance: binding.instance, inquirerId: binding.inquirerId };
    if (binding.scopedTarget && this.moduleRef) {
      const contextId = ContextIdFactory.create();
      if (ctx?.request) {
        this.moduleRef.registerRequestByContextId(ctx.request, contextId);
      }
      const instance = await this.moduleRef.resolve<unknown, Record<string, unknown>>(
        binding.scopedToken ?? binding.scopedTarget,
        contextId,
        { strict: false },
      );
      return { instance, contextId, inquirerId: binding.inquirerId };
    }
    throw new ToolExecutionError(
      label,
      binding.scopedTarget
        ? `Cannot resolve request-scoped provider '${binding.scopedTarget.name}' without a ModuleRef`
        : `No provider bound for '${label}'`,
    );
  }

  /**
   * Call a capability handler with `args`. By default the method is invoked
   * directly. With the `nestEnhancers` option on, the call runs through the
   * NestJS enhancer pipeline instead (guards, then interceptors, then pipes,
   * then the handler, with exception filters around all of it); the invoker
   * is cached per capability for singleton providers and rebuilt per call for
   * request-scoped ones, under the context id the provider was resolved with.
   * Either way enhancers are looked up on behalf of the wrapper that owns the
   * provider, which is how Nest finds its transient-scoped ones.
   */
  private async invokeHandler(
    layout: McpHandlerLayout,
    capability: ProviderBinding & { methodName: string },
    call: McpCapabilityCall,
    args: unknown[],
    ctx: McpExecutionContext,
  ): Promise<unknown> {
    const { instance, contextId, inquirerId } = await this.resolveBinding(
      capability,
      call.name,
      ctx,
    );
    if (this.enhancers) {
      return this.enhancers.invoke(
        { layout, capability, instance, contextId, inquirerId },
        call,
        args,
      );
    }
    const handler = instance[capability.methodName] as
      // biome-ignore lint/complexity/noBannedTypes: dynamic method call
      Function;
    return handler.call(instance, ...args);
  }

  // ---- Tools ----

  /**
   * Build the full list of tool entries (unpaginated) in the same shape
   * surfaced by `tools/list`. Exposed so that the pipeline can insert a
   * catalog-presentation transform (see {@link ExposureService}) before
   * pagination — filtering or annotating entries post-pagination would
   * produce uneven page sizes.
   */
  buildToolEntries(): ToolListEntry[] {
    return this.registry.getAllTools().map((tool): ToolListEntry => {
      const inputSchema = tool.parameters
        ? (zodToJsonSchema(tool.parameters, 'input') as Record<string, unknown>)
        : (tool.inputSchema ?? { type: 'object' });
      const outputSchema = tool.outputSchema
        ? (zodToJsonSchema(tool.outputSchema) as Record<string, unknown>)
        : tool.rawOutputSchema;
      const meta = this.advertiseSecuritySchemes
        ? { ...(tool._meta ?? {}), securitySchemes: this.buildSecuritySchemes(tool) }
        : tool._meta;
      return {
        name: tool.name,
        ...(tool.title != null ? { title: tool.title } : {}),
        description: tool.description,
        inputSchema,
        ...(outputSchema ? { outputSchema } : {}),
        ...(tool.annotations ? { annotations: tool.annotations } : {}),
        ...(tool.icons ? { icons: tool.icons } : {}),
        ...(tool.execution ? { execution: tool.execution } : {}),
        ...(meta ? { _meta: meta } : {}),
      };
    });
  }

  /**
   * Derive the advertised auth requirements for a tool from its `@Public` /
   * `@Scopes` metadata. `oauth2` without scopes means "any authenticated
   * caller" and is emitted when the module itself gates requests (guards or
   * an OAuth-enabled transport) and the tool isn't public.
   */
  private buildSecuritySchemes(tool: RegisteredTool): McpSecurityScheme[] {
    const schemes: McpSecurityScheme[] = [];
    if (tool.isPublic) schemes.push({ type: 'noauth' });
    if (tool.requiredScopes?.length) {
      schemes.push({ type: 'oauth2', scopes: tool.requiredScopes });
    } else if (this.moduleRequiresAuth && !tool.isPublic) {
      schemes.push({ type: 'oauth2' });
    }
    if (schemes.length === 0) schemes.push({ type: 'noauth' });
    return schemes;
  }

  async listTools(cursor?: string): Promise<PaginatedResult<ToolListEntry>> {
    return paginate(this.buildToolEntries(), cursor, this.pageSize);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    ctx: McpExecutionContext,
  ): Promise<ToolCallResult> {
    const tool = this.registry.getTool(name);
    if (!tool) {
      throw new ToolExecutionError(name, `Tool '${name}' not found`);
    }

    let validatedArgs: Record<string, unknown> = args;
    if (tool.parameters) {
      const parsed = tool.parameters.safeParse(args);
      if (!parsed.success) {
        // MCP spec: tool input-validation failures must surface as a tool
        // result with `isError: true` so the model can self-correct. Throwing
        // would surface as a JSON-RPC `InvalidParams` and abort the call.
        return invalidParametersResult(formatZodIssues(parsed.error.issues));
      }
      validatedArgs = parsed.data as Record<string, unknown>;
    }

    try {
      const result = await this.invokeHandler(
        'tool',
        tool,
        { kind: 'tool', name },
        [validatedArgs, ctx],
        ctx,
      );
      return this.normalizeToolResult(result, tool);
    } catch (error) {
      if (error instanceof ToolExecutionError || error instanceof ValidationError) {
        throw error;
      }
      // "URL elicitation required" is a protocol-level signal for the client,
      // not a tool failure — let it through untouched.
      if ((error as { code?: unknown } | null)?.code === MCP_URL_ELICITATION_REQUIRED) {
        throw error;
      }
      if (this.enhancers) return this.resolveEnhancedToolError(name, error);
      return this.rethrowToolError(name, error, tool, ctx);
    }
  }

  /**
   * Settle a tool error without enhancers: give the `@UseFilters` runner a
   * chance to render it, otherwise wrap it as a `ToolExecutionError`.
   */
  private rethrowToolError(
    name: string,
    error: unknown,
    tool: RegisteredTool,
    ctx: McpExecutionContext,
  ): never {
    const err = error instanceof Error ? error : new Error(String(error));
    const filtered = this.applyExceptionFilters(err, tool, ctx);
    if (filtered) throw filtered;
    throw new ToolExecutionError(name, err.message, err);
  }

  /**
   * Settle an error that escaped the enhancer pipeline for a tool call — one
   * no exception filter handled. Exception filters have already run inside
   * the pipeline, so the legacy filter runner is not consulted again.
   *
   * - Rejected input (`BadRequestException`, e.g. from a validation pipe) is
   *   returned as an `isError` tool result, like schema validation failures.
   * - Guard denials (`ForbiddenException` / `UnauthorizedException`, or the
   *   MCP auth errors themselves) surface like the built-in authorization
   *   checks do.
   * - Everything else becomes a `ToolExecutionError`, as without enhancers.
   */
  private resolveEnhancedToolError(name: string, error: unknown): ToolCallResult {
    if (error instanceof BadRequestException) {
      return invalidParametersResult(describeHttpException(error));
    }
    const mapped = mapEnhancerException(error);
    if (mapped instanceof AuthenticationError || mapped instanceof AuthorizationError) {
      throw mapped;
    }
    const err = mapped instanceof Error ? mapped : new Error(String(mapped));
    throw new ToolExecutionError(name, err.message, err);
  }

  /**
   * Walk `@UseFilters` metadata on the capability's class/method. If a filter
   * handles the error, render its result as an `McpError` (matches upstream
   * behavior — filter output flows back as a JSON-RPC error). Returns `null`
   * when no filter matches.
   */
  private applyExceptionFilters(
    error: Error,
    info: FilterTarget | undefined,
    ctx: McpExecutionContext,
  ): McpError | null {
    if (!info?.target || !info.methodName) return null;
    const message = this.exceptionFilters.apply(error, info, ctx.request);
    if (message == null) return null;
    return new McpError(message, JSON_RPC_INTERNAL_ERROR);
  }

  private validateInput(
    schema: ZodType,
    args: Record<string, unknown>,
    label: string,
  ): Record<string, unknown> {
    const parsed = schema.safeParse(args);
    if (!parsed.success) {
      throw new ValidationError(
        `Invalid parameters for ${label}`,
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
          code: issue.code,
        })),
      );
    }
    return parsed.data as Record<string, unknown>;
  }

  private normalizeToolResult(result: unknown, tool?: RegisteredTool): ToolCallResult {
    const normalized = shapeToolResult(result);
    if (!tool?.outputSchema || normalized.isError) return normalized;
    return this.attachStructuredContent(normalized, result, tool, tool.outputSchema);
  }

  /**
   * Per MCP spec, validate the handler return against the tool's
   * `outputSchema` and stamp the parsed value onto `structuredContent`.
   * Falls back to the raw result object when the handler didn't pre-set
   * `structuredContent`. Skips quietly when there's nothing to validate.
   */
  private attachStructuredContent(
    normalized: ToolCallResult,
    rawResult: unknown,
    tool: RegisteredTool,
    outputSchema: ZodType,
  ): ToolCallResult {
    const candidate = normalized.structuredContent ?? extractStructuredCandidate(rawResult);
    if (candidate === undefined) return normalized;

    const parsed = outputSchema.safeParse(candidate);
    if (!parsed.success) {
      throw new ToolExecutionError(
        tool.name,
        `outputSchema validation failed: ${formatZodIssues(parsed.error.issues)}`,
      );
    }
    return { ...normalized, structuredContent: parsed.data as Record<string, unknown> };
  }

  // ---- Resources ----

  /** Shape a registered resource as a `resources/list` entry. */
  toResourceEntry(r: RegisteredResource): Record<string, unknown> {
    return {
      uri: r.uri,
      name: r.name,
      ...(r.title != null ? { title: r.title } : {}),
      ...(r.description ? { description: r.description } : {}),
      ...(r.mimeType ? { mimeType: r.mimeType } : {}),
      ...(r.size != null ? { size: r.size } : {}),
      ...(r.annotations ? { annotations: r.annotations } : {}),
      ...(r.icons ? { icons: r.icons } : {}),
      ...(r._meta ? { _meta: r._meta } : {}),
    };
  }

  /** Shape a registered resource template as a `resources/templates/list` entry. */
  toResourceTemplateEntry(t: RegisteredResourceTemplate): Record<string, unknown> {
    return {
      uriTemplate: t.uriTemplate,
      name: t.name,
      ...(t.title != null ? { title: t.title } : {}),
      ...(t.description ? { description: t.description } : {}),
      ...(t.mimeType ? { mimeType: t.mimeType } : {}),
      ...(t.annotations ? { annotations: t.annotations } : {}),
      ...(t.icons ? { icons: t.icons } : {}),
      ...(t._meta ? { _meta: t._meta } : {}),
    };
  }

  /**
   * Shape a registered prompt as a `prompts/list` entry. Raw `arguments`
   * (prompts without a Zod schema of their own) are advertised as given;
   * otherwise the arguments are derived from the Zod `parameters`.
   */
  toPromptEntry(p: RegisteredPrompt): Record<string, unknown> {
    const args =
      p.arguments ??
      (p.parameters
        ? extractZodDescriptions(p.parameters).map((arg) => ({
            name: arg.name,
            description: arg.description,
            required: arg.required,
          }))
        : undefined);
    return {
      name: p.name,
      ...(p.title != null ? { title: p.title } : {}),
      description: p.description,
      ...(args ? { arguments: args } : {}),
      ...(p.icons ? { icons: p.icons } : {}),
      ...(p._meta ? { _meta: p._meta } : {}),
    };
  }

  async listResources(cursor?: string): Promise<PaginatedResult<Record<string, unknown>>> {
    const all = this.registry.getAllResources().map((r) => this.toResourceEntry(r));
    return paginate(all, cursor, this.pageSize);
  }

  async listResourceTemplates(cursor?: string): Promise<PaginatedResult<Record<string, unknown>>> {
    const all = this.registry.getAllResourceTemplates().map((t) => this.toResourceTemplateEntry(t));
    return paginate(all, cursor, this.pageSize);
  }

  /**
   * Read a resource. `sdkMatch` carries the template and variables the SDK
   * already matched for this URI; it is used for templates whose expression
   * forms the built-in matcher does not parse (`{+path}`, `{/segments}`, …).
   */
  async readResource(
    uri: string,
    ctx: McpExecutionContext,
    sdkMatch?: ResourceTemplateMatch,
  ): Promise<ResourceReadResult> {
    // Try exact match first
    const resource = this.registry.getResource(uri);
    if (resource) {
      try {
        const result = await this.invokeHandler(
          'resource',
          resource,
          { kind: 'resource', name: uri },
          [toHandlerUrl(uri), ctx],
          ctx,
        );
        return this.normalizeResourceResult(result, uri, resource.mimeType);
      } catch (error) {
        throw this.processCapabilityError(error, resource, ctx);
      }
    }

    // Try template match
    for (const template of this.registry.getAllResourceTemplates()) {
      const match =
        matchUriTemplate(template.uriTemplate, uri) ??
        (sdkMatch?.uriTemplate === template.uriTemplate
          ? { params: flattenTemplateVariables(sdkMatch.variables) }
          : null);
      if (match) {
        try {
          const result = await this.invokeHandler(
            'resource-template',
            template,
            { kind: 'resource', name: uri },
            [toHandlerUrl(uri), match.params, ctx],
            ctx,
          );
          return this.normalizeResourceResult(result, uri, template.mimeType);
        } catch (error) {
          throw this.processCapabilityError(error, template, ctx);
        }
      }
    }

    throw new McpError(`Resource not found: ${uri}`, JSON_RPC_INVALID_PARAMS, { uri });
  }

  /**
   * Funnel a raw user error from a resource/prompt handler through the
   * exception-filter pipeline. Existing protocol errors (`McpError` family)
   * are passed through untouched. Always returns a real `Error` subclass —
   * lets call sites narrow without an `unknown` cast.
   *
   * With `nestEnhancers` on, exception filters already ran inside the enhancer
   * pipeline, so the error is only translated to the MCP error model.
   */
  private processCapabilityError(
    error: unknown,
    info: FilterTarget,
    ctx: McpExecutionContext,
  ): Error {
    if (error instanceof McpError) return error;
    if (this.enhancers) {
      const mapped = mapEnhancerException(error);
      return mapped instanceof Error ? mapped : new Error(String(mapped));
    }
    const err = error instanceof Error ? error : new Error(String(error));
    return this.applyExceptionFilters(err, info, ctx) ?? err;
  }

  /**
   * Coerce a resource handler's return value into `resources/read` contents.
   * A full `{ contents }` result is passed through. Otherwise a string becomes
   * text, binary data (`Buffer` / `Uint8Array`) becomes a base64 `blob`, and
   * anything else is serialized as JSON text; the declared `mimeType` is
   * attached in each of those cases.
   */
  private normalizeResourceResult(
    result: unknown,
    uri: string,
    mimeType?: string,
  ): ResourceReadResult {
    if (result && typeof result === 'object' && 'contents' in (result as Record<string, unknown>)) {
      return result as ResourceReadResult;
    }

    const base = { uri, ...(mimeType ? { mimeType } : {}) };

    if (typeof result === 'string') {
      return { contents: [{ ...base, text: result }] };
    }

    if (result instanceof Uint8Array) {
      return { contents: [{ ...base, blob: Buffer.from(result).toString('base64') }] };
    }

    return {
      contents: [{ ...base, text: JSON.stringify(result) }],
    };
  }

  // ---- Prompts ----

  async listPrompts(cursor?: string): Promise<PaginatedResult<Record<string, unknown>>> {
    const all = this.registry.getAllPrompts().map((p) => this.toPromptEntry(p));
    return paginate(all, cursor, this.pageSize);
  }

  async getPrompt(
    name: string,
    args: Record<string, unknown>,
    ctx: McpExecutionContext,
  ): Promise<PromptGetResult> {
    const prompt = this.registry.getPrompt(name);
    if (!prompt) {
      throw new ToolExecutionError('prompts/get', `Prompt '${name}' not found`);
    }

    const validatedArgs = prompt.parameters
      ? this.validateInput(prompt.parameters, args, `prompt '${name}'`)
      : args;

    let result: unknown;
    try {
      result = await this.invokeHandler(
        'prompt',
        prompt,
        { kind: 'prompt', name },
        [validatedArgs, ctx],
        ctx,
      );
    } catch (error) {
      throw this.processCapabilityError(error, prompt, ctx);
    }

    if (result && typeof result === 'object' && 'messages' in result) {
      return result as PromptGetResult;
    }

    throw new ToolExecutionError('prompts/get', 'Prompt handler must return { messages: [...] }');
  }

  // ---- Completions ----

  async complete(request: CompletionRequest, ctx?: McpExecutionContext): Promise<CompletionResult> {
    const refName = request.ref.type === 'ref/prompt' ? request.ref.name : request.ref.uri;
    const handler = this.registry.getCompletionHandler(request.ref.type, refName);

    if (handler) {
      const { instance } = await this.resolveBinding(handler, `completion ${refName}`, ctx);
      const fn = instance[handler.methodName] as
        // biome-ignore lint/complexity/noBannedTypes: dynamic method call
        Function;
      const result = await fn.call(
        instance,
        request.argument.name,
        request.argument.value,
        request.context,
      );
      return this.normalizeCompletionResult(result);
    }

    return this.defaultComplete(request);
  }

  private defaultComplete(request: CompletionRequest): CompletionResult {
    const empty: CompletionResult = { values: [] };

    if (request.ref.type === 'ref/prompt') {
      return this.defaultPromptComplete(request.ref.name, request.argument);
    }

    if (request.ref.type === 'ref/resource') {
      return this.defaultResourceComplete(request.ref.uri, request.argument);
    }

    return empty;
  }

  private defaultPromptComplete(
    promptName: string,
    argument: { name: string; value: string },
  ): CompletionResult {
    const prompt = this.registry.getPrompt(promptName);
    if (!prompt) throw new ValidationError(`Prompt '${promptName}' not found`);
    if (!prompt.parameters) return { values: [] };

    if (!(prompt.parameters instanceof ZodObject)) return { values: [] };
    const shape = prompt.parameters.shape;

    const field = shape[argument.name] as ZodType | undefined;
    if (!field) return { values: [] };

    // Support ZodEnum fields: filter values by prefix
    if (field instanceof ZodEnum) {
      const prefix = argument.value.toLowerCase();
      const filtered = (field.options as string[]).filter((v) =>
        v.toLowerCase().startsWith(prefix),
      );
      return this.normalizeCompletionResult({ values: filtered });
    }

    return { values: [] };
  }

  private defaultResourceComplete(
    uri: string,
    _argument: { name: string; value: string },
  ): CompletionResult {
    const known =
      this.registry.getAllResourceTemplates().some((t) => t.uriTemplate === uri) ||
      this.registry.getResource(uri) !== undefined;
    if (!known) throw new ValidationError(`Resource template '${uri}' not found`);
    // Resource template completion requires domain-specific knowledge.
    // Without a custom handler, return empty results.
    return { values: [] };
  }

  private normalizeCompletionResult(result: unknown): CompletionResult {
    if (!result || typeof result !== 'object') return { values: [] };

    const r = result as { values?: unknown[]; hasMore?: boolean; total?: number };
    if (!Array.isArray(r.values)) return { values: [] };

    const MAX_COMPLETION_VALUES = 100;
    const allValues = r.values.map(String);
    const truncated = allValues.length > MAX_COMPLETION_VALUES;
    const values = truncated ? allValues.slice(0, MAX_COMPLETION_VALUES) : allValues;

    return {
      values,
      ...(truncated || r.hasMore ? { hasMore: true } : {}),
      ...(r.total != null ? { total: r.total } : truncated ? { total: allValues.length } : {}),
    };
  }
}
