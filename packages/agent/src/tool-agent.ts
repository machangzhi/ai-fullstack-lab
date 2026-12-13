/**
 * 文件作用：Tool Agent v1 的统一入口（Week 8 Day 6）。
 *
 * Day 1~5 的零件已经可以分别工作；这个入口负责按固定顺序组合它们：
 *   模型 Tool Calling → Agent Loop → ToolRegistry → 审批 / 审计 / 轨迹。
 * 调用方只需要提供模型传输层和任务，不必每次手动拼装注册表与 decide。
 */

import type { ApprovalHandler } from './approval';
import type { AuditEntry, AuditLog } from './audit';
import { runAgentLoop } from './agent-loop';
import { createModelDecide } from './model-decide';
import type { ModelTransport } from './model-transport';
import { ToolRegistry } from './tool-registry';
import { createToolRegistry } from './tools/registry';
import type { AgentRunResult } from './types';

export interface ToolAgentOptions {
  transport: ModelTransport;
  model: string;
  /** 可注入自定义注册表；缺省创建内置模拟工具注册表 */
  registry?: ToolRegistry;
  /** 使用内置注册表时，是否注册 refundOrder 写工具 */
  includeWriteTools?: boolean;
  approvalHandler?: ApprovalHandler;
  auditLog?: AuditLog;
  /** 缺省操作者，单次运行可以覆盖 */
  actor?: string;
  system?: string;
  temperature?: number;
  maxSteps?: number;
  maxRepeatedCalls?: number;
  maxConsecutiveFailures?: number;
}

export interface ToolAgentRunOptions {
  task: string;
  actor?: string;
  system?: string;
  /** 单次运行覆盖审批渠道，例如按请求注入当前用户的确认会话 */
  approvalHandler?: ApprovalHandler;
}

export interface ToolAgentResult extends AgentRunResult {
  actor: string;
  /** 本次运行产生的审计记录，不包含同一注册表此前的记录 */
  audit: readonly AuditEntry[];
}

export interface ToolAgent {
  registry: ToolRegistry;
  run(options: ToolAgentRunOptions): Promise<ToolAgentResult>;
}

export function createToolAgent(options: ToolAgentOptions): ToolAgent {
  const registry =
    options.registry ??
    createToolRegistry({
      includeWriteTools: options.includeWriteTools,
      approvalHandler: options.approvalHandler,
      auditLog: options.auditLog,
    });
  const decide = createModelDecide({
    transport: options.transport,
    model: options.model,
    temperature: options.temperature,
  });

  return {
    registry,
    async run(runOptions) {
      const actor = runOptions.actor ?? options.actor ?? 'system';
      // 一个 Agent 的多次运行可能共享注册表；只返回本次新增审计，避免调用方重复消费。
      const auditOffset = registry.audit.list().length;
      const result = await runAgentLoop({
        task: runOptions.task,
        system: runOptions.system ?? options.system,
        tools: registry.toAgentTools({
          actor,
          approvalHandler: runOptions.approvalHandler ?? options.approvalHandler,
        }),
        decide,
        maxSteps: options.maxSteps,
        maxRepeatedCalls: options.maxRepeatedCalls,
        maxConsecutiveFailures: options.maxConsecutiveFailures,
      });

      return {
        ...result,
        actor,
        audit: registry.audit.list().slice(auditOffset),
      };
    },
  };
}
