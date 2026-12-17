# @nest-mcp/server

Framework-neutral MCP v2 server runtime built on the official `@modelcontextprotocol/server`
2.x SDK. Install Zod 4.2 or newer alongside it when using the recommended schema authoring style
below.

## Install

```sh
pnpm add @nest-mcp/server @modelcontextprotocol/node@2 @modelcontextprotocol/server@2 zod@^4.4.3
```

```ts
import { McpServerRuntime } from "@nest-mcp/server";
import { z } from "zod/v4";

const artifactReadInput = z.object({ id: z.string() });

const runtime = new McpServerRuntime({
	name: "artifact-tools",
	serverInfo: { name: "artifact-tools", version: "1.0.0" },
	features: [
		(server) => {
			server.registerTool("artifact.read", { inputSchema: artifactReadInput }, async ({ id }) => ({
				content: [{ type: "text", text: id }],
			}));
		},
	],
});

// Web-standard hosting:
export default { fetch: (request: Request) => runtime.fetch(request) };

// Node/Nest/Express/Fastify hosting:
const nodeHandler = runtime.toNodeHandler();
```

`createMcpHandler` creates a fresh official SDK server per HTTP request, matching MCP
`2026-07-28`'s stateless model. Features should register capabilities cheaply and close over
long-lived pools rather than create them per request.

`serveStdio()` returns a connection handle owned by the runtime. Closing the handle removes it
from runtime ownership; closing the runtime or its registry closes every still-active stdio
connection before shutdown resolves.

Shutdown rejects new work, closes official HTTP/stdio handlers, and waits for requests or server
builds already accepted by the wrapper. `shutdownTimeoutMs` bounds the complete close and
quiescence phase (30 seconds by
default); expiration is reported as a cleanup failure rather than allowing `close()` to claim a
clean shutdown while application middleware is still running.

`onError` may return a promise. Reporter throws and rejections are observed and isolated so a
logging or telemetry outage never changes protocol results or becomes an unhandled rejection.

The `@nest-mcp/server/auth` subpath adds fail-closed bearer-token verification and optional RFC
9728/RFC 8414 metadata. It treats the MCP server as an OAuth resource server; use a dedicated
identity provider to issue tokens.

## HTTP security posture

Every runtime gates HTTP dispatch through `definition.httpSecurity` before middleware and the SDK
handler run. The defaults are safe without configuration: browser requests from routable origins
are rejected (requests without an `Origin` header always pass), CORS answers the preflights the
2026-07-28 revision requires for `Mcp-Method`/`Mcp-Name` and tool-defined `Mcp-Param-*` headers, and request bodies are capped at 1 MiB on
both the Node stream and the fetch layer.

```ts
const runtime = new McpServerRuntime({
	name: "artifact",
	serverInfo: { name: "artifact", version: "1.0.0" },
	httpSecurity: {
		allowedOriginHostnames: ["app.example.com"],
		cors: { additionalAllowedHeaders: ["x-tenant"] },
		maxBodyBytes: 262_144,
	},
});
```

Pre-dispatch rejections surface to the runtime observer as `request:rejected` events with the HTTP
status. `@nest-mcp/server/security` also exports the building blocks (`resolveMcpHttpSecurity`,
`hardenMcpFetch`, `McpHardenedServer`, `withMcpNodeBodyLimit`) for hand-wired compositions; an
outer hardened facade owns the posture for requests it admits, and the runtime's inner gate defers
to it.

## Resource subscriptions

`subscriptions/listen` lets a client name resource URIs to be notified about, and
`runtime.notify.resourceUpdated(uri)` reaches every open subscription that names the URI. Set
`resourceSubscriptionAuthorization` to decide which URIs a caller may listen to:

```ts
import { allowMcpOperation, denyMcpOperation } from "@nest-mcp/core";

const runtime = new McpServerRuntime({
	name: "inbox",
	serverInfo: { name: "inbox", version: "1.0.0" },
	resourceSubscriptionAuthorization: {
		authorize: ({ input, context }) =>
			input.uris.every((uri) => uri === `inbox://${context.principal?.subject}`)
				? allowMcpOperation()
				: denyMcpOperation("A caller listens to its own inbox only."),
	},
});
```

The policy runs after `middleware`, before the stream opens, for every HTTP
`subscriptions/listen` that names at least one URI. A denial, a thrown error or a malformed
decision answers HTTP 403 with a JSON-RPC error and opens nothing. Without a policy every listen
is served. See [Security and OAuth](../../docs/security-and-oauth.md#resource-subscriptions).

## Multi-round input

The package re-exports the official v2 `inputRequired`, `acceptedContent`, and `inputResponse`
helpers. A tool, prompt, or resource callback can return `inputRequired(...)`; an official modern
client fulfils the embedded elicitation and retries the original operation. Nest-decorated
callbacks use the same official server context and require no separate transport machinery.

If a flow carries facts across rounds, treat `requestState` as attacker-controlled. Configure the
official signed codec on the server and bind it to every authorization dimension that matters:

```ts
import {
	acceptedContent,
	createRequestStateCodec,
	fromJsonSchema,
	inputRequired,
	McpServerRuntime,
} from "@nest-mcp/server";

const confirmationSchema = fromJsonSchema<{ confirm: boolean }>({
	type: "object",
	properties: { confirm: { type: "boolean" } },
	required: ["confirm"],
});
const titleSchema = fromJsonSchema<{ title: string }>({
	type: "object",
	properties: { title: { type: "string" } },
	required: ["title"],
});
const emptySchema = fromJsonSchema<Record<string, never>>({
	type: "object",
	properties: {},
	additionalProperties: false,
});

const stateCodec = createRequestStateCodec<{ step: "confirmed" }>({
	key: requestStateSigningKey, // At least 32 bytes; shared by every runtime replica.
	ttlSeconds: 300,
	// authorizationContext returns the stable tenant + end-user identity for this request.
	bind: (context) => `${context.mcpReq.method}\0${authorizationContext(context)}`,
});

const runtime = new McpServerRuntime({
	name: "artifact-tools",
	serverInfo: { name: "artifact-tools", version: "1.0.0" },
	serverOptions: {
		requestState: { verify: (state, context) => stateCodec.verify(state, context) },
	},
	features: [
		(server) => {
			server.registerTool("publish", { inputSchema: emptySchema }, async (_arguments, context) => {
				const state = context.mcpReq.requestState<{ step: "confirmed" }>();
				if (state?.step !== "confirmed") {
					const confirmation = acceptedContent(
						context.mcpReq.inputResponses,
						"confirm",
						confirmationSchema,
					);
					if (confirmation?.confirm !== true) {
						return inputRequired({
							inputRequests: {
								confirm: inputRequired.elicit({
									message: "Publish this artifact?",
									requestedSchema: confirmationSchema,
								}),
							},
						});
					}
					return inputRequired({
						inputRequests: {
							title: inputRequired.elicit({
								message: "Artifact title?",
								requestedSchema: titleSchema,
							}),
						},
						// Mint the claim only after the confirmation above was validated.
						requestState: await stateCodec.mint({ step: "confirmed" }, context),
					});
				}
				const title = acceptedContent(context.mcpReq.inputResponses, "title", titleSchema);
				if (title === undefined) {
					return inputRequired({
						inputRequests: {
							title: inputRequired.elicit({
								message: "Artifact title?",
								requestedSchema: titleSchema,
							}),
						},
						requestState: await stateCodec.mint({ step: "confirmed" }, context),
					});
				}
				return {
					content: [{ type: "text", text: `Published ${title.title}` }],
				};
			});
		},
	],
});
```

The codec signs but does not encrypt its payload. Do not place secrets in `requestState`, and do
not mint authorization claims before the corresponding response has been validated. For a
single-round confirmation, use `acceptedContent` directly and omit state entirely. An OAuth
`clientId` identifies the calling application and is not necessarily the end user; include the
tenant and subject in the binding whenever state influences user-level authorization.

## Verified application principals

The default token-free principal contains client ID, scopes, expiry, and resource. An OAuth
client ID identifies the calling application, not necessarily its end user. Configure
`principalClaims(authInfo)` when verified provider data must supply a subject or tenant for
authorization and request-state binding:

```ts
const runtime = new McpServerRuntime({
	name: "artifact-tools",
	serverInfo: { name: "artifact-tools", version: "1.0.0" },
	principalClaims: (authInfo) => ({
		subject: verifiedStringClaim(authInfo.extra, "sub"),
		tenantId: verifiedStringClaim(authInfo.extra, "tenant_id"),
	}),
});
```

The resolver runs only after the resource-server verifier has produced `AuthInfo`. Nest MCP accepts
only non-empty `subject` and `tenantId` strings from it; the bearer token and arbitrary
provider-specific `extra` fields are never copied to operation context. The verified OAuth
resource URL is projected as its canonical string rather than as a mutable `URL` object.

## Events extension

`@nest-mcp/server/events` serves the MCP Events extension (`io.modelcontextprotocol/events`,
protocol revision 2026-07-28): `events/list`, `events/poll`, `events/stream` and, with a webhook
registry, `events/subscribe` and `events/unsubscribe`. The extension handles the protocol;
your provider says which events exist, who may read them, and where occurrences come from.

```ts
import { McpServerRuntime } from "@nest-mcp/server";
import {
	createMcpEventsFeature,
	mcpEventMatchesArguments,
	McpEventsError,
} from "@nest-mcp/server/events";
import { createSsrfGuardedFetch } from "@nest-mcp/auth";

const runtime = new McpServerRuntime({
	name: "builds",
	serverInfo: { name: "builds", version: "1.0.0" },
	features: [
		createMcpEventsFeature({
			provider: {
				list: (_params, ctx) => ({ events: [buildFinished] }),
				// Occurrences after `cursor`, each with the cursor right after it. A null cursor
				// means "from now": no events and a fresh cursor. An expired one is not an
				// error: answer a fresh cursor with `truncated: true`. A `maxAgeMs` lookback moves
				// the start: an empty read answers the cursor at its cutoff, and a read with
				// occurrences answers `startCursor`, the position just before the first of them.
				read: (request, ctx) => builds.read(ctx.principal, request),
				// Optional: wake open streams when something new may be ready.
				watch: (request, ctx, wake) => builds.onChange(ctx.principal, wake),
				webhooks: subscriptionStore, // optional: enables events/subscribe
			},
			webhooks: { fetch: createSsrfGuardedFetch() },
			// Optional: the caller check, the arguments' schema and the subscription filter.
			authorize: (_request, ctx) => {
				if (!ctx.build.principal?.scopes.includes("events:read")) {
					throw McpEventsError.forbidden("Reading events needs the events:read scope.");
				}
			},
			argumentsSchema: (name) => (name === "build.finished" ? buildFinishedArguments : undefined),
			matches: mcpEventMatchesArguments,
		}),
	],
});
```

- **Authorization** starts with the `authorize` option, when there is one: it runs before the
  provider for every request, with the method and, for a request about one event, its name and
  arguments, plus the request context and the principal (the serving unit's verified subject
  unless `principal` says otherwise). Throw `McpEventsError.forbidden(…)` to refuse. For a stream
  it runs again before each later read, so a caller whose access is withdrawn receives
  `terminated`. The provider's methods get the same context and still decide what exists:
  they throw `.notFound("event", …)`, `.forbidden(…)` or `.invalidParams(…)` to refuse.
- **Arguments**: `argumentsSchema(name, context)` answers the Standard Schema (a Zod object, for
  example) of an event's subscription arguments. The client's arguments are validated with it
  before `authorize` and the provider run; a failure is `InvalidParams` with the issues in
  `data.issues`. Everything downstream receives the schema's output. A webhook subscription's
  id stays derived from the arguments as the client sent them.
- **Matching**: when the provider reads a feed wider than one subscription, `matches(occurrence,
subscription, context)` says which occurrences belong to it; the rest are left out of polls
  and streams, and cursors still advance past them. `mcpEventMatchesArguments` compares each
  argument with the field of the same name in the occurrence's `data`. Webhook deliveries are
  yours to schedule, so apply the same function there.
- **Poll** strips per-occurrence cursors from the result and never advertises a `nextPollMs`
  below `minPollIntervalMs` (1 s).
- **Stream** answers over the request's SSE response: `notifications/events/active` first, then
  `notifications/events/event` with each occurrence's cursor, a heartbeat whenever nothing was sent
  for `heartbeatMs`, and `terminated` when a later read is refused. Without `watch` it reads again
  every `nextPollMs`. Each `active` carries the cursor to resume from if the stream drops before
  the events that follow it arrive: the provider's `startCursor` when events follow (else the
  requested cursor), or, after an empty read that a lookback, an expired cursor or a null one
  moved, the provider's cursor. Set `stream.maxDurationMs` below your platform's request timeout: the stream
  then ends cleanly and the client resumes from its last cursor.
- **Webhooks**: `events/subscribe` requires a principal, an `https:` URL (`webhooks.allowUrl` to
  narrow or, in tests, widen) and a `whsec_` secret, derives the subscription id from
  `(principal, url, name, canonical arguments)`, and verifies the endpoint with the signed
  challenge unless the registry says the principal already verified that URL. The registry
  stores the subscription (an upsert by id; keep the secret encrypted). A new subscription with
  `maxAgeMs` reads once with the lookback, durably queues the occurrences that read returns as
  the first deliveries, and keeps and answers the read's cursor (after them, or the cutoff when
  there were none); later deliveries read from that cursor without the lookback. A subscribe for
  a stored id refreshes it and keeps its position. Deliveries are yours to
  schedule: `sendMcpEventsWebhook` posts one signed occurrence or control envelope (Standard
  Webhooks headers plus `X-MCP-Subscription-Id`, no redirects, 256 KiB cap) and says whether a
  failure is worth retrying with the same `webhookId`. Pass an SSRF-guarded `fetch`, and check
  authorization again before each delivery.
- `verifyMcpEventsWebhook` checks a delivery on the receiving side.

In Nest, attach it from a server contributor (`attachMcpEvents(server, context, options)`), so the
provider can be an injectable service.
