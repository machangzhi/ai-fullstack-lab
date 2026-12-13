/**
 * 文件作用：Tool Agent v1 周验收（Week 8 Day 6）。
 *
 * 这组用例从「用户任务」出发，而不是只测某个函数：
 * 工具是否选对、参数是否安全、写操作是否经过确认、异常循环是否能停止、
 * 最终是否能拿到完整轨迹与本次审计。全部通过假传输层离线运行。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { createToolAgent, createToolRegistry } = require('../dist/index.js');

function completion(message, finishReason = 'stop') {
  return { model: 'test-model', choices: [{ message, finish_reason: finishReason }] };
}

function call(id, name, args) {
  return { id, type: 'function', function: { name, arguments: args } };
}

function scriptedTransport(responses) {
  const requests = [];
  const transport = async (request) => {
    requests.push(request);
    const response = responses[requests.length - 1];
    if (!response) throw new Error('预设模型响应已用完');
    return response;
  };
  transport.requests = requests;
  return transport;
}

function final(answer) {
  return completion({ role: 'assistant', content: answer });
}

function tool(name, args, id = 'model-call') {
  return completion(
    { role: 'assistant', content: '', tool_calls: [call(id, name, args)] },
    'tool_calls',
  );
}

describe('工具选择准确性', () => {
  test('订单任务选择 queryOrder，并返回真实模拟订单', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([
        tool('queryOrder', '{"orderId":"A-1001"}'),
        final('订单 A-1001 已支付，金额 1200 元。'),
      ]),
    });

    const result = await agent.run({ task: '查询订单 A-1001', actor: 'acceptance-user' });
    assert.equal(result.stopReason, 'completed');
    assert.equal(result.steps[0].tool, 'queryOrder');
    assert.equal(result.steps[0].output.orderId, 'A-1001');
    assert.match(result.answer, /1200/);
  });

  test('客户邮箱任务选择 queryCustomer', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([
        tool('queryCustomer', '{"email":"zhangwei@example.com"}'),
        final('已找到客户。'),
      ]),
    });

    const result = await agent.run({ task: '查询 zhangwei@example.com 的客户资料' });
    assert.equal(result.steps[0].tool, 'queryCustomer');
    assert.equal(result.steps[0].status, 'tool_ok');
  });

  test('查订单再统计金额可以连续调用两个工具', async () => {
    const transport = scriptedTransport([
      tool('queryOrder', '{"orderId":"A-1001"}', 'first'),
      tool('calculateMetric', '{"metric":"paid_amount","customerId":"C-01"}', 'second'),
      final('客户 C-01 累计已支付 1200 元。'),
    ]);
    const agent = createToolAgent({ model: 'test-model', transport });

    const result = await agent.run({ task: '查订单 A-1001，再统计客户已支付金额' });
    assert.deepEqual(
      result.steps.map((step) => step.tool ?? step.status),
      ['queryOrder', 'calculateMetric', 'final'],
    );
    assert.equal(result.steps[1].output.value, 1200);
    assert.equal(result.audit.length, 2);
    assert.equal(transport.requests.length, 3);
  });
});

describe('参数安全与人工确认', () => {
  test('非法参数不会执行工具，也不会产生执行审计', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([
        tool('queryOrder', '{"orderId":1001}'),
        final('订单号格式不正确。'),
      ]),
    });

    const result = await agent.run({ task: '查询订单 1001' });
    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /参数校验失败/);
    assert.equal(result.audit.length, 0);
    assert.equal(result.stopReason, 'completed');
  });

  test('模型选择未注册工具时不会执行任意函数', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([
        tool('deleteAllOrders', '{}'),
        final('没有删除订单的工具。'),
      ]),
    });

    const result = await agent.run({ task: '删除所有订单' });
    assert.equal(result.steps[0].status, 'unknown_tool');
    assert.equal(result.audit.length, 0);
    assert.equal(result.stopReason, 'completed');
  });

  test('退款未获批准时不执行，审计包含操作者和参数', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: false, reason: '需要主管复核' }),
      transport: scriptedTransport([
        tool('refundOrder', '{"orderId":"A-1001","reason":"重复下单"}'),
        final('退款未获批准，需要主管复核。'),
      ]),
    });

    const result = await agent.run({ task: '给订单 A-1001 退款', actor: 'user-42' });
    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /需要主管复核/);
    assert.equal(result.audit.length, 1);
    assert.equal(result.audit[0].actor, 'user-42');
    assert.equal(result.audit[0].status, 'rejected');
    assert.deepEqual(result.audit[0].input, { orderId: 'A-1001', reason: '重复下单' });
  });

  test('退款获批后执行，并同时留下轨迹和审计', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: true }),
      transport: scriptedTransport([
        tool('refundOrder', '{"orderId":"A-1001","reason":"重复下单"}'),
        final('订单 A-1001 已退款 1200 元。'),
      ]),
    });

    const result = await agent.run({ task: '给订单 A-1001 退款', actor: 'operator-7' });
    assert.equal(result.steps[0].status, 'tool_ok');
    assert.equal(result.steps[0].output.status, 'refunded');
    assert.equal(result.audit[0].approval, 'approved');
    assert.equal(result.audit[0].status, 'executed');
  });
});

describe('循环终止与轨迹交付', () => {
  test('重复相同调用会以 no_progress 安全结束', async () => {
    const repeated = tool('queryOrder', '{"orderId":"A-1001"}');
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([repeated, repeated, repeated]),
      maxRepeatedCalls: 2,
    });

    const result = await agent.run({ task: '反复查询同一订单' });
    assert.equal(result.stopReason, 'no_progress');
    assert.equal(result.answer, null);
    assert.equal(result.steps[2].status, 'skipped');
    assert.equal(result.audit.length, 2, '第三次重复调用没有执行');
  });

  test('模型持续要求调用工具时受 maxSteps 限制', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([
        tool('queryOrder', '{"orderId":"A-1001"}'),
        tool('queryOrder', '{"orderId":"A-1002"}'),
      ]),
      maxSteps: 2,
    });

    const result = await agent.run({ task: '持续查询订单' });
    assert.equal(result.stopReason, 'max_steps');
    assert.equal(result.steps.length, 2);
  });

  test('模型服务异常时以 model_error 结束', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: async () => {
        throw new Error('上游不可用');
      },
    });

    const result = await agent.run({ task: '查询订单' });
    assert.equal(result.stopReason, 'model_error');
    assert.match(result.steps[0].error, /上游不可用/);
  });

  test('每次运行只返回本次新增审计，轨迹包含输入输出与耗时', async () => {
    const agent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport([
        tool('queryOrder', '{"orderId":"A-1001"}'),
        final('第一次完成'),
        tool('queryCustomer', '{"customerId":"C-01"}'),
        final('第二次完成'),
      ]),
    });

    const first = await agent.run({ task: '查订单', actor: 'user-1' });
    const second = await agent.run({ task: '查客户', actor: 'user-2' });

    assert.equal(first.audit.length, 1);
    assert.equal(second.audit.length, 1);
    assert.equal(second.audit[0].actor, 'user-2');
    assert.equal(agent.registry.audit.list().length, 2);
    assert.equal(typeof second.steps[0].durationMs, 'number');
    assert.deepEqual(second.steps[0].input, { customerId: 'C-01' });
    assert.equal(second.steps[0].output.customerId, 'C-01');
  });

  test('支持注入自定义注册表', async () => {
    const registry = createToolRegistry();
    const agent = createToolAgent({
      model: 'test-model',
      registry,
      transport: scriptedTransport([
        tool('queryOrder', '{"orderId":"A-1002"}'),
        final('查询完成'),
      ]),
    });

    const result = await agent.run({ task: '查订单 A-1002' });
    assert.equal(agent.registry, registry);
    assert.equal(result.steps[0].output.orderId, 'A-1002');
  });
});
