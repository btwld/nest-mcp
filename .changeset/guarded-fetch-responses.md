---
"@nest-mcp/auth": patch
---

Make the guarded transports handle protocol switches and compressed responses.

- A server that answers `101 Switching Protocols` now fails the request with reason `network`. The request never settled before, even after its signal was aborted or its timeout passed.
- A body compressed with one of `gzip`, `deflate` or `br` is decoded, although the transports ask for `identity`. Byte limits count the decoded bytes. A caller that decoded such a body itself must stop doing so.
- `createSsrfGuardedFetch` and `createStreamingSsrfGuardedFetch` send the user agent `nest-mcp-auth` when the caller sets none, as the document fetcher already did.
- `createStreamingSsrfGuardedFetch` accepts `maxSockets`, the number of connections open at once to one host. The default stays 16.
- Aborting a request to `createStreamingSsrfGuardedFetch` while its body is still arriving fails the read with reason `timeout`. An abort just after the response arrived could give an empty body instead, and one during an uncompressed body reported `network`.
