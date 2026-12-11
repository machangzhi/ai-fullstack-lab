/**
 * 文件作用：把真实模型的原生 Tool Calling 接进手写 Agent Loop（Week 8 Day 4）。
 *
 * 循环本身一行不改：它只依赖「决策函数」这个接口，
 * 这里把 messages + tools 翻译成 Chat Completions 请求，再把响应翻译回 AgentDecision：
 *   assistant 返回 tool_calls → { type: 'tool', tool, input }
 *   assistant 返回纯文本       → { type: 'final', answer }
 *
 * 工具描述直接来自注册表下发的 descriptor（含 Zod 推导的 inputSchema），
 * 因此「模型看到的参数定义」与「服务端执行的校验」始终是同一份。
 */

import type { AgentDecide, AgentMessage, AgentToolDescriptor } from './types';
import type {
  ChatCompletionRequest,
  ChatCompletionResponse,
  ChatMessage,
  ChatToolCall,
  ModelTransport,
} from './model-transport';

/** 没有声明 Schema 的工具按「无参数对象」下发，避免请求体出现非法 tools。 */
const EMPTY_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

export interface ModelDecideOptions {
  transport: ModelTransport;
  model: string;
  temperature?: number;
  toolChoice?: 'auto' | 'none';
}

/**
 * 把 Agent 的消息流翻译成 Chat Completions 消息。
 *
 * 供应商要求 tool 消息用 tool_call_id 对应某次 assistant 调用，
 * 而 Agent 轨迹只保存「工具名 + 入参」，所以在转换时按出现顺序生成稳定的
 * call_1、call_2……同一次请求内前后一致即可，供应商不会跨请求校验该 id。
 */
export function toChatMessages(messages: readonly AgentMessage[]): ChatMessage[] {
  const converted: ChatMessage[] = [];
  let lastCallId: string | undefined;
  let callSeq = 0;

  for (const message of messages) {
    if (message.role === 'assistant' && message.toolCall) {
      callSeq += 1;
      const callId = `call_${callSeq}`;
      lastCallId = callId;
      converted.push({
        role: 'assistant',
        content: message.content.trim() === '' ? null : message.content,
        tool_calls: [
          {
            id: callId,
            type: 'function',
            function: {
              name: message.toolCall.tool,
              arguments: JSON.stringify(message.toolCall.input ?? {}),
            },
          },
        ],
      });
      continue;
    }

    if (message.role === 'tool') {
      converted.push({
        role: 'tool',
        content: message.content,
        // 正常流程一定先有 assistant.tool_calls；兜底 id 只为消息结构完整。
        tool_call_id: lastCallId ?? `call_${callSeq}`,
      });
      continue;
    }

    converted.push({ role: message.role, content: message.content });
  }

  return converted;
}

/** 模型给的是 JSON 字符串：解析失败时原样返回，交给工具校验去拒绝并解释原因。 */
function parseArguments(raw: string | undefined): unknown {
  if (!raw || raw.trim() === '') return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function buildTools(descriptors: readonly AgentToolDescriptor[]) {
  return descriptors.map((descriptor) => ({
    type: 'function' as const,
    function: {
      name: descriptor.name,
      description: descriptor.description,
      parameters: descriptor.inputSchema ?? EMPTY_PARAMETERS,
    },
  }));
}

/** 生成一个由真实模型驱动的决策函数，直接传给 runAgentLoop 的 decide。 */
export function createModelDecide(options: ModelDecideOptions): AgentDecide {
  return async (context) => {
    const request: ChatCompletionRequest = {
      model: options.model,
      messages: toChatMessages(context.messages),
      ...(context.tools.length > 0
        ? {
            tools: buildTools(context.tools),
            tool_choice: options.toolChoice ?? 'auto',
          }
        : {}),
      ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
    };

    const response: ChatCompletionResponse = await options.transport(request);
    const message = response.choices?.[0]?.message;
    if (!message) {
      throw new Error('模型响应缺少 choices[0].message');
    }

    const toolCalls: ChatToolCall[] = message.tool_calls ?? [];
    if (toolCalls.length === 0) {
      const answer = message.content?.trim();
      if (!answer) {
        throw new Error('模型既没有返回内容，也没有请求调用工具');
      }
      return { type: 'final', answer };
    }

    // AgentDecision 一次只表达一个动作；并行调用需要循环层配合，留到后续版本。
    if (toolCalls.length > 1) {
      throw new Error(`暂不支持一次返回多个工具调用（收到 ${toolCalls.length} 个）`);
    }

    const call = toolCalls[0];
    const name = call.function?.name;
    if (!name) {
      throw new Error('模型返回的工具调用缺少函数名');
    }

    return {
      type: 'tool',
      tool: name,
      input: parseArguments(call.function.arguments),
      reasoning: message.content?.trim() || undefined,
    };
  };
}
