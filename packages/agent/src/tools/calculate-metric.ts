/**
 * 文件作用：calculateMetric —— 只读指标计算（Week 8 Day 2）。
 *
 * 指标名必须命中白名单，不能把 SQL 或表达式交给模型；
 * 计算只发生在模拟数据上，因此结果是确定性的，方便 Day 6 做离线评测。
 */

import { ToolError } from '../errors';
import type { AgentTool } from '../types';
import type { OrderRecord } from './data';
import { mockCustomers, mockOrders } from './data';
import { assertKnownFields, readObject, readOptionalString, readString } from './input';

/** 视为「已支付」的订单状态：已付、已发货、已完成 */
const PAID_STATUSES: readonly OrderRecord['status'][] = ['paid', 'shipped', 'completed'];

export interface MetricResult {
  metric: string;
  label: string;
  value: number;
  unit: '元' | '笔';
  /** 参与计算的订单数，便于模型判断「0 元」是没数据还是真的为 0 */
  sampleSize: number;
  filters: { customerId: string | null };
}

interface MetricDefinition {
  label: string;
  unit: '元' | '笔';
  compute: (orders: readonly OrderRecord[]) => { value: number; sampleSize: number };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

const METRICS: Record<string, MetricDefinition> = {
  paid_amount: {
    label: '已支付订单金额合计',
    unit: '元',
    compute: (orders) => {
      const paid = orders.filter((order) => PAID_STATUSES.includes(order.status));
      return { value: round2(paid.reduce((sum, order) => sum + order.amount, 0)), sampleSize: paid.length };
    },
  },
  order_count: {
    label: '订单总数（含全部状态）',
    unit: '笔',
    compute: (orders) => ({ value: orders.length, sampleSize: orders.length }),
  },
  average_order_amount: {
    label: '已支付订单平均金额',
    unit: '元',
    compute: (orders) => {
      const paid = orders.filter((order) => PAID_STATUSES.includes(order.status));
      const total = paid.reduce((sum, order) => sum + order.amount, 0);
      return {
        value: paid.length === 0 ? 0 : round2(total / paid.length),
        sampleSize: paid.length,
      };
    },
  },
};

const METRIC_NAMES = Object.keys(METRICS);

const PARAMETERS = [
  {
    name: 'metric',
    type: 'string',
    required: true,
    description: `指标名，可选：${METRIC_NAMES.join(' / ')}`,
  },
  {
    name: 'customerId',
    type: 'string',
    required: false,
    description: '按客户编号过滤，例如 C-01；不传则统计全部订单',
  },
] as const;

export function calculateMetric(input: unknown): MetricResult {
  const params = readObject(input);
  assertKnownFields(params, ['metric', 'customerId']);

  const metricName = readString(params, 'metric');
  const customerId = readOptionalString(params, 'customerId');

  const definition = METRICS[metricName];
  if (!definition) {
    throw new ToolError(
      `不支持的指标：${metricName}，可选值：${METRIC_NAMES.join(' / ')}`,
      'TOOL_INVALID_INPUT',
    );
  }

  if (customerId) {
    const exists = mockCustomers.some(
      (customer) => customer.customerId.toLowerCase() === customerId.toLowerCase(),
    );
    if (!exists) {
      throw new ToolError(`客户不存在：${customerId}`, 'TOOL_NOT_FOUND');
    }
  }

  const scopedOrders = customerId
    ? mockOrders.filter((order) => order.customerId.toLowerCase() === customerId.toLowerCase())
    : mockOrders;

  const { value, sampleSize } = definition.compute(scopedOrders);

  return {
    metric: metricName,
    label: definition.label,
    value,
    unit: definition.unit,
    sampleSize,
    filters: { customerId: customerId ?? null },
  };
}

export const calculateMetricTool: AgentTool = {
  name: 'calculateMetric',
  description:
    '计算业务指标，支持按客户过滤：paid_amount（已支付金额合计）、order_count（订单总数）、average_order_amount（已支付订单平均金额）。只读。',
  permission: 'read',
  parameters: PARAMETERS,
  run: calculateMetric,
};
