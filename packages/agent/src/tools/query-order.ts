/**
 * 文件作用：queryOrder —— 按订单号查询订单详情（Week 8 Day 2）。
 *
 * 只读工具：不修改任何数据，返回的是副本，调用方改返回值也不会污染模拟数据。
 */

import { ToolError } from '../errors';
import type { AgentTool } from '../types';
import type { OrderRecord } from './data';
import { mockOrders } from './data';
import { assertKnownFields, readObject, readString } from './input';

const PARAMETERS = [
  {
    name: 'orderId',
    type: 'string',
    required: true,
    description: '订单号，例如 A-1001',
  },
] as const;

export function queryOrder(input: unknown): OrderRecord {
  const params = readObject(input);
  assertKnownFields(params, ['orderId']);
  const orderId = readString(params, 'orderId');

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
  parameters: PARAMETERS,
  run: queryOrder,
};
