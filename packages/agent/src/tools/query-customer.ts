/**
 * 文件作用：queryCustomer —— 按客户编号或邮箱查询客户（Week 8 Day 2）。
 *
 * 两个参数二选一：同时传或都不传都视为参数错误，
 * 避免模型给出「看起来查到了，其实查的是另一个维度」的模糊结果。
 */

import { ToolError } from '../errors';
import type { AgentTool } from '../types';
import type { CustomerRecord } from './data';
import { mockCustomers } from './data';
import { assertKnownFields, readObject, readOptionalString } from './input';

const PARAMETERS = [
  {
    name: 'customerId',
    type: 'string',
    required: false,
    description: '客户编号，例如 C-01；与 email 二选一',
  },
  {
    name: 'email',
    type: 'string',
    required: false,
    description: '客户邮箱，例如 zhangwei@example.com；与 customerId 二选一',
  },
] as const;

export function queryCustomer(input: unknown): CustomerRecord {
  const params = readObject(input);
  assertKnownFields(params, ['customerId', 'email']);

  const customerId = readOptionalString(params, 'customerId');
  const email = readOptionalString(params, 'email');

  if (!customerId && !email) {
    throw new ToolError('参数 customerId 与 email 至少提供一个', 'TOOL_INVALID_INPUT');
  }
  if (customerId && email) {
    throw new ToolError('参数 customerId 与 email 只能提供一个', 'TOOL_INVALID_INPUT');
  }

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
  parameters: PARAMETERS,
  run: queryCustomer,
};
