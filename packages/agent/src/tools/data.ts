/**
 * 文件作用：只读工具的模拟业务数据（Week 8 Day 2）。
 *
 * 用内存数据而不是真实数据库，是为了让 Day 3~Day 6 的注册表、审批、
 * 评测都有一份稳定、可复现的输入；接入真实订单服务时只替换本文件。
 */

export type OrderStatus = 'pending' | 'paid' | 'shipped' | 'completed' | 'cancelled';

export interface OrderItem {
  sku: string;
  name: string;
  quantity: number;
  unitPrice: number;
}

export interface OrderRecord {
  orderId: string;
  customerId: string;
  status: OrderStatus;
  /** 订单金额（元），含全部商品 */
  amount: number;
  currency: 'CNY';
  createdAt: string;
  items: OrderItem[];
}

export type CustomerTier = 'normal' | 'vip' | 'enterprise';

export interface CustomerRecord {
  customerId: string;
  name: string;
  email: string;
  tier: CustomerTier;
  region: string;
  createdAt: string;
}

export const mockOrders: readonly OrderRecord[] = [
  {
    orderId: 'A-1001',
    customerId: 'C-01',
    status: 'paid',
    amount: 1200,
    currency: 'CNY',
    createdAt: '2026-11-02T10:24:00+08:00',
    items: [
      { sku: 'SKU-001', name: '机械键盘', quantity: 1, unitPrice: 899 },
      { sku: 'SKU-014', name: '键帽套装', quantity: 1, unitPrice: 301 },
    ],
  },
  {
    orderId: 'A-1002',
    customerId: 'C-02',
    status: 'shipped',
    amount: 860.5,
    currency: 'CNY',
    createdAt: '2026-11-18T15:40:00+08:00',
    items: [{ sku: 'SKU-002', name: '无线鼠标', quantity: 1, unitPrice: 860.5 }],
  },
  {
    orderId: 'A-1003',
    customerId: 'C-01',
    status: 'cancelled',
    amount: 299,
    currency: 'CNY',
    createdAt: '2026-11-21T09:05:00+08:00',
    items: [{ sku: 'SKU-031', name: '显示器支架', quantity: 1, unitPrice: 299 }],
  },
  {
    orderId: 'A-1004',
    customerId: 'C-03',
    status: 'completed',
    amount: 15800,
    currency: 'CNY',
    createdAt: '2026-10-09T11:12:00+08:00',
    items: [{ sku: 'SKU-100', name: '27 英寸显示器', quantity: 10, unitPrice: 1580 }],
  },
  {
    orderId: 'A-1005',
    customerId: 'C-02',
    status: 'pending',
    amount: 450,
    currency: 'CNY',
    createdAt: '2026-12-01T20:30:00+08:00',
    items: [{ sku: 'SKU-042', name: '桌面音箱', quantity: 1, unitPrice: 450 }],
  },
];

export const mockCustomers: readonly CustomerRecord[] = [
  {
    customerId: 'C-01',
    name: '张伟',
    email: 'zhangwei@example.com',
    tier: 'vip',
    region: '华东',
    createdAt: '2025-04-18T09:00:00+08:00',
  },
  {
    customerId: 'C-02',
    name: '李娜',
    email: 'lina@example.com',
    tier: 'normal',
    region: '华南',
    createdAt: '2025-09-03T14:20:00+08:00',
  },
  {
    customerId: 'C-03',
    name: '上海某某科技有限公司',
    email: 'ops@acme-demo.example',
    tier: 'enterprise',
    region: '华东',
    createdAt: '2024-12-11T10:00:00+08:00',
  },
];
