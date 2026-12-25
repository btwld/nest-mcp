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
	const content = decoder ?? response;
	// The signal must end the body as well as the request. The connection may be done while decoding
	// is not. And aborting a request whose last bytes are being read makes Node report the abort on a
	// socket nobody listens to any more, which ends the process.
	if (signal !== undefined) addAbortSignal(signal, content);
	// A failure destroys both streams, and the decoder's reader receives the error.
	if (decoder !== undefined) pipeline(response, decoder, () => undefined);
	return content;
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
