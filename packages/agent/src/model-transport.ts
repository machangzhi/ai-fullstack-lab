/**
 * 文件作用：模型传输层（Week 8 Day 4）。
 *
 * 只定义「发一次 Chat Completions 请求」的最小协议，不绑定任何 SDK：
 * - 请求 / 响应结构按 OpenAI 兼容格式描述，DeepSeek 等供应商可直接复用；
 * - fetch 通过参数注入，测试可以完全离线地检查 URL、请求头与 body；
 * - 超时用 AbortController，错误信息只保留状态码与响应片段，不回显密钥。
 */

/** 对话消息：assistant 可带工具调用，tool 必须用 tool_call_id 对应上一轮调用。 */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: ChatRole;
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
}

/** 发给模型的工具声明：parameters 必须是 JSON Schema。 */
export interface ChatToolSchema {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ChatToolSchema[];
  tool_choice?: 'auto' | 'none';
  temperature?: number;
}

export interface ChatCompletionResponse {
  id?: string;
  model?: string;
  choices: Array<{
    message: ChatMessage;
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

/** 一次模型调用：输入请求，返回响应；失败时抛错（由 Agent 记成 model_error）。 */
export type ModelTransport = (request: ChatCompletionRequest) => Promise<ChatCompletionResponse>;

/** 只声明真正用到的字段，便于注入假 fetch，也避免依赖全局 fetch 的类型版本。 */
export interface FetchResponseLike {
  ok: boolean;
  status: number;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<FetchResponseLike>;

export interface FetchTransportOptions {
  baseUrl: string;
  apiKey: string;
  /** 默认 30000ms */
  timeoutMs?: number;
  /** 测试注入用；生产不传，使用全局 fetch */
  fetchImpl?: FetchLike;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_ERROR_BODY_CHARS = 200;

/** 对接 OpenAI 兼容的 /chat/completions 接口。 */
export function createFetchTransport(options: FetchTransportOptions): ModelTransport {
  const url = `${options.baseUrl.replace(/\/+$/, '')}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch: FetchLike = options.fetchImpl ?? fetch;

  return async (request) => {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;

    try {
      timer = setTimeout(() => controller.abort(), timeoutMs);
      const response = await doFetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${options.apiKey}`,
        },
        body: JSON.stringify(request),
        signal: controller.signal,
      });

      const text = await response.text();
      if (!response.ok) {
        // 响应体可能包含供应商错误详情，截断后再抛，避免异常日志过长。
        throw new Error(
          `模型请求失败（HTTP ${response.status}）：${text.slice(0, MAX_ERROR_BODY_CHARS)}`,
        );
      }

      try {
        return JSON.parse(text) as ChatCompletionResponse;
      } catch (error) {
        throw new Error('模型响应不是合法 JSON', { cause: error });
      }
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`模型请求超时（${timeoutMs}ms）`, { cause: error });
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
