import type { ToolAnnotations, ToolContent } from './mcp-tool.interface';

export interface McpSamplingTextContent {
  type: 'text';
  text: string;
}

export interface McpSamplingImageContent {
  type: 'image';
  data: string;
  mimeType: string;
}

export interface McpSamplingAudioContent {
  type: 'audio';
  data: string;
  mimeType: string;
}

export type McpSamplingContent =
  | McpSamplingTextContent
  | McpSamplingImageContent
  | McpSamplingAudioContent;

/** A request from the model to call one of the tools offered in the sampling request. */
export interface McpSamplingToolUseContent {
  type: 'tool_use';
  /** Identifier to echo back in the matching `tool_result`. */
  id: string;
  name: string;
  input: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

/** The outcome of a tool call, sent back to the model in a follow-up sampling request. */
export interface McpSamplingToolResultContent {
  type: 'tool_result';
  /** The `id` of the `tool_use` block this answers. */
  toolUseId: string;
  content: ToolContent[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** Every content block a sampling message can carry, including tool use and tool results. */
export type McpSamplingContentBlock =
  | McpSamplingContent
  | McpSamplingToolUseContent
  | McpSamplingToolResultContent;

export interface McpSamplingMessage {
  role: 'user' | 'assistant';
  content: McpSamplingContentBlock | McpSamplingContentBlock[];
}

/** A tool the model may call while sampling (same shape as a `tools/list` entry). */
export interface McpSamplingTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
}

export interface McpSamplingToolChoice {
  /**
   * - `auto`: the model decides whether to use tools (default)
   * - `required`: the model must use at least one tool
   * - `none`: the model must not use tools
   */
  mode?: 'auto' | 'required' | 'none';
}

export interface McpModelPreferences {
  hints?: Array<{ name?: string }>;
  costPriority?: number;
  speedPriority?: number;
  intelligencePriority?: number;
}

export interface McpSamplingParams {
  messages: McpSamplingMessage[];
  maxTokens: number;
  systemPrompt?: string;
  includeContext?: 'none' | 'thisServer' | 'allServers';
  temperature?: number;
  stopSequences?: string[];
  metadata?: Record<string, unknown>;
  modelPreferences?: McpModelPreferences;
  /** Use {@link McpSamplingParamsWithTools} to offer tools to the model. */
  tools?: never;
  toolChoice?: never;
}

/**
 * Sampling request that offers tools to the model. Requires the client to
 * declare the `sampling.tools` capability; the call rejects otherwise.
 */
export interface McpSamplingParamsWithTools
  extends Omit<McpSamplingParams, 'tools' | 'toolChoice'> {
  tools?: McpSamplingTool[];
  toolChoice?: McpSamplingToolChoice;
}

export interface McpSamplingResult {
  role: 'user' | 'assistant';
  content: McpSamplingContent;
  model: string;
  stopReason?: string;
}

/**
 * Result of a sampling request that offered tools: the model may answer with
 * one block or several, including `tool_use` blocks (`stopReason: 'toolUse'`).
 */
export interface McpSamplingResultWithTools {
  role: 'user' | 'assistant';
  content: McpSamplingContentBlock | McpSamplingContentBlock[];
  model: string;
  stopReason?: string;
}

/**
 * `createMessage` as exposed on the execution context: a plain request
 * resolves to a single content block, a request that offers tools resolves to
 * the wider tool-aware result.
 */
export interface McpCreateMessage {
  (params: McpSamplingParams): Promise<McpSamplingResult>;
  (params: McpSamplingParamsWithTools): Promise<McpSamplingResultWithTools>;
}

/** A root the client exposes to the server (a directory or file the server may operate on). */
export interface McpRoot {
  /** Root URI; currently always a `file://` URI. */
  uri: string;
  name?: string;
  _meta?: Record<string, unknown>;
}
