# Week 8 Day 6：Tool Agent v1 周验收

> 目标：把前五天的循环、工具、模型协议、审批和审计收成一个可运行入口，并从用户任务出发验收工具选择、参数安全与循环终止。
>
> 结论：Tool Agent v1 已交付；12 项端到端验收场景通过，离线演示可完整展示多步调用、退款拒绝与退款获批。

## 一、交付内容

```text
用户任务
   ↓
createToolAgent.run({ task, actor })
   ↓
模型原生 Tool Calling（createModelDecide）
   ↓
Agent Loop（最大步数 / 重复调用 / 连续失败）
   ↓
ToolRegistry（白名单 / Zod / 超时 / 次数限制）
   ↓
只读直接执行；写操作先人工确认
   ↓
AgentRunResult + 执行轨迹 + 本次审计
```

统一入口避免调用方漏接安全层：模型始终只看到注册表白名单，写操作只能经过注册表的审批闸门，运行结束同时返回轨迹和审计。

## 二、统一入口

```ts
const agent = createToolAgent({
  model,
  transport,                 // 真实模型用 createFetchTransport()
  includeWriteTools: true,   // 显式开放退款工具
  approvalHandler,           // 写工具确认渠道
});

const result = await agent.run({
  task: '查询订单 A-1001',
  actor: currentUser.id,     // 由服务端身份传入，模型不能伪造
});
```

返回结果在原有 `AgentRunResult` 上增加：

| 字段 | 用途 |
| --- | --- |
| `answer` / `stopReason` | 最终回答与终止原因 |
| `steps` | 每轮决策、工具入参、输出、错误、耗时 |
| `messages` | 完整消息上下文，可回放模型请求 |
| `actor` | 本次运行的实际操作者 |
| `audit` | **本次新增**审计，不包含同一注册表此前的记录 |

## 三、验收矩阵

| 验收项 | 场景 | 通过条件 |
| --- | --- | --- |
| 工具选择 | 订单任务 | 只调用 `queryOrder`，返回订单 A-1001 |
| 工具选择 | 客户邮箱任务 | 只调用 `queryCustomer` |
| 多步执行 | 查订单再统计金额 | `queryOrder → calculateMetric → final`，金额 1200 |
| 参数安全 | 数字类型订单号 | Zod 拒绝、工具不执行、无执行审计 |
| 工具白名单 | 模型请求 `deleteAllOrders` | `unknown_tool`，不存在任意函数执行入口 |
| 人工确认 | 退款被拒绝 | 工具不执行，审计含操作者、参数、拒绝原因 |
| 人工确认 | 退款获批 | 返回 `refunded`，轨迹与审计状态一致 |
| 循环终止 | 重复相同调用 | 第三次不执行，以 `no_progress` 结束 |
| 循环终止 | 持续要求工具调用 | 到达 `maxSteps` 后安全结束 |
| 模型异常 | 上游不可用 | 以 `model_error` 结束，不无限重试 |
| 轨迹与审计 | 同一 Agent 连续运行 | 每次只返回新增审计，输入输出与耗时完整 |
| 可扩展性 | 注入自定义注册表 | 复用调用方注册的工具与配置 |

详细断言见 [acceptance.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/acceptance.test.cjs)。

## 四、离线演示

```bash
pnpm --filter @ai-lab/agent demo
```

演示不访问网络，使用脚本化模型响应走完整的 Tool Calling 协议，包含三个场景：

1. **多步只读任务**：查订单 A-1001，再统计客户 C-01 已支付金额，最终回答 1200 元；
2. **退款被拒绝**：`refundOrder` 不执行，轨迹记 `tool_error`，审计记 `rejected`；
3. **退款获批**：人工确认后执行，返回退款结果，审计记 `approved / executed`。

演示脚本位于 [tool-agent-demo.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/examples/tool-agent-demo.cjs)。接真实模型时只需替换传输层，业务工具、审批和轨迹代码不变。

## 五、实现位置

| 文件 | 职责 |
| --- | --- |
| [tool-agent.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tool-agent.ts) | `createToolAgent()` 统一组合模型、循环、注册表、审批与审计 |
| [acceptance.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/acceptance.test.cjs) | 12 项端到端验收场景 |
| [tool-agent-demo.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/examples/tool-agent-demo.cjs) | 可重复运行的离线验收演示 |
| [index.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/index.ts) | 导出 Tool Agent 公共 API |
| [README.md](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/README.md) | 使用方式与验收清单 |

## 六、验证结果

- `packages/agent` 测试 **108/108** 通过（Day 1~5 共 96 + 今日 12）；
- `pnpm --filter @ai-lab/agent demo` 三个场景均按预期结束，轨迹与审计完整；
- `lint` 0 error 0 warning；
- `pnpm -r typecheck`、`pnpm -r build` 全通过；根 lint 0 error。

## 七、验收边界

- 今日的「工具选择准确性」验证的是：给定模型 Tool Calling 响应后，系统是否准确路由并安全执行；**不等于真实模型在开放任务上的选择准确率**。后者需要真实模型任务集评测，保留在后续 30 条任务评估中。
- 订单、客户、指标与退款均为模拟数据/动作，没有连接生产业务系统。
- 审计仍在内存中；持久化、中断恢复、Checkpoint 留到后续周次。
- 同一 Agent 的多次运行按顺序验收；共享注册表的并发运行需要按请求拆分审计上下文。
