/**
 * 文件作用：LangGraph 三节点工作流（Week 9 Day 2）。
 *
 * 图结构：
 *   START → recognizeIntent ──需要工具──→ executeTool → summarize → END
 *              ├──────────无需工具────────→ summarize → END
 *              └──────────模型异常────────→ END
 *
 * 与 Week 8 手写循环的区别：
 * - 控制流由「边」声明，路由函数只读 state.intent，不执行任何业务；
 * - 每个节点只返回状态增量，不再手写消息数组的增删；
 * - 工具执行仍走 ToolRegistry，校验、超时、审批、审计一个都不少。
 *
 * Day 2 只做单轮：意图识别 → 执行一次 → 总结。工具调用循环和最大步数留到 Day 3。
 */

import { END, START, StateGraph } from '@langchain/langgraph';
import type { ApprovalHandler } from '../approval';
import type { AuditEntry } from '../audit';
import { AgentError } from '../errors';
import type { ToolRegistry } from '../tool-registry';
import { createToolRegistry } from '../tools/registry';
import type { AgentDecide, AgentMessage, AgentToolDescriptor } from '../types';
import { WorkflowState } from './state';
import type { WorkflowStep, WorkflowToolResult } from './state';

export interface LangGraphWorkflowOptions {
  /** 决策函数：可传原生 createModelDecide()，也可传 LangChain 版决策链 */
  decide: AgentDecide;
  /** 可注入自定义注册表；缺省创建内置模拟工具注册表 */
  registry?: ToolRegistry;
  /** 使用内置注册表时，是否注册 refundOrder 写工具 */
  includeWriteTools?: boolean;
  approvalHandler?: ApprovalHandler;
  /** 缺省系统提示词 */
  system?: string;
  /** 缺省操作者，写入审计 */
  actor?: string;
}

export interface LangGraphWorkflowRunOptions {
  task: string;
  system?: string;
  actor?: string;
  /** 单次运行覆盖审批渠道 */
  approvalHandler?: ApprovalHandler;
}

export interface LangGraphWorkflowResult {
  answer: string | null;
  stopReason: 'completed' | 'model_error';
  intent?: unknown;
  toolResult?: WorkflowToolResult;
  /** 按节点顺序记录的轨迹：节点名、状态、工具、入参、输出、错误、耗时 */
  steps: WorkflowStep[];
  error?: string;
  actor: string;
  /** 本次运行新增的审计记录 */
  audit: readonly AuditEntry[];
  durationMs: number;
}

export interface LangGraphWorkflow {
  registry: ToolRegistry;
  run(options: LangGraphWorkflowRunOptions): Promise<LangGraphWorkflowResult>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 工具输出写回消息时统一转字符串，避免把对象直接塞进上下文。 */
function describeValue(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** 构建初始消息：图的状态里只有 task，模型需要的是标准消息序列。 */
function baseMessages(task: string, system?: string): AgentMessage[] {
  const messages: AgentMessage[] = [];
  if (system) messages.push({ role: 'system', content: system });
  messages.push({ role: 'user', content: task });
  return messages;
}

/**
 * 按一次运行的实际依赖编译图。
 *
 * 每次 run 都重新 compile：actor / approvalHandler 是运行级参数，
 * 直接闭包捕获比在节点里读 config 更直观，编译成本也可以忽略。
 */
function compileWorkflow(params: {
  decide: AgentDecide;
  registry: ToolRegistry;
  descriptors: readonly AgentToolDescriptor[];
  actor: string;
  approvalHandler?: ApprovalHandler;
}) {
  const { decide, registry, descriptors, actor, approvalHandler } = params;

  const intentNode = async (state: typeof WorkflowState.State) => {
    const startedAt = Date.now();
    try {
      const decision = await decide({
        messages: baseMessages(state.task, state.system),
        step: 1,
        tools: descriptors,
      });
      const step: WorkflowStep =
        decision.type === 'tool'
          ? {
              node: 'recognizeIntent',
              status: 'ok',
              tool: decision.tool,
              input: decision.input,
              durationMs: Date.now() - startedAt,
            }
          : {
              node: 'recognizeIntent',
              status: 'no_tool',
              output: decision.answer,
              durationMs: Date.now() - startedAt,
            };
      return { intent: decision, steps: [step] };
    } catch (error) {
      const message = errorMessage(error);
      return {
        error: `意图识别失败：${message}`,
        stopReason: 'model_error' as const,
        answer: null,
        steps: [
          {
            node: 'recognizeIntent' as const,
            status: 'model_error' as const,
            error: message,
            durationMs: Date.now() - startedAt,
          },
        ],
      };
    }
  };

  const executeToolNode = async (state: typeof WorkflowState.State) => {
    const startedAt = Date.now();
    const decision = state.intent;
    // 条件边已经保证只有工具意图才会进入本节点；这里再断言一次是防御编程错误。
    if (!decision || decision.type !== 'tool') {
      throw new AgentError('工具执行节点只接收工具意图', 'AGENT_INVALID_OPTIONS');
    }

    const result = await registry.execute(decision.tool, decision.input, {
      actor,
      approvalHandler,
    });
    const step: WorkflowStep = result.ok
      ? {
          node: 'executeTool',
          status: 'tool_ok',
          tool: decision.tool,
          input: decision.input,
          output: result.output,
          durationMs: Date.now() - startedAt,
        }
      : {
          node: 'executeTool',
          status: 'tool_error',
          tool: decision.tool,
          input: decision.input,
          error: result.error?.message,
          durationMs: Date.now() - startedAt,
        };

    return {
      toolResult: {
        ok: result.ok,
        output: result.output,
        error: result.error?.message,
        errorCode: result.error?.code,
      },
      steps: [step],
    };
  };

  const summarizeNode = async (state: typeof WorkflowState.State) => {
    const startedAt = Date.now();
    const finishStep = (
      status: 'ok' | 'model_error',
      output?: unknown,
      error?: string,
    ): WorkflowStep => ({
      node: 'summarize',
      status,
      output,
      error,
      durationMs: Date.now() - startedAt,
    });

    if (state.error) {
      return {
        answer: null,
        stopReason: 'model_error' as const,
        steps: [finishStep('model_error', undefined, state.error)],
      };
    }

    const intent = state.intent;
    if (!intent) {
      const message = '缺少意图识别结果';
      return {
        answer: null,
        stopReason: 'model_error' as const,
        error: message,
        steps: [finishStep('model_error', undefined, message)],
      };
    }

    // 无需工具时，意图节点的回答已经是最终回答，不必再花一次模型调用。
    if (intent.type === 'final') {
      return {
        answer: intent.answer,
        stopReason: 'completed' as const,
        steps: [finishStep('ok', intent.answer)],
      };
    }

    const toolResult = state.toolResult;
    if (!toolResult) {
      const message = '缺少工具执行结果';
      return {
        answer: null,
        stopReason: 'model_error' as const,
        error: message,
        steps: [finishStep('model_error', undefined, message)],
      };
    }

    const observation = toolResult.ok
      ? describeValue(toolResult.output)
      : describeValue({ error: toolResult.error, code: toolResult.errorCode });
    const messages: AgentMessage[] = [
      ...baseMessages(state.task, state.system),
      { role: 'assistant', content: '', toolCall: { tool: intent.tool, input: intent.input } },
      { role: 'tool', tool: intent.tool, content: observation },
    ];

    try {
      // 总结阶段不提供工具：Day 2 不做循环，避免模型再发起一次调用。
      const decision = await decide({ messages, step: 2, tools: [] });
      if (decision.type === 'tool') {
        const message = '总结阶段不应再调用工具';
        return {
          answer: null,
          stopReason: 'model_error' as const,
          error: message,
          steps: [finishStep('model_error', undefined, message)],
        };
      }
      return {
        answer: decision.answer,
        stopReason: 'completed' as const,
        steps: [finishStep('ok', decision.answer)],
      };
    } catch (error) {
      const message = `结果总结失败：${errorMessage(error)}`;
      return {
        answer: null,
        stopReason: 'model_error' as const,
        error: message,
        steps: [finishStep('model_error', undefined, message)],
      };
    }
  };

  /**
   * 条件边：只读 state，不执行业务。
   * 模型异常时直接结束，避免把一个必然失败的流程带进总结节点。
   */
  const routeAfterIntent = (state: typeof WorkflowState.State): string => {
    if (state.error) return END;
    return state.intent?.type === 'tool' ? 'executeTool' : 'summarize';
  };

  return new StateGraph(WorkflowState)
    .addNode('recognizeIntent', intentNode)
    .addNode('executeTool', executeToolNode)
    .addNode('summarize', summarizeNode)
    .addEdge(START, 'recognizeIntent')
    .addConditionalEdges('recognizeIntent', routeAfterIntent, ['executeTool', 'summarize', END])
    .addEdge('executeTool', 'summarize')
    .addEdge('summarize', END)
    .compile();
}

export function createLangGraphWorkflow(
  options: LangGraphWorkflowOptions,
): LangGraphWorkflow {
  const registry =
    options.registry ??
    createToolRegistry({
      includeWriteTools: options.includeWriteTools,
      approvalHandler: options.approvalHandler,
    });
  const descriptors = registry.descriptors();

  return {
    registry,
    async run(runOptions) {
      const task = runOptions.task?.trim();
      if (!task) {
        throw new AgentError('task 不能为空', 'AGENT_INVALID_TASK');
      }

      const actor = runOptions.actor ?? options.actor ?? 'system';
      // 同一注册表可能被多次运行复用：重置调用计数，只返回本次新增审计。
      registry.resetCallCounts();
      const auditOffset = registry.audit.list().length;
      const startedAt = Date.now();

      const graph = compileWorkflow({
        decide: options.decide,
        registry,
        descriptors,
        actor,
        approvalHandler: runOptions.approvalHandler ?? options.approvalHandler,
      });
      const state = await graph.invoke({
        task,
        system: runOptions.system ?? options.system,
      });

      return {
        answer: state.answer,
        stopReason: state.stopReason,
        intent: state.intent,
        toolResult: state.toolResult,
        steps: state.steps,
        error: state.error,
        actor,
        audit: registry.audit.list().slice(auditOffset),
        durationMs: Date.now() - startedAt,
      };
    },
  };
}
