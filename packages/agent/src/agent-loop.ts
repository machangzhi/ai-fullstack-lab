/**
 * 文件作用：手写 Agent Loop（Week 8 Day 1）。
 *
 * 循环结构就是 ReAct 的最小实现：
 *   模型决策（Thought）→ 执行工具（Action）→ 把结果写回消息（Observation）
 * 直到模型给出最终回答，或触发终止条件。
 *
 * 终止条件必须由代码保证，不能只靠 Prompt：
 * - maxSteps：轮次上限，防止模型无限调用；
 * - maxRepeatedCalls：同一工具 + 同一入参反复出现，判定原地打转；
 * - maxConsecutiveFailures：连续失败说明工具或参数不可用，及时止损。
 *
 * 决策函数通过参数注入，所以离线测试可以用脚本模拟模型，
 * Day 4 再替换成真实模型的 Tool Calling。
 */

import { AgentError } from './errors';
import type {
  AgentDecision,
  AgentMessage,
  AgentRunOptions,
  AgentRunResult,
  AgentStep,
  AgentStepStatus,
  AgentStopReason,
  AgentToolDescriptor,
} from './types';

const DEFAULT_MAX_STEPS = 6;
const DEFAULT_MAX_REPEATED_CALLS = 2;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;

/** 工具返回值统一转成可读字符串写回消息，避免把对象直接塞进上下文。 */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** 用「工具名 + 序列化入参」判断是否重复调用。 */
function callKey(tool: string, input: unknown): string {
  try {
    return `${tool}:${JSON.stringify(input)}`;
  } catch {
    return `${tool}:${String(input)}`;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function normalizeOptions(options: AgentRunOptions): {
  task: string;
  maxSteps: number;
  maxRepeatedCalls: number;
  maxConsecutiveFailures: number;
} {
  const task = options.task?.trim();
  if (!task) {
    throw new AgentError('task 不能为空', 'AGENT_INVALID_TASK');
  }

  const maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS;
  if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 20) {
    throw new AgentError('maxSteps 必须是 1~20 的整数', 'AGENT_INVALID_OPTIONS');
  }

  const maxRepeatedCalls = options.maxRepeatedCalls ?? DEFAULT_MAX_REPEATED_CALLS;
  if (!Number.isInteger(maxRepeatedCalls) || maxRepeatedCalls < 1) {
    throw new AgentError('maxRepeatedCalls 必须是不小于 1 的整数', 'AGENT_INVALID_OPTIONS');
  }

  const maxConsecutiveFailures =
    options.maxConsecutiveFailures ?? DEFAULT_MAX_CONSECUTIVE_FAILURES;
  if (!Number.isInteger(maxConsecutiveFailures) || maxConsecutiveFailures < 1) {
    throw new AgentError('maxConsecutiveFailures 必须是不小于 1 的整数', 'AGENT_INVALID_OPTIONS');
  }

  if (typeof options.decide !== 'function') {
    throw new AgentError('decide 必须是函数', 'AGENT_INVALID_OPTIONS');
  }

  return { task, maxSteps, maxRepeatedCalls, maxConsecutiveFailures };
}

/**
 * 执行一次 Agent 任务。
 *
 * 不抛工具异常：工具失败会作为 Observation 回填，让模型有机会换工具或直接回答。
 */
export async function runAgentLoop(options: AgentRunOptions): Promise<AgentRunResult> {
  const { task, maxSteps, maxRepeatedCalls, maxConsecutiveFailures } =
    normalizeOptions(options);

  const startedAt = Date.now();
  const steps: AgentStep[] = [];

  const tools = new Map<string, AgentRunOptions['tools'][number]>();
  for (const tool of options.tools ?? []) {
    if (!tool?.name) {
      throw new AgentError('工具必须有 name', 'AGENT_INVALID_OPTIONS');
    }
    if (tools.has(tool.name)) {
      throw new AgentError(`工具名重复：${tool.name}`, 'AGENT_DUPLICATE_TOOL');
    }
    tools.set(tool.name, tool);
  }

  const descriptors: AgentToolDescriptor[] = [...tools.values()].map(
    ({ name, description, permission = 'read', inputSchema }) => ({
      name,
      description,
      permission,
      inputSchema,
    }),
  );

  const messages: AgentMessage[] = [];
  if (options.system) {
    messages.push({ role: 'system', content: options.system });
  }
  messages.push({ role: 'user', content: task });

  const seenCalls = new Map<string, number>();
  let consecutiveFailures = 0;

  const finish = (stopReason: AgentStopReason, answer: string | null): AgentRunResult => ({
    stopReason,
    answer,
    steps,
    messages,
    durationMs: Date.now() - startedAt,
  });

  const pushStep = (step: Omit<AgentStep, 'durationMs'>, startedAtMs: number): void => {
    steps.push({ ...step, durationMs: Date.now() - startedAtMs });
  };

  for (let index = 1; index <= maxSteps; index += 1) {
    const decisionStartedAt = Date.now();

    let decision: AgentDecision;
    try {
      // 传快照而不是同一个数组引用：决策函数拿到的上下文不应在后续轮次被悄悄改写。
      decision = await options.decide({ messages: [...messages], step: index, tools: descriptors });
    } catch (error) {
      pushStep(
        {
          index,
          decision: 'tool',
          status: 'model_error',
          error: `模型决策失败：${errorMessage(error)}`,
        },
        decisionStartedAt,
      );
      return finish('model_error', null);
    }

    if (decision.type === 'final') {
      const answer = decision.answer.trim();
      messages.push({ role: 'assistant', content: answer });
      pushStep(
        { index, decision: 'final', status: 'final', reasoning: decision.reasoning },
        decisionStartedAt,
      );
      return finish('completed', answer);
    }

    const key = callKey(decision.tool, decision.input);
    const callCount = (seenCalls.get(key) ?? 0) + 1;
    seenCalls.set(key, callCount);

    // 不是立即中断，而是先把「为什么停」写进轨迹，便于复盘是模型陷入了循环。
    if (callCount > maxRepeatedCalls) {
      pushStep(
        {
          index,
          decision: 'tool',
          status: 'skipped',
          tool: decision.tool,
          input: decision.input,
          reasoning: decision.reasoning,
          error: `重复调用超过 ${maxRepeatedCalls} 次，判定无进展`,
        },
        decisionStartedAt,
      );
      return finish('no_progress', null);
    }

    const tool = tools.get(decision.tool);
    if (!tool) {
      const error = `未注册的工具：${decision.tool}`;
      messages.push({
        role: 'assistant',
        content: decision.reasoning ?? '',
        toolCall: { tool: decision.tool, input: decision.input },
      });
      messages.push({
        role: 'tool',
        tool: decision.tool,
        content: describeValue({ error }),
      });
      pushStep(
        {
          index,
          decision: 'tool',
          status: 'unknown_tool',
          tool: decision.tool,
          input: decision.input,
          reasoning: decision.reasoning,
          error,
        },
        decisionStartedAt,
      );

      consecutiveFailures += 1;
      if (consecutiveFailures >= maxConsecutiveFailures) {
        return finish('tool_failure', null);
      }
      continue;
    }

    try {
      const output = await tool.run(decision.input);
      messages.push({
        role: 'assistant',
        content: decision.reasoning ?? '',
        toolCall: { tool: decision.tool, input: decision.input },
      });
      messages.push({ role: 'tool', tool: decision.tool, content: describeValue(output) });
      pushStep(
        {
          index,
          decision: 'tool',
          status: 'tool_ok',
          tool: decision.tool,
          input: decision.input,
          output,
          reasoning: decision.reasoning,
        },
        decisionStartedAt,
      );
      consecutiveFailures = 0;
    } catch (error) {
      const message = errorMessage(error);
      messages.push({
        role: 'assistant',
        content: decision.reasoning ?? '',
        toolCall: { tool: decision.tool, input: decision.input },
      });
      messages.push({ role: 'tool', tool: decision.tool, content: describeValue({ error: message }) });
      pushStep(
        {
          index,
          decision: 'tool',
          status: 'tool_error',
          tool: decision.tool,
          input: decision.input,
          reasoning: decision.reasoning,
          error: message,
        },
        decisionStartedAt,
      );

      consecutiveFailures += 1;
      if (consecutiveFailures >= maxConsecutiveFailures) {
        return finish('tool_failure', null);
      }
    }
  }

  return finish('max_steps', null);
}

/** 便于调用方按状态判断是否需要人工介入。 */
export function isAgentFailure(status: AgentStepStatus): boolean {
  return status === 'tool_error' || status === 'unknown_tool' || status === 'model_error';
}
