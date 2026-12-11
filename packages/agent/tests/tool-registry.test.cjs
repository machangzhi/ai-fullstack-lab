/**
 * 文件作用：验证 ToolRegistry 的注册、校验、超时、调用上限与错误隔离（Week 8 Day 3）。
 *
 * 全部离线执行：用自定义 Zod Schema + 假工具复现注册表行为，
 * 再用真实工具验证它与 Agent Loop 的集成。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const {
  AgentError,
  ToolError,
  ToolRegistry,
  createToolRegistry,
  queryOrderSchema,
  runAgentLoop,
} = require('../dist/index.js');

/** 注册一个最小可用工具，便于单独验证某一项能力。 */
function registerStub(registry, overrides = {}) {
  let calls = 0;
  registry.register({
    name: 'stub',
    description: '测试用工具',
    inputSchema: z.strictObject({ value: z.string().min(1) }),
    run: () => {
      calls += 1;
      return 'ok';
    },
    ...overrides,
  });
  return () => calls;
}

describe('注册', () => {
  test('合法工具可以连续注册，描述符带权限与 JSON Schema', () => {
    const registry = new ToolRegistry();
    registerStub(registry);
    registry.register({
      name: 'writeThing',
      description: '写操作示例',
      permission: 'write',
      inputSchema: z.strictObject({ id: z.string().describe('业务编号') }),
      run: () => 'done',
    });

    const descriptors = registry.descriptors();
    assert.deepEqual(
      descriptors.map((descriptor) => descriptor.name),
      ['stub', 'writeThing'],
    );
    assert.equal(descriptors[0].permission, 'read', '未声明权限默认按只读处理');
    assert.equal(descriptors[1].permission, 'write');
    assert.equal(descriptors[1].inputSchema.type, 'object');
    assert.deepEqual(descriptors[1].inputSchema.required, ['id']);
    assert.equal(descriptors[1].inputSchema.properties.id.description, '业务编号');
  });

  test('工具名不合法被拒绝', () => {
    const registry = new ToolRegistry();
    for (const name of ['', '1query', 'query order', 'a'.repeat(65)]) {
      assert.throws(
        () => registerStub(registry, { name }),
        (error) => error instanceof AgentError && error.code === 'AGENT_INVALID_TOOL',
      );
    }
  });

  test('缺少描述、run 或 inputSchema 被拒绝', () => {
    const registry = new ToolRegistry();
    const invalid = [
      { name: 'noDesc', description: '  ', inputSchema: z.object({}) },
      { name: 'noRun', description: '缺 run', inputSchema: z.object({}) },
      { name: 'noSchema', description: '缺 Schema', run: () => 1 },
    ];
    for (const definition of invalid) {
      assert.throws(
        () => registry.register(definition),
        (error) => error instanceof AgentError && error.code === 'AGENT_INVALID_TOOL',
      );
    }
  });

  test('工具重名被拒绝', () => {
    const registry = new ToolRegistry();
    registerStub(registry);
    assert.throws(
      () => registerStub(registry),
      (error) => error instanceof AgentError && error.code === 'AGENT_DUPLICATE_TOOL',
    );
  });

  test('注册表默认值必须为正整数', () => {
    assert.throws(
      () => new ToolRegistry({ defaultTimeoutMs: 0 }),
      (error) => error instanceof AgentError && error.code === 'AGENT_INVALID_OPTIONS',
    );
    assert.throws(
      () => new ToolRegistry({ defaultMaxCalls: -1 }),
      (error) => error instanceof AgentError && error.code === 'AGENT_INVALID_OPTIONS',
    );
  });
});

describe('执行与参数校验', () => {
  test('校验通过后执行并返回结构化结果', async () => {
    const registry = new ToolRegistry();
    const calls = registerStub(registry);

    const result = await registry.execute('stub', { value: 'hello' });
    assert.equal(result.ok, true);
    assert.equal(result.output, 'ok');
    assert.equal(result.callCount, 1);
    assert.equal(typeof result.durationMs, 'number');
    assert.equal(calls(), 1);

    const second = await registry.execute('stub', { value: 'again' });
    assert.equal(second.callCount, 2);
  });

  test('参数缺失或类型错误时，业务逻辑完全不执行', async () => {
    const registry = new ToolRegistry();
    const calls = registerStub(registry);

    for (const input of [{}, { value: 42 }, { value: '' }, 'not-an-object', null]) {
      const result = await registry.execute('stub', input);
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'TOOL_INVALID_INPUT');
      assert.ok(Array.isArray(result.error.issues) && result.error.issues.length > 0);
      assert.match(result.error.message, /参数校验失败/);
    }

    assert.equal(calls(), 0, '校验失败不应调用工具');
    const ok = await registry.execute('stub', { value: 'valid' });
    assert.equal(ok.ok, true);
  });

  test('未声明的字段被拒绝，并指明字段名', async () => {
    const registry = new ToolRegistry();
    registerStub(registry);

    const result = await registry.execute('stub', { value: 'x', extra: true });
    assert.equal(result.error.code, 'TOOL_INVALID_INPUT');
    assert.match(result.error.message, /extra/);
  });

  test('校验失败不消耗调用次数', async () => {
    const registry = new ToolRegistry({ defaultMaxCalls: 1 });
    const calls = registerStub(registry);

    await registry.execute('stub', { value: 1 });
    await registry.execute('stub', { value: 2 });

    const ok = await registry.execute('stub', { value: 'valid' });
    assert.equal(ok.ok, true);
    assert.equal(calls(), 1);
  });

  test('未知工具返回 TOOL_NOT_REGISTERED，不抛异常', async () => {
    const registry = new ToolRegistry();
    const result = await registry.execute('notExist', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_NOT_REGISTERED');
    assert.equal(result.callCount, 0);
  });

  test('真实工具的查无记录保留 TOOL_NOT_FOUND', async () => {
    const result = await createToolRegistry().execute('queryOrder', { orderId: 'A-9999' });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_NOT_FOUND');
  });
});

describe('超时', () => {
  test('超过时限返回 TOOL_TIMEOUT，并 abort 工具信号', async () => {
    let captured;
    const registry = new ToolRegistry();
    registry.register({
      name: 'slow',
      description: '模拟慢工具',
      inputSchema: z.object({}),
      timeoutMs: 30,
      run: (_input, context) => {
        captured = context;
        return new Promise(() => {});
      },
    });

    const startedAt = Date.now();
    const result = await registry.execute('slow', {});
    const elapsed = Date.now() - startedAt;

    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_TIMEOUT');
    assert.match(result.error.message, /30ms/);
    assert.ok(elapsed >= 25, `应立即超时，实际耗时 ${elapsed}ms`);
    assert.equal(captured.signal.aborted, true);
    assert.equal(captured.callCount, 1);
  });

  test('按时完成的工具不受超时影响，定时器会被清理', async () => {
    const registry = new ToolRegistry({ defaultTimeoutMs: 200 });
    registry.register({
      name: 'fast',
      description: '快速工具',
      inputSchema: z.object({}),
      run: () => new Promise((resolve) => setTimeout(() => resolve('done'), 5)),
    });

    const result = await registry.execute('fast', {});
    assert.equal(result.ok, true);
    assert.equal(result.output, 'done');
  });
});

describe('调用上限与错误隔离', () => {
  test('达到最大调用次数后拒绝执行', async () => {
    const registry = new ToolRegistry();
    const calls = registerStub(registry, { maxCalls: 2 });

    assert.equal((await registry.execute('stub', { value: '1' })).ok, true);
    assert.equal((await registry.execute('stub', { value: '2' })).ok, true);

    const limited = await registry.execute('stub', { value: '3' });
    assert.equal(limited.ok, false);
    assert.equal(limited.error.code, 'TOOL_CALL_LIMIT');
    assert.equal(limited.callCount, 2);
    assert.equal(calls(), 2, '超限的调用不应执行');
  });

  test('resetCallCounts 后可以继续执行', async () => {
    const registry = new ToolRegistry();
    registerStub(registry, { maxCalls: 1 });

    assert.equal((await registry.execute('stub', { value: '1' })).ok, true);
    assert.equal((await registry.execute('stub', { value: '2' })).error.code, 'TOOL_CALL_LIMIT');

    registry.resetCallCounts();
    assert.equal((await registry.execute('stub', { value: '3' })).ok, true);
  });

  test('工具抛 ToolError 时保留错误码', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'notFound',
      description: '抛业务错误',
      inputSchema: z.object({}),
      run: () => {
        throw new ToolError('订单不存在：A-404', 'TOOL_NOT_FOUND');
      },
    });

    const result = await registry.execute('notFound', {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TOOL_NOT_FOUND');
    assert.match(result.error.message, /A-404/);
  });

  test('工具抛普通异常时转成 TOOL_EXECUTION_ERROR', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'boom',
      description: '抛未知异常',
      inputSchema: z.object({}),
      run: () => {
        throw new Error('数据库连接超时');
      },
    });

    const result = await registry.execute('boom', {});
    assert.equal(result.error.code, 'TOOL_EXECUTION_ERROR');
    assert.equal(result.error.message, '数据库连接超时');
  });

  test('一个工具失败不影响后续执行', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'broken',
      description: '永远失败',
      inputSchema: z.object({}),
      run: () => {
        throw new Error('坏了');
      },
    });
    registry.register({
      name: 'healthy',
      description: '正常工具',
      inputSchema: z.strictObject({ id: z.string() }),
      run: ({ id }) => `ok:${id}`,
    });

    await registry.execute('broken', {});
    const result = await registry.execute('healthy', { id: 'x' });
    assert.equal(result.ok, true);
    assert.equal(result.output, 'ok:x');
  });
});

describe('与 Agent Loop 集成', () => {
  test('toAgentTools 输出的描述符带 inputSchema', async () => {
    const tools = createToolRegistry().toAgentTools();
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['queryOrder', 'queryCustomer', 'calculateMetric'],
    );

    const decide = async (context) => {
      assert.equal(context.tools[0].inputSchema.type, 'object');
      assert.equal(context.tools[0].permission, 'read');
      return { type: 'final', answer: '直接回答' };
    };

    const result = await runAgentLoop({ task: '看看工具描述', tools, decide });
    assert.equal(result.stopReason, 'completed');
  });

  test('参数非法时循环记录 tool_error，模型可继续回答', async () => {
    const tools = createToolRegistry().toAgentTools();
    const decisions = [
      { type: 'tool', tool: 'queryOrder', input: { orderId: 1001 } },
      { type: 'final', answer: '订单号需要是字符串，请重新提供' },
    ];

    const result = await runAgentLoop({
      task: '查订单 1001',
      tools,
      decide: async (context) => decisions[context.step - 1],
    });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /orderId/);
    assert.equal(result.stopReason, 'completed');
  });

  test('超时会以工具异常形式中断该步，而不是挂住循环', async () => {
    const registry = new ToolRegistry();
    registry.register({
      name: 'hang',
      description: '挂起的工具',
      inputSchema: z.object({}),
      timeoutMs: 20,
      run: () => new Promise(() => {}),
    });

    const result = await runAgentLoop({
      task: '调用一个挂起的工具',
      tools: registry.toAgentTools(),
      decide: async (context) =>
        context.step === 1
          ? { type: 'tool', tool: 'hang', input: {} }
          : { type: 'final', answer: '工具超时了' },
    });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /超时/);
    assert.equal(result.stopReason, 'completed');
  });

  test('真实工具经过注册表后仍返回订单数据', async () => {
    const result = await createToolRegistry().execute('queryOrder', { orderId: 'a-1001' });
    assert.equal(result.ok, true);
    assert.equal(result.output.orderId, 'A-1001');
    assert.equal(result.output.amount, 1200);
    assert.deepEqual(queryOrderSchema.safeParse({ orderId: 'A-1001' }).success, true);
  });
});
