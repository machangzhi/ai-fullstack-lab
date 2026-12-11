/**
 * 文件作用：Agent 包的公共出口（Week 8 Day 1 ~ Day 3）。
 *
 * Day 1：手写循环与类型契约；
 * Day 2：三个只读模拟工具（订单、客户、指标）；
 * Day 3：ToolRegistry（Zod 校验、超时、调用上限、错误隔离）。
 * 真实模型 Tool Calling（Day 4）、审批与审计（Day 5）会继续在这个包内增量扩展。
 */

export { AgentError, ToolError } from './errors';
export type { AgentErrorCode, ToolErrorCode } from './errors';
export { isAgentFailure, runAgentLoop } from './agent-loop';
export { ToolExecutionError, ToolRegistry } from './tool-registry';
export type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionErrorCode,
  ToolExecutionResult,
  ToolRegistryOptions,
} from './tool-registry';
export {
  calculateMetric,
  calculateMetricSchema,
  calculateMetricTool,
  createToolRegistry,
  mockCustomers,
  mockOrders,
  queryCustomer,
  queryCustomerSchema,
  queryCustomerTool,
  queryOrder,
  queryOrderSchema,
  queryOrderTool,
  readOnlyTools,
} from './tools';
export type {
  CustomerRecord,
  CustomerTier,
  MetricResult,
  OrderItem,
  OrderRecord,
  OrderStatus,
} from './tools';
export type {
  AgentDecide,
  AgentDecideContext,
  AgentDecision,
  AgentMessage,
  AgentRunOptions,
  AgentRunResult,
  AgentStep,
  AgentStepStatus,
  AgentStopReason,
  AgentTool,
  AgentToolCall,
  AgentToolDescriptor,
  ToolPermission,
} from './types';
