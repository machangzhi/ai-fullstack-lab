/**
 * 文件作用：LangChain 版模型决策链（Week 9 Day 1）。
 *
 * Prompt(MessagesPlaceholder) → ChatModel.bindTools(tools) → AIMessageChunk。
 * 输出保留 tool_calls，而不是急着转成纯文本；否则 Agent 无法继续执行工具。
 */

import { AIMessageChunk, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import type { BaseMessage } from '@langchain/core/messages';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatPromptTemplate, MessagesPlaceholder } from '@langchain/core/prompts';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { AgentDecide, AgentMessage } from '../types';

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  return JSON.stringify(content) ?? String(content);
}

/** 将 Week 8 的消息轨迹转换为 LangChain 消息，保持 call id 配对。 */
export function toLangChainMessages(messages: readonly AgentMessage[]): BaseMessage[] {
  const converted: BaseMessage[] = [];
  let lastCallId: string | undefined;
  let callSeq = 0;

  for (const message of messages) {
    if (message.role === 'system') {
      converted.push(new SystemMessage(message.content));
      continue;
    }
    if (message.role === 'user') {
      converted.push(new HumanMessage(message.content));
      continue;
    }
    if (message.role === 'tool') {
      converted.push(
        new ToolMessage({
          content: message.content,
          tool_call_id: lastCallId ?? `call_${callSeq}`,
          name: message.tool,
        }),
      );
      continue;
    }

    if (!message.toolCall) {
      converted.push(new AIMessageChunk({ content: message.content }));
      continue;
    }

    callSeq += 1;
    const callId = `call_${callSeq}`;
    lastCallId = callId;
    const input = message.toolCall.input;
    const isObject = typeof input === 'object' && input !== null && !Array.isArray(input);
    converted.push(
      new AIMessageChunk({
        content: message.content,
        tool_calls: isObject
          ? [{ id: callId, name: message.toolCall.tool, args: input as Record<string, unknown> }]
          : [],
        invalid_tool_calls: isObject
          ? []
          : [
              {
                id: callId,
                name: message.toolCall.tool,
                args: typeof input === 'string' ? input : JSON.stringify(input),
              },
            ],
      }),
    );
  }

  return converted;
}

/** 用 Prompt + ChatModel 组成可复用的单轮决策 Runnable。 */
export function createLangChainDecide(
  model: BaseChatModel,
  tools: StructuredToolInterface[],
): AgentDecide {
  if (!model.bindTools) {
    throw new Error('该 ChatModel 不支持 bindTools()，无法执行 Tool Calling');
  }

  const prompt = ChatPromptTemplate.fromMessages([new MessagesPlaceholder('messages')]);
  const chain = prompt.pipe(model.bindTools(tools));

  return async (context) => {
    const output = await chain.invoke({ messages: toLangChainMessages(context.messages) });
    const chunks = output.tool_call_chunks ?? [];

    if (chunks.length > 1) {
      throw new Error(`暂不支持一次返回多个工具调用（收到 ${chunks.length} 个）`);
    }
    if (chunks.length === 1) {
      const chunk = chunks[0];
      if (!chunk.name) throw new Error('模型返回的工具调用缺少函数名');
      const raw = chunk.args ?? '';
      let input: unknown = raw;
      try {
        input = raw.trim() === '' ? {} : JSON.parse(raw);
      } catch {
        // 以原始 chunk 为准；当前 LangChain 可能把非法 JSON 静默变成空对象。
      }
      return { type: 'tool', tool: chunk.name, input };
    }

    const validCalls = output.tool_calls ?? [];
    const invalidCalls = output.invalid_tool_calls ?? [];
    const totalCalls = validCalls.length + invalidCalls.length;

    if (totalCalls > 1) {
      throw new Error(`暂不支持一次返回多个工具调用（收到 ${totalCalls} 个）`);
    }

    if (validCalls.length === 1) {
      return {
        type: 'tool',
        tool: validCalls[0].name,
        input: validCalls[0].args,
        reasoning: contentText(output.content).trim() || undefined,
      };
    }

    if (invalidCalls.length === 1) {
      const call = invalidCalls[0];
      if (!call.name) throw new Error('模型返回的工具调用缺少函数名');
      // 与原生实现一致：非法 JSON 交给工具层拒绝，而不是在协议层丢失错误上下文。
      return { type: 'tool', tool: call.name, input: call.args ?? '' };
    }

    const answer = contentText(output.content).trim();
    if (!answer) {
      throw new Error('模型既没有返回内容，也没有请求调用工具');
    }
    return { type: 'final', answer };
  };
}
