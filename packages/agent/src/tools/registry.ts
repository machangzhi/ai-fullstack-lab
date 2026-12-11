/**
 * 文件作用：默认工具注册表（Week 8 Day 3）。
 *
 * 把三个只读工具接到 ToolRegistry 上：Zod Schema 来自各自的工具模块，
 * 描述与权限取自 AgentTool，避免同一份信息写两遍。
 */

import { ToolRegistry } from '../tool-registry';
import type { ToolRegistryOptions } from '../tool-registry';
import { calculateMetric, calculateMetricSchema, calculateMetricTool } from './calculate-metric';
import { queryCustomer, queryCustomerSchema, queryCustomerTool } from './query-customer';
import { queryOrder, queryOrderSchema, queryOrderTool } from './query-order';

export function createToolRegistry(options: ToolRegistryOptions = {}): ToolRegistry {
  return new ToolRegistry(options).registerAll([
    {
      name: queryOrderTool.name,
      description: queryOrderTool.description,
      permission: queryOrderTool.permission,
      inputSchema: queryOrderSchema,
      run: queryOrder,
    },
    {
      name: queryCustomerTool.name,
      description: queryCustomerTool.description,
      permission: queryCustomerTool.permission,
      inputSchema: queryCustomerSchema,
      run: queryCustomer,
    },
    {
      name: calculateMetricTool.name,
      description: calculateMetricTool.description,
      permission: calculateMetricTool.permission,
      inputSchema: calculateMetricSchema,
      run: calculateMetric,
    },
  ]);
}
