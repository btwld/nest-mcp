import type { ZodType } from 'zod';
import type { McpGuardClass } from './mcp-auth.interface';
import type { ToolExposure } from './mcp-exposure.interface';
import type { McpMiddleware } from './mcp-middleware.interface';
import type {
  CircuitBreakerConfig,
  RateLimitConfig,
  RetryConfig,
} from './mcp-resilience.interface';

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  /** Hint that this tool emits incremental content via streamContent (FastMCP convention). */
  streamingHint?: boolean;
}

export interface Icon {
  src: string;
  mimeType?: string;
  sizes?: string[];
  theme?: 'light' | 'dark';
}

export interface ToolExecution {
  taskSupport?: 'forbidden' | 'optional' | 'required';
}

export interface ToolOptions {
  name?: string;
  /** Human-readable display title for the tool (distinct from the machine name). */
  title?: string;
  description: string;
  parameters?: ZodType;
  outputSchema?: ZodType;
  annotations?: ToolAnnotations;
  icons?: Icon[];
  execution?: ToolExecution;
  _meta?: Record<string, unknown>;
  /**
   * Free-form labels used by selectors in {@link ExposureStrategy} (e.g.
   * `eager: { tags: ['core'] }`). Not transmitted over the wire.
   */
  tags?: string[];
  /**
   * Per-tool override for catalog presentation:
   * - `eager` keeps this tool's full schema in `tools/list` even when the module defers the rest.
   * - `deferred` removes this tool from the initial `tools/list` regardless of module strategy.
   * - `auto` (default) follows the module strategy.
   */
  exposure?: ToolExposure;
}

export interface ToolMetadata {
  name: string;
  /** Human-readable display title for the tool (distinct from the machine name). */
  title?: string;
  description: string;
  parameters?: ZodType;
  inputSchema?: Record<string, unknown>;
  outputSchema?: ZodType;
  /** Raw JSON schema for output — used when no Zod outputSchema is available (e.g. gateway-proxied tools). */
  rawOutputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  icons?: Icon[];
  execution?: ToolExecution;
  _meta?: Record<string, unknown>;
  // Auth
  isPublic?: boolean;
  requiredScopes?: string[];
  requiredRoles?: string[];
  guards?: McpGuardClass[];
  // Resilience
  timeout?: number;
  rateLimit?: RateLimitConfig;
  retry?: RetryConfig;
  circuitBreaker?: CircuitBreakerConfig;
  // Middleware
  middleware?: McpMiddleware[];
  // Exposure
  tags?: string[];
  exposure?: ToolExposure;
  // Internal
  methodName: string;
  /**
   * The class whose prototype carried the decorator. Uses `never[]` in the
   * parameter position so ANY concrete constructor is assignable without
   * `as unknown as` laundering (see Matt Pocock's "universal constructor
   * type" pattern — `never` is the bottom type, assignable to any specific
   * parameter list under strict function-type checking).
   */
  target: abstract new (
    ...args: never[]
  ) => unknown;
}

/**
 * Shape of a single entry in the `tools/list` response, per the MCP spec.
 *
 * Produced by the executor's `buildToolEntries()` method and transformed
 * by `ExposureService.applyStrategy()` before pagination. Using a typed
 * shape (rather than `Record<string, unknown>`) lets every downstream
 * consumer read `entry.name`, `entry._meta`, etc. without casts.
 */
export interface ToolListEntry {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  icons?: Icon[];
  execution?: ToolExecution;
  _meta?: Record<string, unknown>;
}

export interface ToolCallResult {
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

export interface ResourceLink {
  type: 'resource_link';
  uri: string;
  name: string;
  /** Human-readable display title (distinct from the machine name). */
  title?: string;
  description?: string;
  mimeType?: string;
  /** Size of the raw resource content in bytes, when known. */
  size?: number;
  icons?: Icon[];
  annotations?: ContentAnnotations;
  _meta?: Record<string, unknown>;
}

export type ToolContent =
  | TextContent
  | ImageContent
  | AudioContent
  | EmbeddedResource
  | ResourceLink;

export interface TextContent {
  type: 'text';
  text: string;
  annotations?: ContentAnnotations;
  _meta?: Record<string, unknown>;
}

export interface ImageContent {
  type: 'image';
  data: string;
  mimeType: string;
  annotations?: ContentAnnotations;
  _meta?: Record<string, unknown>;
}

export interface AudioContent {
  type: 'audio';
  data: string;
  mimeType: string;
  annotations?: ContentAnnotations;
  _meta?: Record<string, unknown>;
}

export interface EmbeddedResource {
  type: 'resource';
  resource: {
    uri: string;
    mimeType?: string;
    text?: string;
    blob?: string;
    _meta?: Record<string, unknown>;
  };
  annotations?: ContentAnnotations;
  _meta?: Record<string, unknown>;
}

/** Hints a client can use to decide how to show or use a resource or content block. */
export interface ContentAnnotations {
  /** Who the content is intended for. */
  audience?: Array<'user' | 'assistant'>;
  /** Importance from 0 (least) to 1 (most, effectively required). */
  priority?: number;
  /** When the content was last modified, as an ISO 8601 timestamp. */
  lastModified?: string;
}
