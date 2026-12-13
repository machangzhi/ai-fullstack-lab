/**
 * 文件作用：LangGraph 工作流的状态定义（Week 9 Day 2）。
 *
 * State 是图的唯一共享数据：每个节点只返回「要改的字段」，由 LangGraph 合并。
 * Day 2 刻意不用 reducer 做消息累积，而是让 steps 用拼接 reducer：
 * 节点只返回自己新增的那一条轨迹，合并规则集中在一处，避免各节点重复展开数组。
 *
 * 字段设计对应三节点：
 * - task / system：输入；
 * - intent：意图识别节点的输出，也是条件边唯一依据；
 * - toolResult：工具执行节点的输出；
 * - answer / stopReason / error：结果总结节点写入的终态。
 */

import { Annotation } from '@langchain/langgraph';
import type { AgentDecision } from '../types';

/**
 * 三个业务节点名，和图中 addNode 的键保持一致。
 * 注意：LangGraph 不允许节点名与状态字段同名，因此这里用 recognizeIntent 而非 intent。
 */
export type WorkflowNodeName = 'recognizeIntent' | 'executeTool' | 'summarize';

/**
 * 节点轨迹状态：
 * - ok：节点正常完成（意图识别为调用工具也算 ok）；
 * - no_tool：意图识别判定无需工具；
 * - tool_ok / tool_error：工具真实执行结果；
 * - model_error：模型或协议异常，图会提前结束。
 */
export type WorkflowStepStatus = 'ok' | 'no_tool' | 'tool_ok' | 'tool_error' | 'model_error';

/** 一条节点执行轨迹，结构与 Week 8 的 AgentStep 保持同一思路：可落库、可回放。 */
export interface WorkflowStep {
  node: WorkflowNodeName;
  status: WorkflowStepStatus;
  tool?: string;
  input?: unknown;
  output?: unknown;
  error?: string;
  durationMs: number;
}

/** 工具执行节点整理后的结果，供结果总结节点和调用方读取。 */
export interface WorkflowToolResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  /** 注册表错误码，例如 TOOL_INVALID_INPUT / TOOL_NOT_APPROVED */
  errorCode?: string;
}

export type WorkflowStopReason = 'completed' | 'model_error';

/**
 * 图状态。
 *
 * 每个字段都显式给 default：
 * LangGraph 的 LastValue 通道在没有默认值且输入未提供时会读不到值，
 * 节点里访问 state.system 这类可选字段就会抛错。
 */
export const WorkflowState = Annotation.Root({
  task: Annotation<string>({
    reducer: (_current, next) => next,
    default: () => '',
  }),
  system: Annotation<string | undefined>({
    reducer: (_current, next) => next,
    default: () => undefined,
  }),
  intent: Annotation<AgentDecision | undefined>({
    reducer: (_current, next) => next,
    default: () => undefined,
  }),
  toolResult: Annotation<WorkflowToolResult | undefined>({
    reducer: (_current, next) => next,
    default: () => undefined,
  }),
  /** 每个节点只追加自己的一条轨迹，这里统一拼接 */
  steps: Annotation<WorkflowStep[]>({
    reducer: (current, next) => [...current, ...next],
    default: () => [],
  }),
  answer: Annotation<string | null>({
    reducer: (_current, next) => next,
    default: () => null,
  }),
  stopReason: Annotation<WorkflowStopReason>({
    reducer: (_current, next) => next,
    default: () => 'completed',
  }),
  error: Annotation<string | undefined>({
    reducer: (_current, next) => next,
    default: () => undefined,
  }),
});
