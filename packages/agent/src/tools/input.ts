/**
 * 文件作用：工具入参的 Zod 校验与错误格式化（Week 8 Day 3，替换 Day 2 的手写校验）。
 *
 * 校验规则只在 Schema 里写一次：工具单独调用、注册表执行、Day 4 生成 JSON Schema
 * 都从同一份定义出发，不会出现「文档说必填、代码没校验」的漂移。
 */

import type { ZodError, ZodType } from 'zod';
import { ToolError } from '../errors';

/** 把 Zod 的 issue 列表转成「字段: 原因」，便于回填给模型和写入审计。 */
export function formatIssues(error: ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.join('.');
    return path ? `${path}: ${issue.message}` : issue.message;
  });
}

/**
 * 解析入参；失败时抛 TOOL_INVALID_INPUT，业务逻辑一行都不会执行。
 * 成功返回的是 Schema 转换后的值（例如字符串已 trim）。
 */
export function parseToolInput<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const issues = formatIssues(parsed.error);
    throw new ToolError(`参数校验失败：${issues.join('；')}`, 'TOOL_INVALID_INPUT');
  }
  return parsed.data;
}
