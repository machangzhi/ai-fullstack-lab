/**
 * 文件作用：把现有 OpenAI 兼容传输层适配成 LangChain ChatModel（Week 9 Day 1）。
 *
 * 这个适配器只做协议转换：
 * - BaseMessage / ToolMessage → Chat Completions messages；
 * - LangChain bindTools() → OpenAI function tools；
 * - Chat Completions 响应 → AIMessageChunk（含 tool_calls）。
 * 密钥、超时和 HTTP 错误仍由 Week 8 的 ModelTransport 负责。
 */

import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type {
  BaseChatModelCallOptions,
  BindToolsInput,
} from '@langchain/core/language_models/chat_models';
import type { BaseLanguageModelInput } from '@langchain/core/language_models/base';
import { AIMessageChunk } from '@langchain/core/messages';
import type { AIMessage, BaseMessage, ToolMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import type { Runnable } from '@langchain/core/runnables';
import { toJsonSchema } from '@langchain/core/utils/json_schema';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type {
  ChatCompletionResponse,
  ChatMessage,
  ChatToolCall,
  ChatToolSchema,
  ModelTransport,
} from '../model-transport';

export interface TransportChatModelCallOptions extends BaseChatModelCallOptions {
  tools?: ChatToolSchema[];
  temperature?: number;
}

export interface TransportChatModelOptions {
  transport: ModelTransport;
  model: string;
  temperature?: number;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  return JSON.stringify(content) ?? String(content);
}

function rawToolCalls(message: AIMessage): ChatToolCall[] {
  const valid = (message.tool_calls ?? []).map((call, index) => ({
    id: call.id ?? `call_${index + 1}`,
    type: 'function' as const,
    function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
  }));
  const invalid = (message.invalid_tool_calls ?? []).map((call, index) => ({
    id: call.id ?? `call_invalid_${index + 1}`,
    type: 'function' as const,
    function: { name: call.name ?? '', arguments: call.args ?? '' },
  }));
  return [...valid, ...invalid];
}

/** LangChain 消息 → 现有传输层消息。 */
export function fromLangChainMessages(messages: readonly BaseMessage[]): ChatMessage[] {
  return messages.map((message) => {
    const type = message.getType();
    if (type === 'ai') {
      const toolCalls = rawToolCalls(message as AIMessage);
      return {
        role: 'assistant',
        content: contentText(message.content),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      };
    }
    if (type === 'tool') {
      const toolMessage = message as ToolMessage;
      return {
        role: 'tool',
        content: contentText(toolMessage.content),
        tool_call_id: toolMessage.tool_call_id,
      };
    }
    return {
      role: type === 'human' ? 'user' : type === 'system' ? 'system' : 'user',
      content: contentText(message.content),
    };
  });
}

function isOpenAITool(value: BindToolsInput): value is ChatToolSchema {
  return (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'function' &&
    'function' in value
  );
}

function formatTool(value: BindToolsInput): ChatToolSchema {
  if (isOpenAITool(value)) return value;
  const structured = value as StructuredToolInterface;
  if (!structured.name || !structured.schema) {
    throw new Error('TransportChatModel 只支持 StructuredTool 或 OpenAI function tool');
  }
  return {
    type: 'function',
    function: {
      name: structured.name,
      description: structured.description,
      parameters: toJsonSchema(structured.schema) as Record<string, unknown>,
    },
  };
}

/** 最小 ChatModel：不绑定供应商 SDK，便于离线注入假传输层。 */
export class TransportChatModel extends BaseChatModel<TransportChatModelCallOptions> {
  private readonly transport: ModelTransport;
  private readonly model: string;
  private readonly temperature?: number;

  constructor(options: TransportChatModelOptions) {
    super({});
    this.transport = options.transport;
    this.model = options.model;
    this.temperature = options.temperature;
  }

  _llmType(): string {
    return 'openai-compatible-transport';
  }

  bindTools(
    tools: BindToolsInput[],
    kwargs?: Partial<TransportChatModelCallOptions>,
  ): Runnable<BaseLanguageModelInput, AIMessageChunk, TransportChatModelCallOptions> {
    return this.withConfig({
      ...kwargs,
      tools: tools.map(formatTool),
      tool_choice: kwargs?.tool_choice ?? 'auto',
    });
  }

  async _generate(
    messages: BaseMessage[],
    options: this['ParsedCallOptions'],
  ): Promise<ChatResult> {
    const response: ChatCompletionResponse = await this.transport({
      model: this.model,
      messages: fromLangChainMessages(messages),
      ...(options.tools?.length
        ? {
            tools: options.tools,
            tool_choice: options.tool_choice === 'none' ? 'none' : 'auto',
          }
        : {}),
      ...(options.temperature ?? this.temperature) === undefined
        ? {}
        : { temperature: options.temperature ?? this.temperature },
    });

    const responseMessage = response.choices?.[0]?.message;
    if (!responseMessage) {
      throw new Error('模型响应缺少 choices[0].message');
    }

    // 原始 arguments 放进 tool_call_chunks，由 LangChain 的懒解析同时生成
    // tool_calls 与 invalid_tool_calls；直接传 invalid_tool_calls 会在无 chunk 时丢失。
    const message = new AIMessageChunk({
      content: responseMessage.content ?? '',
      tool_call_chunks: (responseMessage.tool_calls ?? []).map((call, index) => ({
        id: call.id,
        name: call.function.name,
        args: call.function.arguments,
        index,
        type: 'tool_call_chunk',
      })),
    });

    return {
      generations: [{ text: contentText(message.content), message }],
      llmOutput: response.usage ? { tokenUsage: response.usage } : {},
    };
  }
}
