/**
 * 文件作用：验证三个只读模拟工具（Week 8 Day 2）。
 *
 * 重点覆盖「工具作为模型的可信边界」：
 * 参数校验先于业务逻辑、错误码可区分、返回值不暴露内部数据、工具只读。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  ToolError,
  calculateMetric,
  calculateMetricTool,
  createToolRegistry,
  mockCustomers,
  mockOrders,
  queryCustomer,
  queryCustomerTool,
  queryOrder,
  queryOrderTool,
  readOnlyTools,
  runAgentLoop,
} = require('../dist/index.js');

/** 断言抛出的是指定错误码的 ToolError，并返回错误对象。 */
function expectToolError(fn, code) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof ToolError, `期望 ToolError，实际是 ${error}`);
    assert.equal(error.code, code);
    return error;
  }
  throw new Error('期望抛出 ToolError，但函数正常返回');
}

describe('工具元数据', () => {
  test('三个工具都标记为只读，并声明了参数', () => {
    assert.deepEqual(
      readOnlyTools.map((tool) => tool.name),
      ['queryOrder', 'queryCustomer', 'calculateMetric'],
    );

    for (const tool of readOnlyTools) {
      assert.equal(tool.permission, 'read', `${tool.name} 必须是只读工具`);
      assert.ok(tool.description.length > 10, `${tool.name} 的描述要能让模型判断何时使用`);
      assert.equal(typeof tool.run, 'function');
    }
  });

  test('Zod Schema 推导出的必填字段与实现一致', () => {
    const descriptors = createToolRegistry().descriptors();
    const byName = Object.fromEntries(descriptors.map((descriptor) => [descriptor.name, descriptor]));

    for (const descriptor of descriptors) {
      assert.equal(descriptor.permission, 'read');
      assert.equal(descriptor.inputSchema.type, 'object');
      assert.equal(descriptor.inputSchema.additionalProperties, false, 'strictObject 应拒绝多余字段');
    }

    assert.deepEqual(byName.queryOrder.inputSchema.required, ['orderId']);
    assert.equal(byName.queryOrder.inputSchema.properties.orderId.type, 'string');
    assert.equal(byName.queryCustomer.inputSchema.required, undefined);
    assert.deepEqual(
      Object.keys(byName.queryCustomer.inputSchema.properties).sort(),
      ['customerId', 'email'],
    );
    assert.deepEqual(byName.calculateMetric.inputSchema.required, ['metric']);
  });
});

describe('queryOrder', () => {
  test('返回订单详情', () => {
    const order = queryOrder({ orderId: 'A-1001' });
    assert.equal(order.orderId, 'A-1001');
    assert.equal(order.customerId, 'C-01');
    assert.equal(order.status, 'paid');
    assert.equal(order.amount, 1200);
    assert.equal(order.currency, 'CNY');
    assert.equal(order.items.length, 2);
    assert.deepEqual(order.items[0], { sku: 'SKU-001', name: '机械键盘', quantity: 1, unitPrice: 899 });
  });

  test('订单号大小写不敏感，首尾空格会被裁掉', () => {
    assert.equal(queryOrder({ orderId: '  a-1002 ' }).orderId, 'A-1002');
  });

  test('缺少 orderId 时拒绝执行', () => {
    const error = expectToolError(() => queryOrder({}), 'TOOL_INVALID_INPUT');
    assert.match(error.message, /orderId/);
  });

  test('orderId 类型错误时拒绝执行', () => {
    expectToolError(() => queryOrder({ orderId: 1001 }), 'TOOL_INVALID_INPUT');
    expectToolError(() => queryOrder({ orderId: null }), 'TOOL_INVALID_INPUT');
    expectToolError(() => queryOrder({ orderId: '   ' }), 'TOOL_INVALID_INPUT');
  });

  test('入参不是对象时拒绝执行', () => {
    expectToolError(() => queryOrder('A-1001'), 'TOOL_INVALID_INPUT');
    expectToolError(() => queryOrder(null), 'TOOL_INVALID_INPUT');
    expectToolError(() => queryOrder(['A-1001']), 'TOOL_INVALID_INPUT');
  });

  test('未声明的参数直接报错，不静默忽略', () => {
    const error = expectToolError(
      () => queryOrder({ orderId: 'A-1001', includeAddress: true }),
      'TOOL_INVALID_INPUT',
    );
    assert.match(error.message, /includeAddress/);
  });

  test('订单不存在时返回 TOOL_NOT_FOUND', () => {
    const error = expectToolError(() => queryOrder({ orderId: 'A-9999' }), 'TOOL_NOT_FOUND');
    assert.match(error.message, /A-9999/);
  });

  test('返回的是副本，调用方修改不会污染模拟数据', () => {
    const first = queryOrder({ orderId: 'A-1001' });
    first.amount = 1;
    first.items.push({ sku: 'HACK', name: '注入商品', quantity: 1, unitPrice: 0 });

    const second = queryOrder({ orderId: 'A-1001' });
    assert.equal(second.amount, 1200);
    assert.equal(second.items.length, 2);
  });
});

describe('queryCustomer', () => {
  test('按客户编号查询', () => {
    const customer = queryCustomer({ customerId: 'c-01' });
    assert.equal(customer.customerId, 'C-01');
    assert.equal(customer.name, '张伟');
    assert.equal(customer.tier, 'vip');
  });

  test('按邮箱查询，且大小写不敏感', () => {
    const customer = queryCustomer({ email: 'LiNa@Example.com' });
    assert.equal(customer.customerId, 'C-02');
    assert.equal(customer.region, '华南');
  });

  test('同时提供两个参数或都不提供都算参数错误', () => {
    expectToolError(
      () => queryCustomer({ customerId: 'C-01', email: 'zhangwei@example.com' }),
      'TOOL_INVALID_INPUT',
    );
    const error = expectToolError(() => queryCustomer({}), 'TOOL_INVALID_INPUT');
    assert.match(error.message, /只能提供一个/);
  });

  test('客户不存在时返回 TOOL_NOT_FOUND', () => {
    expectToolError(() => queryCustomer({ customerId: 'C-99' }), 'TOOL_NOT_FOUND');
    expectToolError(() => queryCustomer({ email: 'nobody@example.com' }), 'TOOL_NOT_FOUND');
  });

  test('邮箱格式不做猜测校验，查不到就是 NOT_FOUND', () => {
    expectToolError(() => queryCustomer({ email: 'not-an-email' }), 'TOOL_NOT_FOUND');
  });
});

describe('calculateMetric', () => {
  test('全量已支付金额合计（排除已取消与待支付）', () => {
    const result = calculateMetric({ metric: 'paid_amount' });
    assert.equal(result.metric, 'paid_amount');
    assert.equal(result.value, 17860.5);
    assert.equal(result.unit, '元');
    assert.equal(result.sampleSize, 3);
    assert.deepEqual(result.filters, { customerId: null });
  });

  test('按客户过滤后只统计该客户的已支付订单', () => {
    const result = calculateMetric({ metric: 'paid_amount', customerId: 'C-01' });
    assert.equal(result.value, 1200, 'A-1003 已取消，不应计入');
    assert.equal(result.sampleSize, 1);
    assert.deepEqual(result.filters, { customerId: 'C-01' });
  });

  test('订单总数包含全部状态', () => {
    assert.equal(calculateMetric({ metric: 'order_count' }).value, 5);
    assert.equal(calculateMetric({ metric: 'order_count', customerId: 'C-02' }).value, 2);
  });

  test('平均金额保留两位小数', () => {
    const result = calculateMetric({ metric: 'average_order_amount', customerId: 'C-01' });
    assert.equal(result.value, 1200);
    assert.equal(result.sampleSize, 1);
  });

  test('未知指标返回 TOOL_INVALID_INPUT 并列出可选值', () => {
    const error = expectToolError(
      () => calculateMetric({ metric: 'gross_margin' }),
      'TOOL_INVALID_INPUT',
    );
    assert.match(error.message, /paid_amount/);
    assert.match(error.message, /order_count/);
  });

  test('metric 缺失或类型错误时拒绝执行', () => {
    expectToolError(() => calculateMetric({ customerId: 'C-01' }), 'TOOL_INVALID_INPUT');
    expectToolError(() => calculateMetric({ metric: 42 }), 'TOOL_INVALID_INPUT');
  });

  test('过滤不存在的客户返回 TOOL_NOT_FOUND，而不是静默返回 0', () => {
    expectToolError(
      () => calculateMetric({ metric: 'paid_amount', customerId: 'C-99' }),
      'TOOL_NOT_FOUND',
    );
  });
});

describe('工具与 Agent Loop 集成', () => {
  test('多步任务：查订单 → 算指标 → 回答', async () => {
    const decide = async (context) => {
      const toolMessages = context.messages.filter((message) => message.role === 'tool');
      if (context.step === 1) {
        assert.equal(context.tools.length, 3);
        assert.ok(context.tools.every((tool) => tool.permission === 'read'));
        return { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1001' }, reasoning: '先查订单' };
      }
      if (context.step === 2) {
        assert.match(toolMessages[0].content, /"A-1001"/);
        return {
          type: 'tool',
          tool: 'calculateMetric',
          input: { metric: 'paid_amount', customerId: 'C-01' },
          reasoning: '统计该客户已支付金额',
        };
      }
      assert.match(toolMessages[1].content, /"value":1200/);
      return { type: 'final', answer: '客户 C-01 的订单 A-1001 已支付，累计已支付 1200 元' };
    };

    const result = await runAgentLoop({
      task: '查一下张伟的订单 A-1001，并统计他的已支付金额',
      tools: [...readOnlyTools],
      decide,
    });

    assert.equal(result.stopReason, 'completed');
    assert.equal(result.steps.length, 3);
    assert.deepEqual(
      result.steps.map((step) => step.tool ?? step.status),
      ['queryOrder', 'calculateMetric', 'final'],
    );
    assert.equal(result.steps[1].output.value, 1200);
  });

  test('参数错误以 tool_error 回填，模型可自行纠正', async () => {
    const decide = async (context) => {
      if (context.step === 1) {
        return { type: 'tool', tool: 'queryOrder', input: { orderId: 1001 } };
      }
      const last = context.messages[context.messages.length - 1];
      assert.match(last.content, /TOOL_INVALID_INPUT|orderId/);
      return { type: 'final', answer: '订单号需要是字符串，请重新提供' };
    };

    const result = await runAgentLoop({ task: '查订单 1001', tools: [...readOnlyTools], decide });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /orderId/);
    assert.equal(result.stopReason, 'completed');
  });

  test('执行完工具后模拟数据保持不变', async () => {
    const before = JSON.stringify({ orders: mockOrders, customers: mockCustomers });

    queryOrder({ orderId: 'A-1004' });
    queryCustomer({ email: 'ops@acme-demo.example' });
    calculateMetric({ metric: 'average_order_amount' });

    const after = JSON.stringify({ orders: mockOrders, customers: mockCustomers });
    assert.equal(after, before);
  });
});
