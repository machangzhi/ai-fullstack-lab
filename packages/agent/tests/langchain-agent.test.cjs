/**
 * 文件作用：验证 LangChain.js 版 Tool Agent 与手写实现的对照（Week 9 Day 1）。
 *
 * 所有模型响应均由假传输层提供，不访问网络。
 * 重点不是测试 LangChain 自身，而是验证我们的协议适配、安全边界和轨迹没有回归。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { HumanMessage } = require('@langchain/core/messages');
const {
  TransportChatModel,
  createLangChainToolAgent,
  createLangChainToolSet,
  createToolAgent,
  createToolRegistry,
} = require('../dist/index.js');

function completion(message, finishReason = 'stop') {
  return { model: 'test-model', choices: [{ message, finish_reason: finishReason }] };
}

function call(id, name, args) {
  return completion(
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id, type: 'function', function: { name, arguments: args } }],
    },
    'tool_calls',
  );
}

function answer(content) {
  return completion({ role: 'assistant', content });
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

describe('TransportChatModel 协议适配', () => {
  test('普通文本生成走 BaseChatModel.invoke', async () => {
    const transport = scriptedTransport([answer('你好')]);
    const model = new TransportChatModel({ model: 'test-model', transport, temperature: 0.2 });

    const output = await model.invoke([new HumanMessage('打招呼')]);
    assert.equal(output.content, '你好');
    assert.equal(transport.requests[0].model, 'test-model');
    assert.equal(transport.requests[0].temperature, 0.2);
    assert.deepEqual(transport.requests[0].messages, [{ role: 'user', content: '打招呼' }]);
  });

  test('bindTools 把 LangChain StructuredTool 转成 function tools', async () => {
    const transport = scriptedTransport([call('c1', 'queryOrder', '{"orderId":"A-1001"}')]);
    const model = new TransportChatModel({ model: 'test-model', transport });
    const toolSet = createLangChainToolSet(createToolRegistry());

    const output = await model.bindTools(toolSet.tools).invoke([new HumanMessage('查订单')]);

    assert.equal(output.tool_calls[0].name, 'queryOrder');
    assert.deepEqual(output.tool_calls[0].args, { orderId: 'A-1001' });
    assert.equal(transport.requests[0].tools.length, 3);
    const schema = transport.requests[0].tools[0].function.parameters;
    assert.equal(schema.type, 'object');
    assert.deepEqual(schema.required, ['orderId']);
  });

  test('非法 JSON arguments 原样保留在 tool_call_chunks', async () => {
    const model = new TransportChatModel({
      model: 'test-model',
      transport: scriptedTransport([call('c1', 'queryOrder', '{"orderId":')]),
    });

    const output = await model.invoke([new HumanMessage('查订单')]);
    assert.equal(output.tool_call_chunks[0].name, 'queryOrder');
    assert.equal(output.tool_call_chunks[0].args, '{"orderId":');
  });
});

describe('LangChain StructuredTool 安全边界', () => {
  test('工具输出经 JsonOutputParser 还原，审计保留 actor', async () => {
    const registry = createToolRegistry();
    const toolSet = createLangChainToolSet(registry, { actor: 'user-9' });

    const output = await toolSet.agentTools[0].run({ orderId: 'A-1001' });
    assert.equal(output.orderId, 'A-1001');
    assert.equal(registry.audit.list()[0].actor, 'user-9');
    assert.equal(registry.audit.list()[0].status, 'executed');
  });

  test('参数错误仍由 ToolRegistry 拒绝，不会执行', async () => {
    const registry = createToolRegistry();
    const toolSet = createLangChainToolSet(registry);

    await assert.rejects(
      () => toolSet.agentTools[0].run({ orderId: 1001 }),
      (error) => error.code === 'TOOL_INVALID_INPUT',
    );
    assert.equal(registry.audit.list().length, 0);
  });

  test('写工具未批准时仍不执行', async () => {
    const registry = createToolRegistry({
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: false, reason: '测试拒绝' }),
    });
    const toolSet = createLangChainToolSet(registry, { actor: 'user-10' });
    const refund = toolSet.agentTools.find((item) => item.name === 'refundOrder');

    await assert.rejects(
      () => refund.run({ orderId: 'A-1001' }),
      (error) => error.code === 'TOOL_NOT_APPROVED',
    );
    assert.equal(registry.audit.list()[0].status, 'rejected');
  });
});

describe('LangChain Tool Agent 多步执行', () => {
  test('完成查订单再统计金额，并返回轨迹与审计', async () => {
    const transport = scriptedTransport([
      call('c1', 'queryOrder', '{"orderId":"A-1001"}'),
      call('c2', 'calculateMetric', '{"metric":"paid_amount","customerId":"C-01"}'),
      answer('客户 C-01 累计已支付 1200 元。'),
    ]);
    const agent = createLangChainToolAgent({
      model: new TransportChatModel({ model: 'test-model', transport }),
    });

    const result = await agent.run({ task: '查订单再统计金额', actor: 'lc-user' });
    assert.equal(result.stopReason, 'completed');
    assert.deepEqual(
      result.steps.map((step) => step.tool ?? step.status),
      ['queryOrder', 'calculateMetric', 'final'],
    );
    assert.equal(result.steps[1].output.value, 1200);
    assert.equal(result.audit.length, 2);
    assert.ok(result.audit.every((entry) => entry.actor === 'lc-user'));
    assert.equal(transport.requests.length, 3);
  });

  test('模型返回非法 JSON 时不会被静默改成空对象执行', async () => {
    const agent = createLangChainToolAgent({
      model: new TransportChatModel({
        model: 'test-model',
        transport: scriptedTransport([
          call('c1', 'queryOrder', '{"orderId":'),
          answer('参数格式不正确，请重新提供订单号。'),
        ]),
      }),
    });

    const result = await agent.run({ task: '查订单' });
    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /参数校验失败/);
    assert.equal(result.audit.length, 0);
    assert.equal(result.stopReason, 'completed');
  });

  test('写工具获批后执行，审计和原生实现一致', async () => {
    const agent = createLangChainToolAgent({
      model: new TransportChatModel({
        model: 'test-model',
        transport: scriptedTransport([
          call('c1', 'refundOrder', '{"orderId":"A-1001","reason":"重复下单"}'),
          answer('退款完成'),
        ]),
      }),
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: true }),
    });

    const result = await agent.run({ task: '退款', actor: 'operator-1' });
    assert.equal(result.steps[0].output.status, 'refunded');
    assert.equal(result.audit[0].approval, 'approved');
    assert.equal(result.audit[0].actor, 'operator-1');
  });

  test('重复调用仍由原循环以 no_progress 终止', async () => {
    const repeated = call('c1', 'queryOrder', '{"orderId":"A-1001"}');
    const agent = createLangChainToolAgent({
      model: new TransportChatModel({
        model: 'test-model',
        transport: scriptedTransport([repeated, repeated, repeated]),
      }),
      maxRepeatedCalls: 2,
    });

    const result = await agent.run({ task: '重复查询' });
    assert.equal(result.stopReason, 'no_progress');
    assert.equal(result.steps[2].status, 'skipped');
    assert.equal(result.audit.length, 2);
  });
});

describe('原生实现与 LangChain 实现对照', () => {
  test('相同模型响应产生相同工具轨迹、输出和回答', async () => {
    const responses = [
      call('c1', 'queryOrder', '{"orderId":"A-1002"}'),
      call('c2', 'calculateMetric', '{"metric":"paid_amount","customerId":"C-02"}'),
      answer('客户 C-02 累计已支付 860.5 元。'),
    ];
    const nativeAgent = createToolAgent({
      model: 'test-model',
      transport: scriptedTransport(responses),
    });
    const langChainAgent = createLangChainToolAgent({
      model: new TransportChatModel({
        model: 'test-model',
        transport: scriptedTransport(responses),
      }),
    });

    const nativeResult = await nativeAgent.run({ task: '查订单再统计', actor: 'compare' });
    const langChainResult = await langChainAgent.run({ task: '查订单再统计', actor: 'compare' });

    const simplify = (result) => ({
      stopReason: result.stopReason,
      answer: result.answer,
      steps: result.steps.map((step) => ({
        status: step.status,
        tool: step.tool,
        input: step.input,
        output: step.output,
      })),
      audit: result.audit.map((entry) => ({
        actor: entry.actor,
        tool: entry.tool,
        input: entry.input,
        status: entry.status,
      })),
    });

    assert.deepEqual(simplify(langChainResult), simplify(nativeResult));
  });
});
