/**
 * 文件作用：LangChain.js 版 Tool Agent（Week 9 Day 1）。
 *
 * 与原生 createToolAgent 保持相同输入输出，便于逐场景区对照：
 * - 替换：ChatModel、StructuredTool、Prompt、Runnable、JsonOutputParser；
 * - 保留：循环终止条件、注册表、审批、审计和轨迹结构。
 * Day 2 再把循环迁到 LangGraph StateGraph。
 */

import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { runAgentLoop } from '../agent-loop';
import { createToolRegistry } from '../tools/registry';
import type {
  ToolAgent,
  ToolAgentOptions,
  ToolAgentResult,
} from '../tool-agent';
import { createLangChainDecide } from './decide';
import { createLangChainToolSet } from './tools';

export type LangChainToolAgentOptions = Omit<
  ToolAgentOptions,
  'transport' | 'model' | 'temperature'
> & {
  model: BaseChatModel;
};

export function createLangChainToolAgent(options: LangChainToolAgentOptions): ToolAgent {
  const registry =
    options.registry ??
    createToolRegistry({
      includeWriteTools: options.includeWriteTools,
      approvalHandler: options.approvalHandler,
      auditLog: options.auditLog,
    });

  return {
    registry,
    async run(runOptions): Promise<ToolAgentResult> {
      const actor = runOptions.actor ?? options.actor ?? 'system';
      const auditOffset = registry.audit.list().length;
      const toolSet = createLangChainToolSet(registry, {
        actor,
        approvalHandler: runOptions.approvalHandler ?? options.approvalHandler,
      });
      const result = await runAgentLoop({
        task: runOptions.task,
        system: runOptions.system ?? options.system,
        tools: toolSet.agentTools,
        decide: createLangChainDecide(options.model, toolSet.tools),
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
