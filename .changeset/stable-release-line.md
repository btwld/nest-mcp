---
"@nest-mcp/core": major
"@nest-mcp/client": major
"@nest-mcp/manager": major
"@nest-mcp/conformance": major
"@nest-mcp/server": major
"@nest-mcp/apps": major
"@nest-mcp/auth": major
"@nest-mcp/observability": major
"@nest-mcp/gateway": major
"@nest-mcp/nestjs": major
---

First stable release of the 2.x line. The packages build on the v2 MCP TypeScript SDK, implement the `2026-07-28` protocol revision, target NestJS 12 and Node.js 22.13 or newer, and are ESM-only. From this release the line follows Semantic Versioning: no breaking changes to the public API within 2.x.

The 1.x line stays available under a `1` version range (`@nest-mcp/server@1`, `@nest-mcp/client@1`, `@nest-mcp/gateway@1`). 2.x has a different package layout and API, so moving to it is a migration rather than an in-place upgrade.
