/**
 * 文件作用：验证手写 Agent Loop 的决策、轨迹与终止条件（Week 8 Day 1）。
 *
 * 全部用脚本模拟模型决策，不连接真实模型：
 * 循环的行为（何时继续、何时停止、轨迹记了什么）必须能被稳定复现。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { AgentError, isAgentFailure, runAgentLoop } = require('../dist/index.js');

/** 按顺序返回预设决策的假模型；调用次数会被记录下来供断言。 */
function scriptedDecide(decisions) {
  const calls = [];
  const decide = async (context) => {
    calls.push(context);
    const next = decisions[calls.length - 1];
    if (!next) throw new Error('模型决策用完但循环仍在继续');
    return next;
  };
  decide.calls = calls;
  return decide;
}

function makeTool(name, handler) {
  return { name, description: `${name} 工具`, run: handler };
}

describe('runAgentLoop 基本流程', () => {
  test('单次工具调用后给出最终回答', async () => {
    const executions = [];
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1' }, reasoning: '先查订单' },
      { type: 'final', answer: '订单 A-1 已发货', reasoning: '拿到结果' },
    ]);

    const result = await runAgentLoop({
      task: '查一下订单 A-1 的状态',
      system: '你是订单助手',
      tools: [
        makeTool('queryOrder', (input) => {
          executions.push(input);
          return { status: '已发货' };
        }),
      ],
      decide,
    });

    assert.equal(result.stopReason, 'completed');
    assert.equal(result.answer, '订单 A-1 已发货');
    assert.equal(executions.length, 1);
    assert.deepEqual(executions[0], { orderId: 'A-1' });

    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[0].status, 'tool_ok');
    assert.equal(result.steps[0].tool, 'queryOrder');
    assert.deepEqual(result.steps[0].input, { orderId: 'A-1' });
    assert.deepEqual(result.steps[0].output, { status: '已发货' });
    assert.equal(result.steps[1].status, 'final');
    assert.equal(typeof result.steps[0].durationMs, 'number');
  });

  test('消息顺序为 system → user → assistant(tool) → tool → assistant(final)', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'echo', input: 'hi' },
      { type: 'final', answer: 'ok' },
    ]);

    const result = await runAgentLoop({
      task: '测试消息序列',
      system: '系统提示',
      tools: [makeTool('echo', (input) => `echo:${input}`)],
      decide,
    });

    assert.deepEqual(
      result.messages.map((message) => message.role),
      ['system', 'user', 'assistant', 'tool', 'assistant'],
    );
    assert.equal(result.messages[2].toolCall.tool, 'echo');
    assert.equal(result.messages[3].content, 'echo:hi');
  });

  test('第二轮决策能读到上一轮的工具结果', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'echo', input: 'first' },
      { type: 'final', answer: 'done' },
    ]);

    await runAgentLoop({ task: '读取上下文', tools: [makeTool('echo', () => 'result-1')], decide });

    const secondContext = decide.calls[1];
    assert.equal(secondContext.step, 2);
    const lastMessage = secondContext.messages[secondContext.messages.length - 1];
    assert.equal(lastMessage.role, 'tool');
    assert.equal(lastMessage.content, 'result-1');
    assert.deepEqual(
      secondContext.tools.map((tool) => tool.name),
      ['echo'],
    );
  });

  test('多步工具按顺序执行', async () => {
    const order = [];
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1' } },
      { type: 'tool', tool: 'calculateMetric', input: { amount: 1200 } },
      { type: 'final', answer: '合计 1200 元' },
    ]);

    const result = await runAgentLoop({
      task: '查订单并统计金额',
      tools: [
        makeTool('queryOrder', () => {
          order.push('order');
          return { amount: 1200 };
        }),
        makeTool('calculateMetric', () => {
          order.push('metric');
          return { total: 1200 };
        }),
      ],
      decide,
    });

    assert.deepEqual(order, ['order', 'metric']);
    assert.equal(result.stopReason, 'completed');
    assert.equal(result.steps.length, 3);
  });
});

describe('runAgentLoop 异常与止损', () => {
  test('未注册的工具不会执行，错误回填后可继续', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'refund', input: { amount: 100 } },
      { type: 'final', answer: '当前不能退款' },
    ]);

    const result = await runAgentLoop({ task: '申请退款', tools: [], decide });

    assert.equal(result.steps[0].status, 'unknown_tool');
    assert.match(result.steps[0].error, /未注册的工具/);
    assert.equal(result.stopReason, 'completed');
    assert.equal(result.answer, '当前不能退款');
    const toolMessage = result.messages.find((message) => message.role === 'tool');
    assert.match(toolMessage.content, /未注册的工具/);
  });

  test('工具抛错时记录 tool_error 并让模型继续', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-9' } },
      { type: 'final', answer: '订单不存在，请核对单号' },
    ]);

    const result = await runAgentLoop({
      task: '查订单 A-9',
      tools: [
        makeTool('queryOrder', () => {
          throw new Error('数据库连接超时');
        }),
      ],
      decide,
    });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.equal(result.steps[0].error, '数据库连接超时');
    assert.equal(result.stopReason, 'completed');
  });

  test('连续失败达到上限后停止', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'missing', input: { a: 1 } },
      { type: 'tool', tool: 'missing2', input: { a: 2 } },
      { type: 'tool', tool: 'missing3', input: { a: 3 } },
      { type: 'final', answer: '不该走到这里' },
    ]);

    const result = await runAgentLoop({ task: '反复调用不存在的工具', tools: [], decide });

    assert.equal(result.stopReason, 'tool_failure');
    assert.equal(result.answer, null);
    assert.equal(result.steps.length, 3);
    assert.ok(result.steps.every((step) => step.status === 'unknown_tool'));
  });

  test('连续失败计数在成功后被重置', async () => {
    let attempt = 0;
    const decide = scriptedDecide([
      { type: 'tool', tool: 'flaky', input: 'a' },
      { type: 'tool', tool: 'flaky', input: 'a' },
      { type: 'tool', tool: 'flaky', input: 'a' },
      { type: 'final', answer: '成功' },
    ]);

    const result = await runAgentLoop({
      task: '失败两次后成功',
      maxRepeatedCalls: 5,
      maxConsecutiveFailures: 3,
      tools: [
        makeTool('flaky', () => {
          attempt += 1;
          if (attempt < 3) throw new Error('临时故障');
          return 'ok';
        }),
      ],
      decide,
    });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.equal(result.steps[1].status, 'tool_error');
    assert.equal(result.steps[2].status, 'tool_ok');
    assert.equal(result.stopReason, 'completed');
  });

  test('重复相同调用判定无进展，且不会无限执行', async () => {
    let executions = 0;
    const decide = scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1' } },
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1' } },
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1' } },
    ]);

    const result = await runAgentLoop({
      task: '重复查询同一订单',
      tools: [
        makeTool('queryOrder', () => {
          executions += 1;
          return { status: '已发货' };
        }),
      ],
      decide,
    });

    assert.equal(result.stopReason, 'no_progress');
    assert.equal(result.answer, null);
    assert.equal(executions, 2, '第三次重复调用不应再执行工具');
    assert.equal(result.steps[2].status, 'skipped');
    assert.match(result.steps[2].error, /重复调用/);
  });

  test('达到最大步数停止', async () => {
    const decide = scriptedDecide([
      { type: 'tool', tool: 'echo', input: '1' },
      { type: 'tool', tool: 'echo', input: '2' },
      { type: 'final', answer: '不该走到这里' },
    ]);

    const result = await runAgentLoop({
      task: '一直调用工具',
      tools: [makeTool('echo', (input) => input)],
      decide,
      maxSteps: 2,
    });

    assert.equal(result.stopReason, 'max_steps');
    assert.equal(result.answer, null);
    assert.equal(result.steps.length, 2);
  });

  test('模型决策抛错时以 model_error 结束', async () => {
    const result = await runAgentLoop({
      task: '模型不可用',
      tools: [],
      decide: () => {
        throw new Error('上游 502');
      },
    });

    assert.equal(result.stopReason, 'model_error');
    assert.equal(result.answer, null);
    assert.equal(result.steps[0].status, 'model_error');
    assert.match(result.steps[0].error, /上游 502/);
  });
});

describe('runAgentLoop 参数校验', () => {
  test('空 task 直接抛 AgentError', async () => {
    await assert.rejects(
      () => runAgentLoop({ task: '   ', tools: [], decide: () => ({ type: 'final', answer: 'x' }) }),
      (error) => error instanceof AgentError && error.code === 'AGENT_INVALID_TASK',
    );
  });

  test('maxSteps 越界抛 AGENT_INVALID_OPTIONS', async () => {
    await assert.rejects(
      () =>
        runAgentLoop({
          task: 'x',
          tools: [],
          decide: () => ({ type: 'final', answer: 'x' }),
          maxSteps: 0,
        }),
      (error) => error instanceof AgentError && error.code === 'AGENT_INVALID_OPTIONS',
    );
  });

  test('工具名重复抛 AGENT_DUPLICATE_TOOL', async () => {
    await assert.rejects(
      () =>
        runAgentLoop({
          task: 'x',
          tools: [makeTool('echo', () => 1), makeTool('echo', () => 2)],
          decide: () => ({ type: 'final', answer: 'x' }),
        }),
      (error) => error instanceof AgentError && error.code === 'AGENT_DUPLICATE_TOOL',
    );
  });

  test('isAgentFailure 只把异常状态判为失败', () => {
    assert.equal(isAgentFailure('tool_error'), true);
    assert.equal(isAgentFailure('unknown_tool'), true);
    assert.equal(isAgentFailure('model_error'), true);
    assert.equal(isAgentFailure('tool_ok'), false);
    assert.equal(isAgentFailure('final'), false);
    assert.equal(isAgentFailure('skipped'), false);
  });
});
