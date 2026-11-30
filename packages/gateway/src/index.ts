// @nest-mcp/gateway - NestJS MCP Gateway

// Module
export { McpGatewayModule } from './mcp-gateway.module';
export type { McpGatewayOptions, McpGatewayAsyncOptions } from './mcp-gateway.module';

// Gateway service
export { GatewayService, MCP_RESOURCE_NOT_FOUND_CODE } from './gateway.service';
export type {
  GatewayCallToolResult,
  GatewayCallToolOptions,
  GatewayUpstreamCallOptions,
} from './gateway.service';
export type {
  GatewayCompleteContext,
  GatewayReadResourceResult,
  GatewayGetPromptResult,
  GatewayCompleteResult,
} from './gateway.service';

// Routing
export { RouterService } from './routing/router.service';
export { ToolAggregatorService } from './routing/tool-aggregator.service';
export type { AggregatedTool, ToolInputSchema } from './routing/tool-aggregator.service';
export { ResourceAggregatorService } from './routing/resource-aggregator.service';
export type {
  AggregatedResource,
  AggregatedResourceAnnotations,
} from './routing/resource-aggregator.service';
export { ResourceTemplateAggregatorService } from './routing/resource-template-aggregator.service';
export type { AggregatedResourceTemplate } from './routing/resource-template-aggregator.service';
export { PromptAggregatorService } from './routing/prompt-aggregator.service';
export type {
  AggregatedPrompt,
  AggregatedPromptArgument,
} from './routing/prompt-aggregator.service';
export type {
  RoutingConfig,
  ToolRoutingStrategy,
  ResolvedRoute,
} from './routing/route-config.interface';

// Upstream
export { UpstreamManagerService } from './upstream/upstream-manager.service';
export type { UpstreamCallForwarders } from './upstream/upstream-manager.service';
export { HealthCheckerService } from './upstream/health-checker.service';
export {
  DEFAULT_CALLER_POOL_IDLE_TIMEOUT_MS,
  DEFAULT_CALLER_POOL_MAX_SIZE,
  UpstreamCredentialsError,
  callerTokenPassthrough,
} from './upstream/upstream-credentials';
export type { ResolvedUpstreamCaller } from './upstream/upstream-credentials';
export type { UpstreamClientLease } from './upstream/upstream-client-pool';
export type {
  UpstreamCaller,
  UpstreamCallerContext,
  UpstreamCallerCredentials,
  UpstreamCallerCredentialsResolver,
  UpstreamCallerPoolOptions,
  UpstreamChangeEvent,
  UpstreamChangeListener,
  UpstreamConfig,
  UpstreamCredentials,
  UpstreamListKind,
  UpstreamTransportType,
  UpstreamStatus,
} from './upstream/upstream.interface';

// Policies
export { PolicyEngineService } from './policies/policy-engine.service';
export type {
  PolicyEffect,
  PolicyRule,
  PolicyContext,
  PoliciesConfig,
  PolicyEvaluationResult,
} from './policies/policy.interface';

// Cache
export { ResponseCacheService } from './cache/response-cache.service';
export type {
  CacheConfig,
  CacheRule,
  CacheEntry,
} from './cache/cache.interface';

// Transform
export { RequestTransformService } from './transform/request-transform.service';
export type {
  RequestTransformFn,
  ToolCallRequest,
} from './transform/request-transform.service';
export { ResponseTransformService } from './transform/response-transform.service';
export type {
  ResponseTransformFn,
  ToolCallResponse,
} from './transform/response-transform.service';

// Tasks
export { TaskAggregatorService } from './task/task-aggregator.service';

// Utils
export { matchGlobPattern } from './utils/pattern-matcher';
export { collectFulfilled } from './utils/settled-results';

// Re-export everything from @nest-mcp/common for convenience —
// users only need to install @nest-mcp/gateway
export * from '@nest-mcp/common';
