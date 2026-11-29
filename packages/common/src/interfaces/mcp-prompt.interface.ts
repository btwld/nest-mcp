import type { ZodObject, ZodRawShape } from 'zod';
import type { ContentAnnotations, Icon, ResourceLink } from './mcp-tool.interface';

export interface PromptOptions {
  name?: string;
  /** Human-readable display title for the prompt (distinct from the machine name). */
  title?: string;
  description: string;
  parameters?: ZodObject<ZodRawShape>;
  icons?: Icon[];
  _meta?: Record<string, unknown>;
}

export interface PromptMetadata {
  name: string;
  /** Human-readable display title for the prompt (distinct from the machine name). */
  title?: string;
  description: string;
  parameters?: ZodObject<ZodRawShape>;
  /**
   * Raw argument definitions for prompts whose arguments do not come from a
   * Zod schema (for example a proxied upstream prompt). When set, they are
   * what `prompts/list` advertises.
   */
  arguments?: PromptArgument[];
  icons?: Icon[];
  _meta?: Record<string, unknown>;
  methodName: string;
  target: abstract new (...args: never[]) => unknown;
}

export interface PromptArgument {
  name: string;
  /** Human-readable display title (distinct from the machine name). */
  title?: string;
  description?: string;
  required?: boolean;
}

export interface PromptMessage {
  role: 'user' | 'assistant';
  content: PromptMessageContent;
}

export type PromptMessageContent =
  | { type: 'text'; text: string; annotations?: ContentAnnotations }
  | { type: 'image'; data: string; mimeType: string; annotations?: ContentAnnotations }
  | { type: 'audio'; data: string; mimeType: string; annotations?: ContentAnnotations }
  | {
      type: 'resource';
      resource: { uri: string; mimeType?: string; text?: string; blob?: string };
      annotations?: ContentAnnotations;
    }
  | ResourceLink;

export interface PromptGetResult {
  description?: string;
  messages: PromptMessage[];
}
