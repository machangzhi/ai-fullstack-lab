/**
 * 文件作用：LangGraph 三节点工作流离线演示（Week 9 Day 2）。
 * 运行：pnpm --filter @ai-lab/agent demo:langgraph
 *
 * 与 tool-agent-demo 使用同一套脚本化模型响应，便于对照两条执行路径：
 * 手写 Agent Loop 用 while 推进轮次，LangGraph 用节点和条件边推进。
 */

const { createLangGraphWorkflow } = require('../dist/index.js');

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

function scriptedDecide(decisions) {
  let index = 0;
  return async () => {
    const decision = decisions[index];
    index += 1;
    if (!decision) throw new Error('演示决策已用完');
    return decision;
  };
}

function printResult(title, result) {
  console.log(`\n=== ${title} ===`);
  console.log(`停止原因：${result.stopReason}`);
  console.log(`最终回答：${result.answer ?? '(无)'}`);
  console.log('节点轨迹：');
  for (const step of result.steps) {
    console.log(
      `  ${step.node} ${step.status} ${step.tool ?? ''} ` +
        `输入=${JSON.stringify(step.input ?? null)} 耗时=${step.durationMs}ms`,
    );
    if (step.error) console.log(`      错误：${step.error}`);
  }
  console.log('审计记录：');
  for (const entry of result.audit) {
    console.log(
      `  #${entry.id} actor=${entry.actor} tool=${entry.tool} ` +
        `approval=${entry.approval} status=${entry.status}`,
    );
  }
}

async function main() {
  const greeting = createLangGraphWorkflow({
    decide: scriptedDecide([{ type: 'final', answer: '你好，我可以帮你查订单或统计金额。' }]),
  });
  printResult('无需工具：条件边直接跳到总结', await greeting.run({ task: '打个招呼' }));

  const query = createLangGraphWorkflow({
    decide: scriptedDecide([
      { type: 'tool', tool: 'queryOrder', input: { orderId: 'A-1001' } },
      { type: 'final', answer: '订单 A-1001 已支付，客户 C-01 累计已支付 1200 元。' },
    ]),
  });
  printResult(
    '需要工具：意图识别 → 工具执行 → 结果总结',
    await query.run({ task: '查订单 A-1001 并说明支付情况', actor: 'demo-user' }),
  );

  const refund = createLangGraphWorkflow({
    decide: scriptedDecide([
      { type: 'tool', tool: 'refundOrder', input: { orderId: 'A-1001', reason: '重复下单' } },
      { type: 'final', answer: '退款未获批准，需要主管复核。' },
    ]),
    includeWriteTools: true,
    approvalHandler: async () => ({ approved: false, reason: '需要主管复核' }),
  });
  printResult(
    '写工具被拒绝：图继续执行，但工具未执行',
    await refund.run({ task: '给订单 A-1001 退款', actor: 'demo-user' }),
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
