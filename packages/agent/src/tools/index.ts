/**
 * 文件作用：只读工具集合的出口（Week 8 Day 2）。
 *
 * `readOnlyTools` 是交给 Agent 的默认工具集：
 * 三个工具都标记 permission: 'read'，Day 5 的审批流据此放行只读、拦截写操作。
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

export { calculateMetric, calculateMetricTool } from './calculate-metric';
export type { MetricResult } from './calculate-metric';
export { queryCustomer, queryCustomerTool } from './query-customer';
export { queryOrder, queryOrderTool } from './query-order';
export { mockCustomers, mockOrders } from './data';
export type {
  CustomerRecord,
  CustomerTier,
  OrderItem,
  OrderRecord,
  OrderStatus,
} from './data';
export type { ToolInput } from './input';
