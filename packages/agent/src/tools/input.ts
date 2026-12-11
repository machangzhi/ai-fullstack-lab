/**
 * 文件作用：手写参数校验（Week 8 Day 2）。
 *
 * 工具的参数来自模型，属于不可信输入，必须按「白名单 + 类型 + 非空」校验后才进入业务逻辑。
 * Day 3 会用 Zod 替换这里的实现：错误语义（ToolError + TOOL_INVALID_INPUT）保持不变，
 * 所以调用方和测试不需要跟着改。
 */

import { ToolError } from '../errors';

export type ToolInput = Record<string, unknown>;

/** 入参必须是普通对象：数组、null、字符串都直接拒绝。 */
export function readObject(input: unknown): ToolInput {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new ToolError('参数必须是对象', 'TOOL_INVALID_INPUT');
  }
  return input as ToolInput;
}

/** 拒绝未声明的字段：模型臆造参数时，宁可报错也不要把脏数据带进业务。 */
export function assertKnownFields(input: ToolInput, allowed: readonly string[]): void {
  const unknownFields = Object.keys(input).filter((key) => !allowed.includes(key));
  if (unknownFields.length > 0) {
    throw new ToolError(
      `存在未声明的参数：${unknownFields.join('、')}，可用参数：${allowed.join('、')}`,
      'TOOL_INVALID_INPUT',
    );
  }
}

export function readString(input: ToolInput, field: string): string {
  const value = input[field];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolError(`参数 ${field} 必须是非空字符串`, 'TOOL_INVALID_INPUT');
  }
  return value.trim();
}

export function readOptionalString(input: ToolInput, field: string): string | undefined {
  const value = input[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolError(`参数 ${field} 必须是非空字符串`, 'TOOL_INVALID_INPUT');
  }
  return value.trim();
}
