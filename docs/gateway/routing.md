# Routing

The gateway uses prefix-based routing to namespace tools and prompts from different upstreams. This prevents name collisions when multiple upstreams expose tools with the same name.

## How prefix routing works

Each upstream has a prefix derived from `toolPrefix` (or the upstream `name` if `toolPrefix` is not set). When the gateway aggregates tools from upstream servers, each tool name is prefixed with `{prefix}_`.

For example, with this configuration:

```typescript
upstreams: [
  { name: 'weather', transport: 'streamable-http', url: '...', toolPrefix: 'weather' },
  { name: 'github',  transport: 'streamable-http', url: '...', toolPrefix: 'gh' },
]
```

| Upstream tool | Gateway tool name |
|---------------|-------------------|
| `forecast` (weather) | `weather_forecast` |
| `alerts` (weather) | `weather_alerts` |
| `search` (github) | `gh_search` |
| `create_issue` (github) | `gh_create_issue` |

When a downstream client calls `weather_forecast`, the `RouterService` finds the longest registered prefix that the name starts with, followed by `_`:

- Prefix: `weather`
- Original tool name: `forecast`

The call is forwarded to that prefix's upstream with the original tool name. Because the longest prefix wins, prefixes may contain underscores: with prefixes `my` and `my_api` registered, `my_api_search` routes to `my_api` (tool `search`) and `my_search` routes to `my` (tool `search`). Overlapping prefixes like these are logged as a warning at startup, because a `my` tool whose own name starts with `api_` cannot be reached.

### Prefix rules

- Every enabled upstream must resolve to a unique prefix (`toolPrefix`, or `name` when no prefix is set). Two upstreams with the same prefix make the gateway fail at startup with a `Duplicate tool prefix` error, instead of letting one silently shadow the other.
- The MCP specification recommends tool names of 1-128 characters from `A-Z`, `a-z`, `0-9`, `_`, `-` and `.`. The gateway logs a warning for every prefixed tool name outside that set (for example a prefix containing a space or `/`); such tools are still registered, but some clients may reject them.

## RoutingConfig

```typescript
import type { RoutingConfig } from '@nest-mcp/gateway';

const routing: RoutingConfig = {
  toolRouting: 'prefix',
  aggregateToolLists: true,
};
```

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `toolRouting` | `'prefix'` | `'prefix'` | The routing strategy. Currently only `prefix` is supported. |
| `aggregateToolLists` | `boolean` | `true` | Whether to aggregate tool lists from all upstreams. |

The routing config is optional. If omitted, the gateway defaults to `{ toolRouting: 'prefix', aggregateToolLists: true }`.

## RouterService

The `RouterService` manages the prefix-to-upstream mapping and resolves incoming tool calls.

```typescript
import { Injectable } from '@nestjs/common';
import { RouterService } from '@nest-mcp/gateway';

@Injectable()
export class MyService {
  constructor(private readonly router: RouterService) {}

  example() {
    // Resolve a prefixed tool name to its upstream and original name
    const route = this.router.resolve('weather_forecast');
    // route = { upstreamName: 'weather', originalToolName: 'forecast' }

    // Get the prefix for an upstream
    const prefix = this.router.getPrefixForUpstream('weather');
    // prefix = 'weather'

    // Build a prefixed name
    const name = this.router.buildPrefixedName('gh', 'search');
    // name = 'gh_search'
  }
}
```

### Key methods

| Method | Description |
|--------|-------------|
| `configure(upstreams, routing)` | Set up the prefix routing table from the upstream configs. Called during bootstrap. Throws when two enabled upstreams share a prefix. |
| `resolve(toolName)` | Matches the longest registered prefix followed by `_`. Returns `{ upstreamName, originalToolName }` or `undefined`. |
| `buildPrefixedName(prefix, toolName)` | Returns `prefix_toolName`. |
| `getPrefixForUpstream(upstreamName)` | Returns the prefix mapped to a given upstream name. |

## How resources and resource templates are prefixed

Resources use a URI-based prefix scheme instead of underscore separation. When a resource from an upstream with prefix `weather` has URI `file:///data.json`, the gateway exposes it as `weather://file:///data.json`. The same applies to resource templates.

When `{prefix}://{upstream URI}` is not a valid URL, the resource is listed as `gateway:{prefix}:{percent-encoded upstream URI}` instead; see [Resources listed under `gateway:` instead of the prefix](#resources-listed-under-gateway-instead-of-the-prefix).

A client reads a resource with the gateway URI exactly as it is listed. The gateway also accepts the form a URL parser gives that URI: parsing `weather://file:///data.json` yields `weather://file///data.json` (the empty port after `file` is dropped), and some clients send that form. Both reach the upstream resource `file:///data.json`. A URI under a resource template works the same way: with the upstream template `notes://{id}` listed as `weather://notes://{id}`, both `weather://notes://42` and `weather://notes//42` read `notes://42` from the upstream.

`resources/read` results use the gateway URI as well: the `uri` of each returned content item is rewritten into the gateway's URI space (`weather://file:///data.json`), so clients can match contents to the URI they requested.

Read failures are returned as JSON-RPC errors, not as text content:

| Situation | Error code |
|-----------|------------|
| URI not known to the gateway, or the upstream reports it as not found (`-32002`) | `-32002`, with `data.uri` set to the gateway URI |
| Upstream rejects the request as invalid (`-32602`) | `-32602` |
| Upstream disconnected, unhealthy, timed out or failed | `-32603`, with a message naming the upstream |

### Resources listed under `gateway:` instead of the prefix

> **These URIs do not start with the upstream prefix.** A resource whose `{prefix}://{upstream URI}` is not a valid URL is listed as `gateway:{prefix}:{upstream URI}`, with the prefix and the upstream URI percent-encoded. A client that selects resources by `{prefix}://` has to match `gateway:{prefix}:` as well.

A resource handler receives the requested URI as a URL, so the gateway can only serve a URI that is one. `{prefix}://{upstream URI}` is not a valid URL in two situations:

- **The prefix is not a URI scheme.** A scheme is a letter followed by letters, digits, `+`, `-` or `.`, so `back_office://file:///data.json` is not a URL. This applies to every resource and resource template of that upstream, and the gateway logs one line at startup naming the form they are listed under.
- **The upstream URI cannot follow `//`.** In `catalog://urn:isbn:9780131103627` the text after `urn:` is read as a port and is not a number. The same happens with `tel:+15550100`, `data:text/plain,hi`, or a URI containing a space. This applies to the individual resource: other resources of the same upstream keep the normal form.

Those resources and templates are listed in the fallback form:

| Upstream prefix | Upstream URI or template | Gateway URI or template |
|-----------------|--------------------------|-------------------------|
| `weather` | `file:///data.json` | `weather://file:///data.json` (normal form) |
| `back_office` | `file:///data.json` | `gateway:back_office:file%3A%2F%2F%2Fdata.json` |
| `back_office` | `notes://{id}` | `gateway:back_office:notes%3A%2F%2F{id}` |
| `catalog` | `urn:isbn:9780131103627` | `gateway:catalog:urn%3Aisbn%3A9780131103627` |
| `catalog` | `urn:isbn:{isbn}` | `gateway:catalog:urn%3Aisbn%3A{isbn}` |
| `catalog` | `shelf://fiction` | `catalog://shelf://fiction` (normal form) |

The rules of the fallback form:

- The prefix and the upstream URI are each encoded with `encodeURIComponent`, so the only `:` characters left are the two separators and the URI contains no `/`. Decoding the two parts gives back the prefix and the upstream URI.
- It is a valid URL for every prefix and every upstream URI, and a URL parser returns it unchanged, so there is a single spelling to send. Read it exactly as it is listed.
- It cannot be confused with a URI of the normal form: those always contain `://`, also for an upstream whose prefix is literally `gateway` (`gateway://file:///data.json`). An upstream with an empty prefix has no `://` in front of its URIs; see the details below for how its URIs are kept apart.
- In a template, the literal text is encoded and the expressions are kept as written. A client expands `gateway:catalog:urn%3Aisbn%3A{isbn}` like any other template, and the gateway reads the upstream template `urn:isbn:{isbn}` with the same variables.
- The `uri` of the contents in a `resources/read` result follows the same rule as the lists.

To keep every resource of an upstream under `{prefix}://`, give the upstream a prefix that is a URI scheme (`back-office` instead of `back_office`). Underscores are fine when the upstream exposes tools and prompts only.

Details worth knowing:

- A template keeps the normal form when URIs under it can be valid URLs. `crm://item:{id}` (upstream `item:{id}`) stays as it is, because a numeric `id` reads as a port; under that template a non-numeric `id` is still refused with `-32602` and a message saying the URI is not a valid URL.
- An upstream with an empty prefix (`toolPrefix: ''`) lists its URIs unchanged, with two exceptions that are listed in the fallback form of the empty prefix, `gateway::{upstream URI}`:
  - A URI that is not a valid URL by itself, such as the relative reference `users/42`, is listed as `gateway::users%2F42`.
  - A URI that is itself a fallback URI (`gateway:`, an encoded part, `:`, an encoded part), which is what an upstream that is another gateway lists. `gateway:catalog:urn%3Aisbn%3A1` is listed as `gateway::gateway%3Acatalog%3Aurn%253Aisbn%253A1`, so it cannot take the place of this gateway's own `catalog` upstream. Other URIs under a `gateway:` scheme, such as `gateway:status` or `gateway://host/path`, are listed unchanged. The same applies to templates.
- In the fallback form, literal text and variable values are percent-encoded alike. Under a template with several variables, such as `gateway:crm:pairs%3A{a}%2F{b}` (upstream `pairs:{a}/{b}`), a value that contains the text between the variables (`/` here) is read as part of the first variable.

### Resource template expressions

The gateway maps a URI under a template back to the upstream by its variables, and it reads simple expressions (`{id}`) only. A URI under an upstream template that uses another expression form, such as `{+path}`, is listed but answers "not found", and the values of form-style query expressions (`{?page}`) are not forwarded to the upstream.

## How prompts are prefixed

Prompts follow the same underscore-based prefixing as tools. An upstream prompt named `summarize` from an upstream with prefix `gh` becomes `gh_summarize` in the gateway.

The upstream's prompt `arguments` are advertised in the gateway's `prompts/list` (name, description, required), and the arguments a client passes to `prompts/get` are forwarded to the upstream unchanged. Argument values are strings, as in the MCP specification. A `prompts/get` for an unknown prompt fails with `-32602`; upstream failures fail with the upstream's `-32602` (for example a missing required argument) or `-32603`.

## Metadata passthrough

Besides names, descriptions, schemas and MIME types, the gateway forwards the optional display metadata of upstream items to its own lists:

| List | Forwarded fields |
|------|------------------|
| `tools/list` | `title`, `icons`, `annotations`, `outputSchema`, `execution`, `_meta` |
| `resources/list` | `title`, `icons`, `_meta` |
| `resources/templates/list` | `title`, `icons`, `_meta` |
| `prompts/list` | `title`, `icons`, `_meta`, `arguments` |

Tool `execution` is dropped when the upstream declares `taskSupport: 'optional'` or `'required'`, because the gateway forwards tool calls without task augmentation and cannot run them as tasks. Resource `size` and `annotations`, resource-template `annotations` and prompt-argument `title` are kept on the aggregated items (`GatewayService.listResources()`, etc.) but are not yet included in the gateway's own list responses.

Tool call results are forwarded with their `structuredContent` and `_meta`, so tools that advertise an `outputSchema` keep returning conforming structured results through the gateway.

## Aggregator services

The gateway includes four aggregator services that collect items from all healthy upstreams:

| Service | Aggregates |
|---------|-----------|
| `ToolAggregatorService` | Tools -- applies prefix to tool names |
| `ResourceAggregatorService` | Resources -- applies prefix to URIs, or the `gateway:` fallback form |
| `ResourceTemplateAggregatorService` | Resource templates -- applies prefix to URI templates, or the `gateway:` fallback form |
| `PromptAggregatorService` | Prompts -- applies prefix to prompt names |

All aggregators support pagination via `drainAllPages` from `@nest-mcp/common`, so they correctly handle upstream servers that paginate their list responses.

Each aggregator caches its results after the initial aggregation. You can access the cached data without re-fetching via methods like `getCachedTools()`, `getCachedResources()`, `getCachedPrompts()`, and `getCachedTemplates()`. `refreshUpstream(upstreamName)` re-fetches one upstream's items and replaces only that upstream's entries in the cache; the gateway calls it when an upstream reports a list change or reconnects.

## See Also

- [Upstreams](./upstreams.md) -- configuring `toolPrefix`
- [Policies](./policies.md) -- policy rules match against prefixed tool names
- [Caching](./caching.md) -- cache rules match against prefixed tool names
