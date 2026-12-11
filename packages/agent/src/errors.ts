/**
 * 文件作用：Agent 包的错误类型（Week 8 Day 1）。
 *
 * 循环内部的可恢复问题（工具报错、未知工具）不抛异常，而是回填给模型继续决策；
 * 只有调用方传错了参数才抛 AgentError，避免把编程错误当成运行时故障吞掉。
 */

export type AgentErrorCode =
  | 'AGENT_INVALID_TASK'
  | 'AGENT_INVALID_OPTIONS'
  | 'AGENT_DUPLICATE_TOOL';

export class AgentError extends Error {
  readonly code: AgentErrorCode;

  constructor(message: string, code: AgentErrorCode) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
  }
}
