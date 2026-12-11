/**
 * 文件作用：默认工具注册表（Week 8 Day 3 / Day 5）。
 *
 * - 默认只注册三个只读工具；
 * - includeWriteTools 为 true 时额外注册 refundOrder（写操作，执行前必须人工确认）。
 * 每个工具的 Zod Schema、描述与权限都来自各自的工具模块，避免两处维护。
 */

import { ToolRegistry } from '../tool-registry';
import type { ToolRegistryOptions } from '../tool-registry';
import { calculateMetric, calculateMetricSchema, calculateMetricTool } from './calculate-metric';
import { queryCustomer, queryCustomerSchema, queryCustomerTool } from './query-customer';
import { queryOrder, queryOrderSchema, queryOrderTool } from './query-order';
import { refundOrder, refundOrderSchema, refundOrderTool } from './refund-order';

export interface CreateToolRegistryOptions extends ToolRegistryOptions {
  /** 是否注册写工具 refundOrder，默认 false */
  includeWriteTools?: boolean;
}

export function createToolRegistry(options: CreateToolRegistryOptions = {}): ToolRegistry {
  const { includeWriteTools = false, ...registryOptions } = options;
  const registry = new ToolRegistry(registryOptions).registerAll([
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

  if (includeWriteTools) {
    registry.register({
      name: refundOrderTool.name,
      description: refundOrderTool.description,
      permission: refundOrderTool.permission,
      inputSchema: refundOrderSchema,
      run: refundOrder,
    });
  }

  return registry;
}
