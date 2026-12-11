/**
 * 文件作用：只读工具集合的出口（Week 8 Day 2 / Day 3）。
 *
 * - `readOnlyTools`：不带 Schema 的轻量工具集，可直接挂进 Agent Loop；
 * - `createToolRegistry()`：带 Zod 校验、超时、调用上限的注册表（推荐）。
 */

import type { AgentTool } from '../types';
import { calculateMetricTool } from './calculate-metric';
import { queryCustomerTool } from './query-customer';
import { queryOrderTool } from './query-order';

export const readOnlyTools: readonly AgentTool[] = [
  queryOrderTool,
  queryCustomerTool,
  calculateMetricTool,
];

export { calculateMetric, calculateMetricSchema, calculateMetricTool } from './calculate-metric';
export type { MetricResult } from './calculate-metric';
export { queryCustomer, queryCustomerSchema, queryCustomerTool } from './query-customer';
export { queryOrder, queryOrderSchema, queryOrderTool } from './query-order';
export { refundOrder, refundOrderSchema, refundOrderTool } from './refund-order';
export type { RefundResult } from './refund-order';
export { createToolRegistry } from './registry';
export type { CreateToolRegistryOptions } from './registry';
export { mockCustomers, mockOrders } from './data';
export type {
  CustomerRecord,
  CustomerTier,
  OrderItem,
  OrderRecord,
  OrderStatus,
} from './data';
