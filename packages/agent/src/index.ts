/**
 * 文件作用：Agent 包的公共出口（Week 8 Day 1 / Day 2）。
 *
 * Day 1：手写循环与类型契约；
 * Day 2：三个只读模拟工具（订单、客户、指标）。
 * 工具注册表（Day 3）、真实模型 Tool Calling（Day 4）、
 * 审批与审计（Day 5）会在这个包内继续增量扩展。
 */

export { AgentError, ToolError } from './errors';
export type { AgentErrorCode, ToolErrorCode } from './errors';
export { isAgentFailure, runAgentLoop } from './agent-loop';
export {
  calculateMetric,
  calculateMetricTool,
  mockCustomers,
  mockOrders,
  queryCustomer,
  queryCustomerTool,
  queryOrder,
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
  ToolInput,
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
  AgentToolParameter,
  ToolPermission,
} from './types';
