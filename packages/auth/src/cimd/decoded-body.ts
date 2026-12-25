import type { IncomingMessage } from "node:http";
import { addAbortSignal, pipeline } from "node:stream";
import type { Readable, Transform } from "node:stream";
import { constants, createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

// Flushing on every write hands over a streamed event as soon as it arrives.
const ZLIB = { flush: constants.Z_SYNC_FLUSH, finishFlush: constants.Z_SYNC_FLUSH };
const BROTLI = {
	flush: constants.BROTLI_OPERATION_FLUSH,
	finishFlush: constants.BROTLI_OPERATION_FLUSH,
};

/**
 * The response's body without its `Content-Encoding`. The guarded transports ask for `identity`,
 * but a server may compress anyway. Byte limits apply to what this returns, so a small compressed
 * body cannot expand past them; a reader that stops early destroys it, which stops the decoding.
 *
 * Only one encoding is removed: a server could otherwise list thousands and have a decoder created
 * for each. A body with several encodings, or one this does not know, is returned as it is.
 */
export function decodedBody(response: IncomingMessage, signal: AbortSignal | undefined): Readable {
	const decoder = createDecoder(response.headers["content-encoding"]);
	if (decoder === undefined) return response;
	// The request's signal ends only the connection, which may be done while decoding is not.
	if (signal !== undefined) addAbortSignal(signal, decoder);
	// A failure destroys both streams, and the decoder's reader receives the error.
	pipeline(response, decoder, () => undefined);
	return decoder;
}

function createDecoder(encoding: string | undefined): Transform | undefined {
	switch (encoding?.trim().toLowerCase()) {
		case "gzip":
		case "x-gzip":
			return createGunzip(ZLIB);
		case "deflate":
			return createInflate(ZLIB);
		case "br":
			return createBrotliDecompress(BROTLI);
		default:
			return undefined;
	}
}
