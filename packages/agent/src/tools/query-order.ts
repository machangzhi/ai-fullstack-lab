/**
 * 文件作用：queryOrder —— 按订单号查询订单详情（Week 8 Day 2 / Day 3）。
 *
 * 入参 Schema 是唯一事实来源：直接调用时用于校验，注册表执行时用于校验，
 * Day 4 还会被转成 JSON Schema 交给模型。只读工具，返回副本。
 */

import { z } from 'zod';
import { ToolError } from '../errors';
import type { AgentTool } from '../types';
import type { OrderRecord } from './data';
import { mockOrders } from './data';
import { parseToolInput } from './input';

/** strictObject：未声明的字段直接拒绝，不静默忽略 */
export const queryOrderSchema = z.strictObject({
  orderId: z.string().trim().min(1, '不能为空').describe('订单号，例如 A-1001'),
});

export function queryOrder(input: unknown): OrderRecord {
  const { orderId } = parseToolInput(queryOrderSchema, input);

  const order = mockOrders.find(
    (item) => item.orderId.toLowerCase() === orderId.toLowerCase(),
  );
  if (!order) {
    throw new ToolError(`订单不存在：${orderId}`, 'TOOL_NOT_FOUND');
  }

  return { ...order, items: order.items.map((item) => ({ ...item })) };
}

export const queryOrderTool: AgentTool = {
  name: 'queryOrder',
  description:
    '按订单号查询订单详情，返回状态、金额与商品明细。只读，不会修改订单；订单不存在时返回错误。',
  permission: 'read',
  run: queryOrder,
};
