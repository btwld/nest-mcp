---
"@nest-mcp/server": patch
"@nest-mcp/gateway": patch
"@nest-mcp/common": patch
---

Resources are found by the URI as it was declared, not only by its URL-normalized form.

`resources/read` used to parse the requested URI and look up the normalized result among the URIs
exactly as they were registered. A resource whose URI a URL parser rewrites was therefore listed
but answered `Resource ... not found`. That covered nearly every resource a gateway aggregates:
an upstream `file:///data.json` is listed as `weather://file:///data.json`, which parsing turns
into `weather://file///data.json`. The same applied to resource templates (`weather://notes://{id}`)
and to a server's own resources with, for example, a space in the URI.

- **`@nest-mcp/server`** resolves a read against the registered resources and templates itself.
  The normalized form of the request is matched first, exactly as before, so every read that
  worked resolves the same way. After that come resources declared under a URI that normalization
  changes (as sent, or in normalized form) and templates whose text normalization changes.
  Template variables always come from the normalized request. A request that resolves to nothing
  still goes to the SDK's own handler, so unknown URIs are reported as before.
- **`@nest-mcp/gateway`** reads resources, and resource templates with simple `{variable}`
  expressions, under any upstream URI that forms a valid URL with the prefix. Those URIs are listed
  as before.
- **`@nest-mcp/common`**: `matchUriTemplate` reads the literal text of a template as written. A
  `.`, `+` or `(` in a template used to be treated as regular-expression syntax, so
  `reports://{year}.csv` also matched `reports://2024Xcsv` and a template containing `+` or
  parentheses matched nothing or extracted the wrong variables.
- A server's own resource declared under a URI that is not a valid URL still cannot be read. The
  read now fails with `-32602` and a message naming the reason instead of `-32603 Invalid URL`.
