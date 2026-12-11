/**
 * 文件作用：验证写工具的人工确认与审计日志（Week 8 Day 5）。
 *
 * 核心断言只有三条：
 * 1. 未批准（或没有审批通道）时，工具绝不执行；
 * 2. 只读工具不受影响，不会为审批打断正常流程；
 * 3. 每次调用都留下「谁、什么参数、是否获批、结果如何」的审计记录。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const {
  AuditLog,
  ToolError,
  ToolRegistry,
  createToolRegistry,
  refundOrder,
  runAgentLoop,
} = require('../dist/index.js');

/** 记录收到的审批请求，并按预设结果应答。 */
function approvalSpy(outcome) {
  const requests = [];
  const handler = async (request) => {
    requests.push(request);
    return typeof outcome === 'function' ? outcome(request) : outcome;
  };
  handler.requests = requests;
  return handler;
}

/** 注册一个最小写工具，方便验证审批对执行次数的影响。 */
function registerWriteTool(registry, onRun) {
  let calls = 0;
  registry.register({
    name: 'refundDemo',
    description: '测试用写工具',
    permission: 'write',
    inputSchema: z.strictObject({ orderId: z.string().min(1) }),
    maxCalls: 1,
    run: (input) => {
      calls += 1;
      onRun?.(input);
      return { refunded: input.orderId };
    },
  });
  return () => calls;
}

describe('退款工具定义', () => {
  test('默认注册表不包含写工具，开启后描述符标记为 write', () => {
    const readOnly = createToolRegistry();
    assert.equal(
      readOnly.descriptors().some((descriptor) => descriptor.name === 'refundOrder'),
      false,
    );

    const full = createToolRegistry({ includeWriteTools: true });
    const descriptor = full.descriptors().find((item) => item.name === 'refundOrder');
    assert.equal(descriptor.permission, 'write');
    assert.match(descriptor.description, /人工确认/);
    assert.deepEqual(descriptor.inputSchema.required, ['orderId']);
  });

  test('退款业务自身的校验：查无订单与不可退款状态', () => {
    assert.throws(
      () => refundOrder({ orderId: 'A-9999' }),
      (error) => error instanceof ToolError && error.code === 'TOOL_NOT_FOUND',
    );
    assert.throws(
      () => refundOrder({ orderId: 'A-1003' }),
      (error) => error instanceof ToolError && error.code === 'TOOL_INVALID_INPUT',
    );
    const result = refundOrder({ orderId: 'A-1001', reason: '重复下单' });
    assert.equal(result.status, 'refunded');
    assert.equal(result.amount, 1200);
    assert.equal(result.reason, '重复下单');
  });
});

describe('没有审批通道时默认拒绝', () => {
  test('写工具返回 TOOL_APPROVAL_REQUIRED 且不执行', async () => {
    const registry = createToolRegistry({ includeWriteTools: true });
    const result = await registry.execute('refundOrder', { orderId: 'A-1001' });

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_APPROVAL_REQUIRED');
    assert.equal(result.output, undefined);

    const [entry] = registry.audit.list();
    assert.equal(entry.tool, 'refundOrder');
    assert.equal(entry.permission, 'write');
    assert.equal(entry.approval, 'missing');
    assert.equal(entry.status, 'blocked');
    assert.deepEqual(entry.input, { orderId: 'A-1001' });
  });

  test('校验失败的参数不会进入审批，也不会执行', async () => {
    const handler = approvalSpy({ approved: true });
    const registry = createToolRegistry({ includeWriteTools: true, approvalHandler: handler });

    const result = await registry.execute('refundOrder', { orderId: 1001 });
    assert.equal(result.error.code, 'TOOL_INVALID_INPUT');
    assert.equal(handler.requests.length, 0);
    assert.equal(registry.audit.list().length, 0);
  });
});

describe('审批通过', () => {
  test('审批请求携带操作者与参数，通过后执行并留痕', async () => {
    const handler = approvalSpy({ approved: true });
    const registry = createToolRegistry({ includeWriteTools: true, approvalHandler: handler });

    const result = await registry.execute(
      'refundOrder',
      { orderId: 'A-1001', reason: '重复下单' },
      { actor: 'user-42' },
    );

    assert.equal(result.ok, true);
    assert.equal(result.output.status, 'refunded');
    assert.equal(result.output.amount, 1200);
    assert.equal(handler.requests.length, 1);

    const request = handler.requests[0];
    assert.equal(request.actor, 'user-42');
    assert.equal(request.tool, 'refundOrder');
    assert.equal(request.permission, 'write');
    assert.match(request.description, /退款/);
    assert.deepEqual(request.input, { orderId: 'A-1001', reason: '重复下单' });

    const [entry] = registry.audit.list();
    assert.equal(entry.actor, 'user-42');
    assert.equal(entry.approval, 'approved');
    assert.equal(entry.status, 'executed');
    assert.equal(entry.error, undefined);
    assert.equal(typeof entry.timestamp, 'string');
    assert.equal(typeof entry.durationMs, 'number');
  });

  test('支持异步审批函数', async () => {
    const handler = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { approved: true };
    };
    const registry = createToolRegistry({ includeWriteTools: true, approvalHandler: handler });

    const result = await registry.execute('refundOrder', { orderId: 'A-1002' }, { actor: 'u-1' });
    assert.equal(result.ok, true);
    assert.equal(result.output.orderId, 'A-1002');
  });

  test('审批通过但业务失败时，审计记录 failed 与错误原因', async () => {
    const registry = createToolRegistry({
      includeWriteTools: true,
      approvalHandler: approvalSpy({ approved: true }),
    });

    const result = await registry.execute('refundOrder', { orderId: 'A-1003' });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_INVALID_INPUT');

    const [entry] = registry.audit.list();
    assert.equal(entry.approval, 'approved');
    assert.equal(entry.status, 'failed');
    assert.match(entry.error, /不可退款/);
  });
});

describe('审批拒绝与审批故障', () => {
  test('拒绝后不执行工具，审计记录拒绝原因', async () => {
    const registry = new ToolRegistry({ approvalHandler: approvalSpy({ approved: false, reason: '客户已申请过退款' }) });
    const calls = registerWriteTool(registry);

    const result = await registry.execute('refundDemo', { orderId: 'A-1' }, { actor: 'user-7' });

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_NOT_APPROVED');
    assert.match(result.error.message, /客户已申请过退款/);
    assert.equal(calls(), 0, '未批准时绝不能执行工具');

    const [entry] = registry.audit.list();
    assert.equal(entry.actor, 'user-7');
    assert.equal(entry.status, 'rejected');
    assert.equal(entry.approval, 'rejected');
    assert.match(entry.error, /客户已申请过退款/);
  });

  test('拒绝不消耗调用次数，获批后仍可执行', async () => {
    let approve = false;
    const registry = new ToolRegistry({
      defaultMaxCalls: 1,
      approvalHandler: () => ({ approved: approve }),
    });
    const calls = registerWriteTool(registry);

    assert.equal((await registry.execute('refundDemo', { orderId: 'A-1' })).error.code, 'TOOL_NOT_APPROVED');
    approve = true;
    const ok = await registry.execute('refundDemo', { orderId: 'A-1' });

    assert.equal(ok.ok, true);
    assert.equal(calls(), 1);
  });

  test('审批函数抛错时拒绝执行，不默认放行', async () => {
    const registry = new ToolRegistry({
      approvalHandler: () => {
        throw new Error('审批服务不可用');
      },
    });
    const calls = registerWriteTool(registry);

    const result = await registry.execute('refundDemo', { orderId: 'A-1' });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_APPROVAL_ERROR');
    assert.match(result.error.message, /审批服务不可用/);
    assert.equal(calls(), 0);

    const [entry] = registry.audit.list();
    assert.equal(entry.approval, 'error');
    assert.equal(entry.status, 'blocked');
  });
});

describe('只读工具与审计', () => {
  test('只读工具不触发审批', async () => {
    const handler = approvalSpy({ approved: false });
    const registry = createToolRegistry({ approvalHandler: handler });

    const result = await registry.execute('queryOrder', { orderId: 'A-1001' }, { actor: 'user-1' });
    assert.equal(result.ok, true);
    assert.equal(handler.requests.length, 0);

    const [entry] = registry.audit.list();
    assert.equal(entry.permission, 'read');
    assert.equal(entry.approval, 'not_required');
    assert.equal(entry.status, 'executed');
  });

  test('审计保存的是校验后的参数（已 trim）', async () => {
    const registry = createToolRegistry({ includeWriteTools: true, approvalHandler: approvalSpy({ approved: true }) });
    await registry.execute('refundOrder', { orderId: '  A-1001  ' }, { actor: 'u-1' });

    const [entry] = registry.audit.list();
    assert.deepEqual(entry.input, { orderId: 'A-1001' });
  });

  test('审计 id 递增，list 返回副本', async () => {
    const registry = createToolRegistry();
    await registry.execute('queryOrder', { orderId: 'A-1001' });
    await registry.execute('queryCustomer', { customerId: 'C-01' });

    const entries = registry.audit.list();
    assert.deepEqual(
      entries.map((entry) => entry.id),
      [1, 2],
    );
    assert.equal(entries[0].tool, 'queryOrder');
    assert.equal(entries[1].tool, 'queryCustomer');

    entries.push({ id: 999 });
    assert.equal(registry.audit.list().length, 2);
  });

  test('可以共享同一个 AuditLog 汇总多次调用', async () => {
    const auditLog = new AuditLog();
    const registry = createToolRegistry({ auditLog });

    await registry.execute('queryOrder', { orderId: 'A-1001' });
    await registry.execute('calculateMetric', { metric: 'order_count' });

    assert.equal(auditLog.list().length, 2);
    assert.equal(registry.audit, auditLog);
  });
});

describe('与 Agent Loop 集成', () => {
  test('模型调用写工具被拒绝时记录 tool_error，循环继续', async () => {
    const registry = createToolRegistry({
      includeWriteTools: true,
      approvalHandler: approvalSpy({ approved: false, reason: '金额超过 1 万元需主管审批' }),
    });
    const decisions = [
      { type: 'tool', tool: 'refundOrder', input: { orderId: 'A-1004', reason: '客户投诉' } },
      { type: 'final', answer: '退款未通过审批：金额超过 1 万元需主管审批。' },
    ];

    const result = await runAgentLoop({
      task: '给 A-1004 退款',
      tools: registry.toAgentTools({ actor: 'user-42' }),
      decide: async (context) => decisions[context.step - 1],
    });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /未获批准/);
    assert.equal(result.stopReason, 'completed');

    const [entry] = registry.audit.list();
    assert.equal(entry.actor, 'user-42');
    assert.equal(entry.tool, 'refundOrder');
    assert.equal(entry.status, 'rejected');
  });

  test('获批后循环记录 tool_ok 并返回退款结果', async () => {
    const registry = createToolRegistry({
      includeWriteTools: true,
      approvalHandler: approvalSpy({ approved: true }),
    });
    const decisions = [
      { type: 'tool', tool: 'refundOrder', input: { orderId: 'A-1001', reason: '重复下单' } },
      { type: 'final', answer: '已为订单 A-1001 退款 1200 元。' },
    ];

    const result = await runAgentLoop({
      task: '给 A-1001 退款',
      tools: registry.toAgentTools({ actor: 'agent-runner' }),
      decide: async (context) => decisions[context.step - 1],
    });

    assert.equal(result.steps[0].status, 'tool_ok');
    assert.equal(result.steps[0].output.amount, 1200);
    assert.equal(registry.audit.list()[0].actor, 'agent-runner');
    assert.equal(registry.audit.list()[0].approval, 'approved');
  });
});
