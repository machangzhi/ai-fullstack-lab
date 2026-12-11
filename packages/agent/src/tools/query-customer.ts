/**
 * 文件作用：queryCustomer —— 按客户编号或邮箱查询客户（Week 8 Day 2 / Day 3）。
 *
 * 两个参数二选一，用 Schema 的 refine 表达跨字段约束，
 * 避免模型给出「看起来查到了，其实查的是另一个维度」的模糊结果。
 */

import { z } from 'zod';
import { ToolError } from '../errors';
import type { AgentTool } from '../types';
import type { CustomerRecord } from './data';
import { mockCustomers } from './data';
import { parseToolInput } from './input';

export const queryCustomerSchema = z
  .strictObject({
    customerId: z.string().trim().min(1, '不能为空').optional().describe('客户编号，例如 C-01'),
    email: z
      .string()
      .trim()
      .min(1, '不能为空')
      .optional()
      .describe('客户邮箱，例如 zhangwei@example.com'),
  })
  .refine((value) => Boolean(value.customerId) !== Boolean(value.email), {
    message: '参数 customerId 与 email 必须且只能提供一个',
    path: [],
  });

export function queryCustomer(input: unknown): CustomerRecord {
  const { customerId, email } = parseToolInput(queryCustomerSchema, input);

  let customer: CustomerRecord | undefined;
  if (customerId) {
    customer = mockCustomers.find(
      (item) => item.customerId.toLowerCase() === customerId.toLowerCase(),
    );
  } else if (email) {
    customer = mockCustomers.find(
      (item) => item.email.toLowerCase() === email.toLowerCase(),
    );
  }

  if (!customer) {
    throw new ToolError(`客户不存在：${customerId ?? email}`, 'TOOL_NOT_FOUND');
  }

  return { ...customer };
}

export const queryCustomerTool: AgentTool = {
  name: 'queryCustomer',
  description:
    '按客户编号或邮箱查询客户档案，返回姓名、等级与所属区域。只读；customerId 与 email 必须且只能提供一个。',
  permission: 'read',
  run: queryCustomer,
};
