/**
 * 文件作用：验证 LangGraph 三节点工作流（Week 9 Day 2）。
 *
 * 全部离线：决策函数由脚本注入，不访问网络。
 * 重点验证图本身的行为——条件路由、节点顺序、状态增量合并，
 * 以及工具安全边界没有因为换成图执行而失效。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createLangGraphWorkflow,
  createModelDecide,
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

/** 按调用顺序返回预设决策；传 Error 实例可模拟模型异常。 */
function scriptedDecide(decisions) {
  const calls = [];
  const decide = async (context) => {
    calls.push(context);
    const decision = decisions[calls.length - 1];
    if (!decision) throw new Error('预设决策已用完');
    if (decision instanceof Error) throw decision;
    return decision;
  };
  decide.calls = calls;
  return decide;
}

const nodes = (result) => result.steps.map((step) => step.node);

describe('意图识别与条件路由', () => {
  test('无需工具时直接进入结果总结，不执行工具也不产生审计', async () => {
    const decide = scriptedDecide([{ type: 'final', answer: '你好，我可以帮你查订单。' }]);
    const workflow = createLangGraphWorkflow({ decide });

    const result = await workflow.run({ task: '打个招呼' });

    assert.equal(result.stopReason, 'completed');
    assert.equal(result.answer, '你好，我可以帮你查订单。');
    assert.deepEqual(nodes(result), ['recognizeIntent', 'summarize']);
    assert.deepEqual(
      result.steps.map((step) => step.status),
      ['no_tool', 'ok'],
    );
    assert.equal(result.audit.length, 0);
    // 无需工具时不应再花第二次模型调用
    assert.equal(decide.calls.length, 1);
  });

  test('需要工具时走工具执行节点，状态按节点增量合并', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1001' } },
      { type: 'final', answer: '订单 A-1001 已支付 1200 元。' },
    ]);
    const workflow = createLangGraphWorkflow({ decide });

    const result = await workflow.run({ task: '查订单 A-1001', actor: 'graph-user' });

    assert.equal(result.stopReason, 'completed');
    assert.equal(result.answer, '订单 A-1001 已支付 1200 元。');
    assert.deepEqual(nodes(result), ['recognizeIntent', 'executeTool', 'summarize']);
    assert.deepEqual(
      result.steps.map((step) => step.status),
      ['ok', 'tool_ok', 'ok'],
    );
    assert.equal(result.steps[1].tool, 'queryOrder');
    assert.equal(result.steps[1].output.orderId, 'A-1001');
    assert.equal(result.intent.type, 'tool');
    assert.equal(result.toolResult.ok, true);

    // 审计仍由 ToolRegistry 产出，操作者随 run 参数传入
    assert.equal(result.audit.length, 1);
    assert.equal(result.audit[0].actor, 'graph-user');
    assert.equal(result.audit[0].status, 'executed');

    // 意图识别能看到完整工具列表，总结阶段不提供工具
    assert.equal(decide.calls[0].tools.length, 3);
    assert.equal(decide.calls[1].tools.length, 0);
    assert.ok(decide.calls[1].messages.some((message) => message.role === 'tool'));
  });
});

describe('工具安全边界在图执行中保持', () => {
  test('参数错误由注册表拒绝，轨迹标记 tool_error 且不执行', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 1001 } },
      { type: 'final', answer: '订单号格式不正确。' },
    ]);
    const workflow = createLangGraphWorkflow({ decide });

    const result = await workflow.run({ task: '查订单' });

    assert.equal(result.steps[1].status, 'tool_error');
    assert.match(result.steps[1].error, /参数校验失败/);
    assert.equal(result.toolResult.errorCode, 'TOOL_INVALID_INPUT');
    assert.equal(result.audit.length, 0);
    assert.equal(result.answer, '订单号格式不正确。');
  });

  test('未注册工具不会执行，错误码原样保留', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'dropTable', input: {} },
      { type: 'final', answer: '没有这个工具。' },
    ]);
    const workflow = createLangGraphWorkflow({ decide });

    const result = await workflow.run({ task: '删表' });

    assert.equal(result.steps[1].status, 'tool_error');
    assert.equal(result.toolResult.errorCode, 'TOOL_NOT_REGISTERED');
    assert.equal(result.audit.length, 0);
  });

  test('写工具未获批准时不执行，但留下 rejected 审计', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'refundOrder', input: { orderId: 'A-1001', reason: '重复下单' } },
      { type: 'final', answer: '退款需要主管复核。' },
    ]);
    const workflow = createLangGraphWorkflow({
      decide,
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: false, reason: '需要主管复核' }),
    });

    const result = await workflow.run({ task: '退款', actor: 'operator-1' });

    assert.equal(result.steps[1].status, 'tool_error');
    assert.equal(result.toolResult.errorCode, 'TOOL_NOT_APPROVED');
    assert.equal(result.audit[0].approval, 'rejected');
    assert.equal(result.audit[0].actor, 'operator-1');
  });

  test('写工具获批后正常执行', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'refundOrder', input: { orderId: 'A-1001', reason: '重复下单' } },
      { type: 'final', answer: '退款完成。' },
    ]);
    const workflow = createLangGraphWorkflow({
      decide,
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: true }),
    });

    const result = await workflow.run({ task: '退款', actor: 'operator-2' });

    assert.equal(result.steps[1].status, 'tool_ok');
    assert.equal(result.steps[1].output.status, 'refunded');
    assert.equal(result.audit[0].approval, 'approved');
  });
});

describe('异常与多次运行', () => {
  test('意图识别模型异常时提前结束，不进入总结节点', async () => {
    const decide = scriptedDecide([new Error('上游超时')]);
    const workflow = createLangGraphWorkflow({ decide });

    const result = await workflow.run({ task: '查订单' });

    assert.equal(result.stopReason, 'model_error');
    assert.equal(result.answer, null);
    assert.match(result.error, /意图识别失败/);
    assert.deepEqual(nodes(result), ['recognizeIntent']);
    assert.equal(result.audit.length, 0);
  });

  test('空任务在进入图之前就被拒绝', async () => {
    const workflow = createLangGraphWorkflow({ decide: scriptedDecide([]) });

    await assert.rejects(
      () => workflow.run({ task: '   ' }),
      (error) => error.code === 'AGENT_INVALID_TASK',
    );
  });

  test('同一工作流多次运行：调用计数重置，审计只返回本次新增', async () => {
    const registry = createToolRegistry({ defaultMaxCalls: 1 });
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1001' } },
      { type: 'final', answer: '第一次查询完成。' },
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1001' } },
      { type: 'final', answer: '第二次查询完成。' },
    ]);
    const workflow = createLangGraphWorkflow({ decide, registry });

    const first = await workflow.run({ task: '查订单' });
    const second = await workflow.run({ task: '再查一次' });

    // 若未重置计数，第二次会因 defaultMaxCalls=1 得到 TOOL_CALL_LIMIT
    assert.equal(first.steps[1].status, 'tool_ok');
    assert.equal(second.steps[1].status, 'tool_ok');
    assert.equal(first.audit.length, 1);
    assert.equal(second.audit.length, 1);
    assert.equal(second.answer, '第二次查询完成。');
  });
});

describe('与原生决策函数集成', () => {
  test('createModelDecide 驱动的完整两轮请求', async () => {
    const transport = scriptedTransport([
      call('c1', 'queryOrder', '{"orderId":"A-1001"}'),
      answer('订单 A-1001 已支付 1200 元。'),
    ]);
    const workflow = createLangGraphWorkflow({
      decide: createModelDecide({ transport, model: 'test-model' }),
    });

    const result = await workflow.run({ task: '查订单 A-1001', actor: 'native-user' });

    assert.equal(result.stopReason, 'completed');
    assert.equal(result.answer, '订单 A-1001 已支付 1200 元。');
    assert.equal(transport.requests.length, 2);
    assert.equal(transport.requests[0].tools.length, 3);
    assert.equal(transport.requests[1].tools, undefined);
    assert.equal(result.audit[0].actor, 'native-user');
  });
});
