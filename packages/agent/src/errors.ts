/**
 * 文件作用：Agent 包的错误类型（Week 8 Day 1）。
 *
 * 循环内部的可恢复问题（工具报错、未知工具）不抛异常，而是回填给模型继续决策；
 * 只有调用方传错了参数才抛 AgentError，避免把编程错误当成运行时故障吞掉。
 */

export type AgentErrorCode =
  | 'AGENT_INVALID_TASK'
  | 'AGENT_INVALID_OPTIONS'
  | 'AGENT_DUPLICATE_TOOL'
  | 'AGENT_INVALID_TOOL';

export class AgentError extends Error {
  readonly code: AgentErrorCode;

  constructor(message: string, code: AgentErrorCode) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
  }
}

/**
 * 工具错误（Week 8 Day 2）。
 *
 * 工具内部只抛这两类错误，循环会把 message 回填给模型：
 * - TOOL_INVALID_INPUT：参数不合法，业务逻辑完全不执行；
 * - TOOL_NOT_FOUND：参数合法但查无记录，属于可解释的空结果。
 */
export type ToolErrorCode = 'TOOL_INVALID_INPUT' | 'TOOL_NOT_FOUND';

export class ToolError extends Error {
  readonly code: ToolErrorCode;

  constructor(message: string, code: ToolErrorCode) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}
