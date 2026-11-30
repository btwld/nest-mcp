---
"@nest-mcp/gateway": patch
---

Every resource and resource template the gateway aggregates can be read.

**Some listed URIs change.** A resource whose `{prefix}://{upstream URI}` is not a valid URL was
listed under that string and every read of it failed. It is now listed as
`gateway:{prefix}:{upstream URI}`, with the prefix and the upstream URI percent-encoded
(`encodeURIComponent`), and reads like any other resource. URIs that are valid URLs are listed
exactly as before. The affected URIs:

- All resources and templates of an upstream whose prefix is not a URI scheme (a letter followed
  by letters, digits, `+`, `-` or `.`), for example a prefix with an underscore:
  `back_office://profile://me` becomes `gateway:back_office:profile%3A%2F%2Fme`, and the template
  `back_office://notes://{id}` becomes `gateway:back_office:notes%3A%2F%2F{id}`.
- Single resources and templates whose upstream URI cannot follow `//`:
  `catalog://urn:isbn:9780131103627` becomes `gateway:catalog:urn%3Aisbn%3A9780131103627`. The
  same goes for upstream URIs such as `tel:+15550100`, `data:text/plain,hi` or one containing a
  space. Other resources of the same upstream keep `catalog://`.
- Resources of an upstream with an empty prefix whose URI is not a valid URL by itself, such as
  the relative reference `users/42`, which becomes `gateway::users%2F42`.
- Resources of an upstream with an empty prefix whose URI is itself a fallback URI, which is what
  another gateway behind this one lists: `gateway:catalog:urn%3Aisbn%3A1` becomes
  `gateway::gateway%3Acatalog%3Aurn%253Aisbn%253A1`, so it cannot be mistaken for a resource of
  this gateway's own `catalog` upstream. Other URIs under a `gateway:` scheme are unchanged.

A client that selects resources by `{prefix}://` has to match `gateway:{prefix}:` as well.

The fallback form is a valid URL that a URL parser returns unchanged, and it never equals a URI of
the normal form, which always contains `://` or, for an empty prefix, is never a fallback URI. In a template the literal text is encoded and the
expressions are kept, so `gateway:catalog:urn%3Aisbn%3A{isbn}` expands like any other template. A
template keeps its listed form when URIs under it can be valid URLs (`crm://item:{id}` stays,
since a numeric `id` reads as a port). The `uri` of the contents in a read result follows the
same rule as the lists.

The startup warning about a prefix that is not a URI scheme is replaced by an informational line
naming the form the upstream's resources are listed under.
