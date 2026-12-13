/**
 * 文件作用：Agent 包的公共出口（Week 8 Day 1 ~ Day 4）。
 *
 * Day 1：手写循环与类型契约；
 * Day 2：三个只读模拟工具（订单、客户、指标）；
 * Day 3：ToolRegistry（Zod 校验、超时、调用上限、错误隔离）；
 * Day 4：模型原生 Tool Calling 的决策适配器与 fetch 传输层；
 * Day 5：写工具人工确认与执行审计；
 * Day 6：createToolAgent 统一入口与离线验收；
 * Week 9 Day 1：LangChain ChatModel / Tool / Runnable 对照实现；
 * Week 9 Day 2：LangGraph StateGraph 三节点工作流与条件路由。
 */

export { AgentError, ToolError } from './errors';
export type { AgentErrorCode, ToolErrorCode } from './errors';
export { isAgentFailure, runAgentLoop } from './agent-loop';
export { createToolAgent } from './tool-agent';
export type {
  ToolAgent,
  ToolAgentOptions,
  ToolAgentResult,
  ToolAgentRunOptions,
} from './tool-agent';
export { createLangChainToolAgent } from './langchain/agent';
export type { LangChainToolAgentOptions } from './langchain/agent';
export { createLangChainDecide, toLangChainMessages } from './langchain/decide';
export { createLangChainToolSet } from './langchain/tools';
export type { LangChainToolSet } from './langchain/tools';
export { fromLangChainMessages, TransportChatModel } from './langchain/model';
export type {
  TransportChatModelCallOptions,
  TransportChatModelOptions,
} from './langchain/model';
export { createLangGraphWorkflow } from './langgraph/workflow';
export type {
  LangGraphWorkflow,
  LangGraphWorkflowOptions,
  LangGraphWorkflowResult,
  LangGraphWorkflowRunOptions,
} from './langgraph/workflow';
export { WorkflowState } from './langgraph/state';
export type {
  WorkflowNodeName,
  WorkflowStep,
  WorkflowStepStatus,
  WorkflowStopReason,
  WorkflowToolResult,
} from './langgraph/state';
export { AuditLog } from './audit';
export type { AuditApproval, AuditEntry, AuditStatus } from './audit';
export type { ApprovalHandler, ApprovalOutcome, ApprovalRequest } from './approval';
export { ToolExecutionError, ToolRegistry } from './tool-registry';
export type {
  ToolDefinition,
  ToolExecutionContext,
  ToolExecutionErrorCode,
  ToolExecutionOptions,
  ToolExecutionResult,
  ToolRegistryOptions,
} from './tool-registry';
export { createModelDecide, toChatMessages } from './model-decide';
export type { ModelDecideOptions } from './model-decide';
export { createFetchTransport } from './model-transport';
export type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ChatRole,
  ChatToolCall,
  ChatToolSchema,
  FetchLike,
  FetchResponseLike,
  FetchTransportOptions,
  ModelTransport,
} from './model-transport';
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
  refundOrder,
  refundOrderSchema,
  refundOrderTool,
} from './tools';
export type {
  CreateToolRegistryOptions,
  CustomerRecord,
  CustomerTier,
  MetricResult,
  OrderItem,
  OrderRecord,
  OrderStatus,
  RefundResult,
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
