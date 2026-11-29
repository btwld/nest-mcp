import type { IncomingMessage } from 'node:http';

/** Same bound the SDK transport applies to request bodies it reads itself (4 MiB). */
export const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024;

export type JsonBodyResult =
  /** Not a JSON request: the stream was left untouched. */
  | { kind: 'skipped' }
  | { kind: 'too-large' }
  | { kind: 'invalid' }
  | { kind: 'parsed'; value: unknown };

/** True when a `Content-Type` header names the `application/json` media type. */
export function isJsonContentType(contentType: string | string[] | undefined): boolean {
  const value = Array.isArray(contentType) ? contentType[0] : contentType;
  if (!value) return false;
  return value.split(';')[0].trim().toLowerCase() === 'application/json';
}

/**
 * Read and parse a JSON request body from the raw request stream, up to
 * `maxBytes`. Requests that are not JSON are skipped without consuming the
 * stream, so the caller can still hand them to the SDK transport untouched.
 * A declared `Content-Length` over the limit is refused without reading.
 */
export async function readJsonBody(
  req: IncomingMessage,
  maxBytes = MAX_JSON_BODY_BYTES,
): Promise<JsonBodyResult> {
  if (!isJsonContentType(req.headers?.['content-type'])) return { kind: 'skipped' };

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) return { kind: 'too-large' };

  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    received += buffer.length;
    if (received > maxBytes) return { kind: 'too-large' };
    chunks.push(buffer);
  }

  try {
    return { kind: 'parsed', value: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { kind: 'invalid' };
  }
}
