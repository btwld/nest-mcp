# @nest-mcp/server

Build [Model Context Protocol](https://modelcontextprotocol.io) servers with NestJS. Expose tools, resources, prompts, and completions to AI clients through decorators, with built-in auth, resilience, middleware, and multiple transport options.

## Installation

```bash
npm install @nest-mcp/server@1 @nest-mcp/common@1
# peer dependencies
npm install @modelcontextprotocol/sdk @nestjs/common @nestjs/core reflect-metadata rxjs zod
```

Or with pnpm:

```bash
pnpm add @nest-mcp/server@1 @nest-mcp/common@1
pnpm add @modelcontextprotocol/sdk @nestjs/common @nestjs/core reflect-metadata rxjs zod
```

## Quick Start

```typescript
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { McpModule } from '@nest-mcp/server';
import { McpTransportType } from '@nest-mcp/common';
import { ToolsService } from './tools.service';

@Module({
  imports: [
    McpModule.forRoot({
      name: 'my-mcp-server',
      version: '1.0.0',
      transport: McpTransportType.STREAMABLE_HTTP,
    }),
  ],
  providers: [ToolsService],
})
class AppModule {}

async function bootstrap() {
  // bodyParser: false — the MCP transports read the raw request stream
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  await app.listen(3000);
}
bootstrap();
```

```typescript
// tools.service.ts
import { Injectable } from '@nestjs/common';
import { Tool } from '@nest-mcp/server';
import { z } from 'zod';

@Injectable()
export class ToolsService {
  @Tool({
    name: 'greet',
    description: 'Say hello',
    parameters: z.object({ name: z.string() }),
  })
  async greet(args: { name: string }) {
    return `Hello, ${args.name}!`;
  }
}
```

## Features

- **Decorator-driven** -- `@Tool`, `@Resource`, `@ResourceTemplate`, `@Prompt`, `@Completion`
- **Multiple transports** -- Streamable HTTP, SSE, and STDIO
- **OAuth 2.1 resource server** -- Bearer-token verification (JWKS or introspection), audience validation, RFC 9728 protected-resource metadata, per-tool scopes and roles
- **Resilience** -- Rate limiting, circuit breaker, retry, timeout
- **Middleware** -- Global and per-tool request pipeline
- **Dynamic registration** -- Add/remove tools, resources, prompts at runtime
- **Session management** -- Per-session state, resource subscriptions, task tracking
- **Testing utilities** -- `createMcpTestApp` and `mockMcpContext`

## Documentation

| Topic | Description |
|-------|-------------|
| [Getting Started](./getting-started.md) | Minimal working example |
| [Module](./module.md) | `McpModule.forRoot` / `forRootAsync` / `forFeature` |
| [Dependency Injection](./dependency-injection.md) | Singleton vs request-scoped providers, `REQUEST` injection |
| [Decorators](./decorators.md) | `@Tool`, `@Resource`, `@ResourceTemplate`, `@Prompt`, `@Completion` |
| [Auth Decorators](./auth-decorators.md) | `@Public`, `@Scopes`, `@Roles`, `@Guards` |
| [Resilience Decorators](./resilience-decorators.md) | `@RateLimit`, `@Retry`, `@CircuitBreaker`, `@Timeout` |
| [Transports](./transports.md) | SSE, Streamable HTTP, STDIO |
| [Auth](./auth.md) | `McpAuthModule`, OAuth resource server, verifiers, guards |
| [Recipe: better-auth](./auth-better-auth.md) | better-auth `mcp` plugin as the authorization server |
| [Resilience](./resilience.md) | Rate limiter, circuit breaker, retry services |
| [Middleware](./middleware.md) | `@UseMiddleware`, `MiddlewareService` |
| [Elicitation](./elicitation.md) | `ctx.elicit` protocol elicitation, `McpElicitationModule` HTTP fallback |
| [Exposure](./exposure.md) | Catalog presentation: eager/search/lazy strategies, per-client resolvers |
| [Dynamic Builders](./dynamic-builders.md) | `McpToolBuilder`, `McpResourceBuilder`, `McpPromptBuilder` |
| [Execution Pipeline](./execution-pipeline.md) | Request lifecycle |
| [Sessions](./sessions.md) | `SessionManager`, `ResourceSubscriptionManager`, `TaskManager` |
| [Testing](./testing.md) | `createMcpTestApp`, `mockMcpContext` |

## See Also

- [`@nest-mcp/common`](../common/README.md) -- Shared interfaces and utilities
- [`@nest-mcp/client`](../client/README.md) -- MCP client for NestJS
- [`@nest-mcp/gateway`](../gateway/README.md) -- MCP gateway/aggregator
