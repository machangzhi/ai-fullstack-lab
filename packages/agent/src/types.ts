/**
 * 文件作用：Agent 循环的类型契约（Week 8 Day 1）。
 *
 * 这里刻意不依赖 LangChain / LangGraph：
 * 先手写一遍「思考 → 行动 → 观察」的循环，才能在看框架源码时知道
 * 它究竟替我们管理了哪些状态（消息、轨迹、终止条件）。
 */

/** 工具调用：只描述「调用什么、传什么」，不关心怎么执行。 */
export interface AgentToolCall {
  tool: string;
  input: unknown;
}

/** 模型每轮的决策：要么继续调用工具，要么给出最终回答。 */
export type AgentDecision =
  | { type: 'tool'; tool: string; input: unknown; reasoning?: string }
  | { type: 'final'; answer: string; reasoning?: string };

/**
 * 工具的权限等级。
 * read 只读取数据；write 会产生副作用（下单、退款），Day 5 起默认走人工审批。
 */
export type ToolPermission = 'read' | 'write';

/**
 * 参数声明（Week 8 Day 2）。
 *
 * 先用手写的轻量声明描述「参数叫什么、什么类型、是否必填」，
 * Day 3 换成 Zod Schema 后，这份声明由 Schema 推导，不用两处维护。
 */
export interface AgentToolParameter {
  name: string;
  type: 'string' | 'number' | 'boolean';
  required: boolean;
  description: string;
}

/** 注册给模型的工具。参数 Schema 校验与超时在 Day 3 的 ToolRegistry 里做。 */
export interface AgentTool {
  name: string;
  description: string;
  /** 缺省按 read 处理：宁可少给权限，也不要默认给出写权限 */
  permission?: ToolPermission;
  parameters?: readonly AgentToolParameter[];
  run: (input: unknown) => unknown | Promise<unknown>;
}

/** 发给模型的工具描述（不含函数本身，便于序列化进 Prompt）。 */
export interface AgentToolDescriptor {
  name: string;
  description: string;
  permission?: ToolPermission;
  parameters?: readonly AgentToolParameter[];
}

export type AgentMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; toolCall?: AgentToolCall }
  | { role: 'tool'; tool: string; content: string };

export type AgentStepStatus =
  | 'tool_ok'
  | 'tool_error'
  | 'unknown_tool'
  | 'skipped'
  | 'final'
  | 'model_error';

/** 一轮执行轨迹：模型决策 + 工具入参 + 工具结果，可直接落库回放。 */
export interface AgentStep {
  /** 从 1 开始，与模型看到的轮次一致 */
  index: number;
  decision: 'tool' | 'final';
  status: AgentStepStatus;
  reasoning?: string;
  tool?: string;
  input?: unknown;
  output?: unknown;
  error?: string;
  durationMs: number;
}

export type AgentStopReason =
  | 'completed'
  | 'max_steps'
  | 'no_progress'
  | 'tool_failure'
  | 'model_error';

export interface AgentRunResult {
  stopReason: AgentStopReason;
  /** 只有 completed 时非空 */
  answer: string | null;
  steps: AgentStep[];
  messages: AgentMessage[];
  durationMs: number;
}

export interface AgentDecideContext {
  messages: readonly AgentMessage[];
  /** 当前轮次，从 1 开始 */
  step: number;
  tools: readonly AgentToolDescriptor[];
}

/** 决策函数：Day 1 由脚本注入，Day 4 换成真实模型的 Tool Calling。 */
export type AgentDecide = (
  context: AgentDecideContext,
) => AgentDecision | Promise<AgentDecision>;

export interface AgentRunOptions {
  task: string;
  system?: string;
  tools: AgentTool[];
  decide: AgentDecide;
  /** 最大轮次，范围 1~20，默认 6 */
  maxSteps?: number;
  /** 同一 tool + input 允许重复执行的次数，超过即判定原地打转，默认 2 */
  maxRepeatedCalls?: number;
  /** 连续工具失败（未知工具 / 抛错）达到该次数就停止，默认 3 */
  maxConsecutiveFailures?: number;
}
