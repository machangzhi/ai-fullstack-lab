/**
 * 文件作用：验证模型原生 Tool Calling 适配器与 fetch 传输层（Week 8 Day 4）。
 *
 * 全部离线：用脚本化的假传输层模拟模型响应，
 * 检查请求体（模型看到的工具 Schema）、消息往返（tool_call_id 配对）
 * 以及「查订单再统计金额」的完整多步链路。
 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createFetchTransport,
  createModelDecide,
  createToolRegistry,
  runAgentLoop,
  toChatMessages,
} = require('../dist/index.js');

/** 按顺序返回预设响应的假模型，并记录每次请求。 */
function scriptedTransport(responses) {
  const requests = [];
  const transport = async (request) => {
    requests.push(request);
    const next = responses[requests.length - 1];
    if (!next) throw new Error('预设响应已用完，但模型仍在被调用');
    return next;
  };
  transport.requests = requests;
  return transport;
}

function completion(message, finishReason = 'stop') {
  return {
    id: 'chatcmpl-test',
    model: 'deepseek-chat',
    choices: [{ message, finish_reason: finishReason }],
  };
}

function toolCall(id, name, args) {
  return { id, type: 'function', function: { name, arguments: args } };
}

describe('请求构造', () => {
  test('把消息、工具 Schema 与采样参数翻译成 Chat Completions 请求', async () => {
    const transport = scriptedTransport([completion({ role: 'assistant', content: '好的' })]);
    const decide = createModelDecide({ transport, model: 'deepseek-chat', temperature: 0.2 });

    const decision = await decide({
      messages: [
        { role: 'system', content: '你是订单助手' },
        { role: 'user', content: '查订单 A-1001' },
      ],
      step: 1,
      tools: createToolRegistry().toAgentTools(),
    });

    assert.deepEqual(decision, { type: 'final', answer: '好的' });

    const request = transport.requests[0];
    assert.equal(request.model, 'deepseek-chat');
    assert.equal(request.temperature, 0.2);
    assert.equal(request.tool_choice, 'auto');
    assert.deepEqual(request.messages, [
      { role: 'system', content: '你是订单助手' },
      { role: 'user', content: '查订单 A-1001' },
    ]);

    assert.equal(request.tools.length, 3);
    const orderTool = request.tools.find((tool) => tool.function.name === 'queryOrder');
    assert.equal(orderTool.type, 'function');
    assert.match(orderTool.function.description, /订单/);
    // 工具参数直接来自 Zod 推导的 JSON Schema
    assert.equal(orderTool.function.parameters.type, 'object');
    assert.deepEqual(orderTool.function.parameters.required, ['orderId']);
    assert.equal(orderTool.function.parameters.additionalProperties, false);
  });

  test('没有工具时不发送 tools 与 tool_choice，也不伪造 temperature', async () => {
    const transport = scriptedTransport([completion({ role: 'assistant', content: 'ok' })]);
    const decide = createModelDecide({ transport, model: 'deepseek-chat' });

    await decide({ messages: [{ role: 'user', content: 'hi' }], step: 1, tools: [] });

    const request = transport.requests[0];
    assert.equal('tools' in request, false);
    assert.equal('tool_choice' in request, false);
    assert.equal('temperature' in request, false);
  });

  test('没有 inputSchema 的工具按「无参数对象」下发', async () => {
    const transport = scriptedTransport([completion({ role: 'assistant', content: 'ok' })]);
    const decide = createModelDecide({ transport, model: 'm' });

    await decide({
      messages: [{ role: 'user', content: 'hi' }],
      step: 1,
      tools: [{ name: 'ping', description: '无参数工具', permission: 'read' }],
    });

    assert.deepEqual(transport.requests[0].tools[0].function.parameters, {
      type: 'object',
      properties: {},
      additionalProperties: false,
    });
  });
});

describe('响应解析', () => {
  test('tool_calls 转成 tool 决策，arguments 解析为对象', async () => {
    const transport = scriptedTransport([
      completion(
        {
          role: 'assistant',
          content: '先查订单',
          tool_calls: [toolCall('c1', 'queryOrder', '{"orderId":"A-1001"}')],
        },
        'tool_calls',
      ),
    ]);
    const decide = createModelDecide({ transport, model: 'm' });

    const decision = await decide({
      messages: [{ role: 'user', content: '查订单' }],
      step: 1,
      tools: [],
    });

    assert.equal(decision.type, 'tool');
    assert.equal(decision.tool, 'queryOrder');
    assert.deepEqual(decision.input, { orderId: 'A-1001' });
    assert.equal(decision.reasoning, '先查订单');
  });

  test('arguments 为空字符串时视为无参数对象', async () => {
    const transport = scriptedTransport([
      completion({ role: 'assistant', tool_calls: [toolCall('c1', 'ping', '')] }, 'tool_calls'),
    ]);
    const decide = createModelDecide({ transport, model: 'm' });

    const decision = await decide({
      messages: [{ role: 'user', content: 'ping' }],
      step: 1,
      tools: [],
    });

    assert.deepEqual(decision.input, {});
  });

  test('arguments 不是合法 JSON 时原样交给工具校验拒绝', async () => {
    const transport = scriptedTransport([
      completion(
        { role: 'assistant', tool_calls: [toolCall('c1', 'queryOrder', '{"orderId":')] },
        'tool_calls',
      ),
    ]);
    const decide = createModelDecide({ transport, model: 'm' });

    const decision = await decide({
      messages: [{ role: 'user', content: '查订单' }],
      step: 1,
      tools: [],
    });

    assert.equal(decision.type, 'tool');
    assert.equal(decision.input, '{"orderId":');
  });

  test('一次返回多个工具调用时明确失败', async () => {
    const transport = scriptedTransport([
      completion(
        {
          role: 'assistant',
          tool_calls: [toolCall('c1', 'queryOrder', '{}'), toolCall('c2', 'queryCustomer', '{}')],
        },
        'tool_calls',
      ),
    ]);
    const decide = createModelDecide({ transport, model: 'm' });

    await assert.rejects(
      () => decide({ messages: [{ role: 'user', content: 'x' }], step: 1, tools: [] }),
      /多个工具调用/,
    );
  });

  test('既没有内容也没有工具调用时失败', async () => {
    const transport = scriptedTransport([completion({ role: 'assistant', content: '   ' })]);
    const decide = createModelDecide({ transport, model: 'm' });

    await assert.rejects(
      () => decide({ messages: [{ role: 'user', content: 'x' }], step: 1, tools: [] }),
      /既没有返回内容/,
    );
  });

  test('响应缺少 choices 时失败', async () => {
    const transport = async () => ({ choices: [] });
    const decide = createModelDecide({ transport, model: 'm' });

    await assert.rejects(
      () => decide({ messages: [{ role: 'user', content: 'x' }], step: 1, tools: [] }),
      /choices/,
    );
  });
});

describe('消息往返', () => {
  test('tool 消息与 assistant.tool_calls 的 id 一一配对', () => {
    const converted = toChatMessages([
      { role: 'system', content: '系统' },
      { role: 'user', content: '任务' },
      { role: 'assistant', content: '', toolCall: { tool: 'queryOrder', input: { orderId: 'A-1' } } },
      { role: 'tool', tool: 'queryOrder', content: '{"ok":true}' },
      { role: 'assistant', content: '再算一下', toolCall: { tool: 'calculateMetric', input: {} } },
      { role: 'tool', tool: 'calculateMetric', content: '{"value":1}' },
    ]);

    assert.equal(converted[2].content, null, '空思考文本应转成 null');
    assert.equal(converted[2].tool_calls[0].id, 'call_1');
    assert.equal(converted[2].tool_calls[0].function.arguments, '{"orderId":"A-1"}');
    assert.equal(converted[3].tool_call_id, 'call_1');
    assert.equal(converted[4].content, '再算一下');
    assert.equal(converted[4].tool_calls[0].id, 'call_2');
    assert.equal(converted[5].tool_call_id, 'call_2');
  });
});

describe('fetch 传输层', () => {
  test('拼出 /chat/completions 地址并带上鉴权头与 JSON body', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(completion({ role: 'assistant', content: 'ok' })),
      };
    };

    const transport = createFetchTransport({
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'sk-test',
      fetchImpl,
    });
    const response = await transport({ model: 'deepseek-chat', messages: [] });

    assert.equal(response.choices[0].message.content, 'ok');
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers.authorization, 'Bearer sk-test');
    assert.equal(calls[0].init.headers['content-type'], 'application/json');
    assert.equal(JSON.parse(calls[0].init.body).model, 'deepseek-chat');
  });

  test('非 2xx 抛错，错误信息包含状态码但不包含密钥', async () => {
    const transport = createFetchTransport({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-secret-value',
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        text: async () => '{"error":"invalid api key"}',
      }),
    });

    await assert.rejects(
      () => transport({ model: 'm', messages: [] }),
      (error) => {
        assert.match(error.message, /HTTP 401/);
        assert.match(error.message, /invalid api key/);
        assert.equal(error.message.includes('sk-secret-value'), false);
        return true;
      },
    );
  });

  test('响应不是合法 JSON 时抛错', async () => {
    const transport = createFetchTransport({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>502</html>' }),
    });

    await assert.rejects(() => transport({ model: 'm', messages: [] }), /不是合法 JSON/);
  });

  test('超时会中止请求并报超时，而不是一直等待', async () => {
    const transport = createFetchTransport({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'k',
      timeoutMs: 20,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    });

    await assert.rejects(() => transport({ model: 'm', messages: [] }), /超时（20ms）/);
  });
});

describe('多步任务：查订单再统计金额', () => {
  test('三轮工具往返后给出最终回答', async () => {
    const transport = scriptedTransport([
      completion(
        {
          role: 'assistant',
          content: '先查订单',
          tool_calls: [toolCall('a1', 'queryOrder', '{"orderId":"A-1001"}')],
        },
        'tool_calls',
      ),
      completion(
        {
          role: 'assistant',
          content: '再统计已支付金额',
          tool_calls: [
            toolCall('a2', 'calculateMetric', '{"metric":"paid_amount","customerId":"C-01"}'),
          ],
        },
        'tool_calls',
      ),
      completion({ role: 'assistant', content: '订单 A-1001 已支付，客户 C-01 累计已支付 1200 元。' }),
    ]);

    const result = await runAgentLoop({
      task: '查一下张伟的订单 A-1001，并统计他的已支付金额',
      tools: createToolRegistry().toAgentTools(),
      decide: createModelDecide({ transport, model: 'deepseek-chat' }),
    });

    assert.equal(result.stopReason, 'completed');
    assert.match(result.answer, /1200 元/);
    assert.equal(result.steps.length, 3);
    assert.deepEqual(
      result.steps.map((step) => step.tool ?? step.status),
      ['queryOrder', 'calculateMetric', 'final'],
    );
    assert.equal(result.steps[0].output.orderId, 'A-1001');
    assert.equal(result.steps[1].output.value, 1200);
    assert.equal(transport.requests.length, 3);

    // 第三轮请求必须把两轮工具结果都回填给模型，且 id 与调用一一对应
    const messages = transport.requests[2].messages;
    const assistantCalls = messages.filter((message) => message.role === 'assistant' && message.tool_calls);
    const toolMessages = messages.filter((message) => message.role === 'tool');
    assert.equal(assistantCalls.length, 2);
    assert.equal(toolMessages.length, 2);
    assert.deepEqual(
      toolMessages.map((message) => message.tool_call_id),
      ['call_1', 'call_2'],
    );
    assert.deepEqual(
      assistantCalls.map((message) => message.tool_calls[0].function.name),
      ['queryOrder', 'calculateMetric'],
    );
    assert.match(toolMessages[0].content, /A-1001/);
    assert.match(toolMessages[1].content, /"value":1200/);
  });

  test('模型调用未注册工具时记录 unknown_tool，仍可继续回答', async () => {
    const transport = scriptedTransport([
      completion(
        { role: 'assistant', tool_calls: [toolCall('a1', 'refundOrder', '{"orderId":"A-1001"}')] },
        'tool_calls',
      ),
      completion({ role: 'assistant', content: '当前不支持退款操作。' }),
    ]);

    const result = await runAgentLoop({
      task: '给 A-1001 退款',
      tools: createToolRegistry().toAgentTools(),
      decide: createModelDecide({ transport, model: 'm' }),
    });

    assert.equal(result.steps[0].status, 'unknown_tool');
    assert.equal(result.stopReason, 'completed');
    assert.match(result.answer, /不支持/);
  });

  test('模型给出非法参数时记录 tool_error，与工具校验口径一致', async () => {
    const transport = scriptedTransport([
      completion(
        { role: 'assistant', tool_calls: [toolCall('a1', 'queryOrder', '{"orderId":1001}')] },
        'tool_calls',
      ),
      completion({ role: 'assistant', content: '订单号需要是字符串，请重新提供。' }),
    ]);

    const result = await runAgentLoop({
      task: '查订单 1001',
      tools: createToolRegistry().toAgentTools(),
      decide: createModelDecide({ transport, model: 'm' }),
    });

    assert.equal(result.steps[0].status, 'tool_error');
    assert.match(result.steps[0].error, /orderId/);
    assert.equal(result.stopReason, 'completed');
  });

  test('模型请求失败时以 model_error 结束，不继续重试', async () => {
    const result = await runAgentLoop({
      task: '查订单',
      tools: createToolRegistry().toAgentTools(),
      decide: createModelDecide({
        transport: async () => {
          throw new Error('上游 502');
        },
        model: 'm',
      }),
    });

    assert.equal(result.stopReason, 'model_error');
    assert.equal(result.answer, null);
    assert.match(result.steps[0].error, /上游 502/);
  });
});
