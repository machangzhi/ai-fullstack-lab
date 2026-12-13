/**
 * 文件作用：把 ToolRegistry 包装成 LangChain StructuredTool（Week 9 Day 1）。
 *
 * LangChain 负责工具抽象与输出解析，但业务安全仍由原注册表执行：
 * Zod 校验、超时、次数限制、写操作审批和审计都不会被绕开。
 */

import { JsonOutputParser } from '@langchain/core/output_parsers';
import { ToolInputParsingException, tool as createStructuredTool } from '@langchain/core/tools';
import type { StructuredToolInterface } from '@langchain/core/tools';
import type { JsonSchema7Type } from '@langchain/core/utils/json_schema';
import type { ToolExecutionOptions, ToolRegistry } from '../tool-registry';
import type { AgentTool } from '../types';

const EMPTY_SCHEMA = {
  type: 'object',
  properties: {},
  additionalProperties: false,
} as JsonSchema7Type;

export interface LangChainToolSet {
  /** 传给 ChatModel.bindTools() 的 LangChain 工具 */
  tools: StructuredToolInterface[];
  /** 保持 Week 8 轨迹结构不变的 AgentTool 包装 */
  agentTools: AgentTool[];
}

export function createLangChainToolSet(
  registry: ToolRegistry,
  options: ToolExecutionOptions = {},
): LangChainToolSet {
  const parser = new JsonOutputParser<Record<string, unknown>>();
  const tools: StructuredToolInterface[] = [];
  const agentTools: AgentTool[] = [];

  for (const descriptor of registry.descriptors()) {
    const schema = (descriptor.inputSchema ?? EMPTY_SCHEMA) as JsonSchema7Type;
    const langChainTool = createStructuredTool(
      async (input: unknown) => {
        const result = await registry.execute(descriptor.name, input, options);
        if (!result.ok && result.error) throw result.error;
        return JSON.stringify(result.output ?? {});
      },
      {
        name: descriptor.name,
        description: descriptor.description,
        schema,
      },
    );

    tools.push(langChainTool);
    agentTools.push({
      name: descriptor.name,
      description: descriptor.description,
      permission: descriptor.permission ?? 'read',
      inputSchema: descriptor.inputSchema,
      run: async (input: unknown) => {
        try {
          const output = await langChainTool.invoke(input as Record<string, unknown>);
          const text = typeof output === 'string' ? output : JSON.stringify(output);
          return parser.parse(text);
        } catch (error) {
          if (!(error instanceof ToolInputParsingException)) throw error;
          // LangChain 的 JSON Schema 分支会先抛通用错误；交给注册表重新校验，
          // 以保持与原生实现一致的字段级 TOOL_INVALID_INPUT，且不执行工具。
          const result = await registry.execute(descriptor.name, input, options);
          if (!result.ok && result.error) throw result.error;
          return parser.parse(JSON.stringify(result.output ?? {}));
        }
      },
    });
  }

  return { tools, agentTools };
}
