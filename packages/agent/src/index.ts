/**
 * 文件作用：Agent 包的公共出口（Week 8 Day 1）。
 *
 * Day 1 只有手写循环与类型契约；
 * 工具注册表（Day 3）、真实模型 Tool Calling（Day 4）、
 * 审批与审计（Day 5）会在这个包内继续增量扩展。
 */

export { AgentError } from './errors';
export type { AgentErrorCode } from './errors';
export { isAgentFailure, runAgentLoop } from './agent-loop';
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
} from './types';
