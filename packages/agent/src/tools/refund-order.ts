/**
 * 文件作用：refundOrder —— 模拟退款工具（Week 8 Day 5）。
 *
 * 这是本周唯一的写工具：
 * - permission: 'write'，注册表会在执行前要求人工确认；
 * - 只对已支付/已发货/已完成的订单退款，已取消或待支付直接拒绝；
 * - 不修改模拟数据（退款结果由调用方落库），保证测试可重复。
 */

import { z } from 'zod';
import { ToolError } from '../errors';
import type { AgentTool } from '../types';
import type { OrderRecord } from './data';
import { mockOrders } from './data';
import { parseToolInput } from './input';

const REFUNDABLE_STATUSES: readonly OrderRecord['status'][] = ['paid', 'shipped', 'completed'];

export const refundOrderSchema = z.strictObject({
  orderId: z.string().trim().min(1, '不能为空').describe('要退款的订单号，例如 A-1001'),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(200, '最多 200 字')
    .optional()
    .describe('退款原因，会写入审计'),
});

export interface RefundResult {
  orderId: string;
  amount: number;
  currency: 'CNY';
  status: 'refunded';
  reason: string | null;
  refundedAt: string;
}

export function refundOrder(input: unknown): RefundResult {
  const { orderId, reason } = parseToolInput(refundOrderSchema, input);

  const order = mockOrders.find((item) => item.orderId.toLowerCase() === orderId.toLowerCase());
  if (!order) {
    throw new ToolError(`订单不存在：${orderId}`, 'TOOL_NOT_FOUND');
  }
  if (!REFUNDABLE_STATUSES.includes(order.status)) {
    throw new ToolError(`订单当前状态不可退款：${order.status}`, 'TOOL_INVALID_INPUT');
  }

  return {
    orderId: order.orderId,
    amount: order.amount,
    currency: order.currency,
    status: 'refunded',
    reason: reason ?? null,
    refundedAt: new Date().toISOString(),
  };
}

export const refundOrderTool: AgentTool = {
  name: 'refundOrder',
  description:
    '对已支付订单发起退款。写操作，会产生资金变动，执行前必须经过人工确认；仅支持已支付、已发货、已完成的订单。',
  permission: 'write',
  run: refundOrder,
};
