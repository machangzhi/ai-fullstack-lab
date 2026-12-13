/**
 * 文件作用：Tool Agent v1 离线演示（Week 8 Day 6）。
 * 运行：pnpm --filter @ai-lab/agent demo
 *
 * 用脚本化模型响应演示真实 Tool Calling 的消息协议，不访问网络；
 * 如需接入真实模型，只需把 transport 换成 createFetchTransport()。
 */

const { createToolAgent } = require('../dist/index.js');

function completion(message, finishReason = 'stop') {
  return { model: 'offline-demo', choices: [{ message, finish_reason: finishReason }] };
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
  let index = 0;
  return async () => {
    const response = responses[index];
    index += 1;
    if (!response) throw new Error('演示响应已用完');
    return response;
  };
}

async function runScenario(title, task, responses, options = {}) {
  const agent = createToolAgent({
    model: 'offline-demo',
    transport: scriptedTransport(responses),
    ...options,
  });
  const result = await agent.run({ task, actor: options.actor ?? 'demo-user' });

  console.log(`\n=== ${title} ===`);
  console.log(`停止原因：${result.stopReason}`);
  console.log(`最终回答：${result.answer ?? '(无)'}`);
  console.log('执行轨迹：');
  for (const step of result.steps) {
    console.log(
      `  #${step.index} ${step.status} ${step.tool ?? ''} ` +
        `输入=${JSON.stringify(step.input ?? null)} 耗时=${step.durationMs}ms`,
    );
    if (step.error) console.log(`      错误：${step.error}`);
  }
  console.log('审计记录：');
  for (const entry of result.audit) {
    console.log(
      `  #${entry.id} actor=${entry.actor} tool=${entry.tool} ` +
        `approval=${entry.approval} status=${entry.status} input=${JSON.stringify(entry.input)}`,
    );
  }
}

async function main() {
  await runScenario('多步只读任务：查订单再统计金额', '查订单 A-1001，并统计客户已支付金额', [
    call('c1', 'queryOrder', '{"orderId":"A-1001"}'),
    call('c2', 'calculateMetric', '{"metric":"paid_amount","customerId":"C-01"}'),
    answer('订单 A-1001 已支付，客户 C-01 累计已支付 1200 元。'),
  ]);

  await runScenario(
    '危险操作：退款被拒绝',
    '给订单 A-1001 退款',
    [
      call('c1', 'refundOrder', '{"orderId":"A-1001","reason":"重复下单"}'),
      answer('退款未获批准，需要主管复核。'),
    ],
    {
      includeWriteTools: true,
      approvalHandler: async () => ({ approved: false, reason: '需要主管复核' }),
    },
  );

  await runScenario(
    '危险操作：退款获批',
    '给订单 A-1001 退款',
    [
      call('c1', 'refundOrder', '{"orderId":"A-1001","reason":"重复下单"}'),
      answer('订单 A-1001 已退款 1200 元。'),
    ],
    {
      includeWriteTools: true,
      actor: 'demo-operator',
      approvalHandler: async (request) => {
        console.log(`人工确认：${request.actor} 申请 ${request.tool}，参数已展示`);
        return { approved: true };
      },
    },
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
