# packages/agent

Tool Agent v1 同时提供手写、LangChain.js 与 LangGraph.js 三种实现：模型 Tool Calling、工具注册与校验、多步循环、人工确认和执行审计。

## 运行验收演示

```bash
pnpm --filter @ai-lab/agent demo
```

演示全程离线，依次执行「查订单再统计金额」「退款被拒绝」「退款获批」三个场景，并打印每步轨迹与审计。接入真实模型时，将 `transport` 替换为 `createFetchTransport()` 即可。

```ts
const agent = createToolAgent({ model, transport, includeWriteTools: true, approvalHandler });
const result = await agent.run({ task: '查询订单 A-1001', actor: currentUser.id });
// result.answer / result.steps / result.audit / result.stopReason
```

### LangChain.js 对照实现

```ts
const model = new TransportChatModel({ model: modelName, transport });
const agent = createLangChainToolAgent({ model, includeWriteTools: true, approvalHandler });
const result = await agent.run({ task: '查询订单 A-1001', actor: currentUser.id });
```

LangChain 版使用 `BaseChatModel`、`StructuredTool`、`ChatPromptTemplate`、`Runnable` 和 `JsonOutputParser`；返回值与手写版一致。安全边界仍由同一个 ToolRegistry 提供，不会因更换框架而绕过审批。

### LangGraph.js 三节点工作流

```bash
pnpm --filter @ai-lab/agent demo:langgraph
```

```ts
const workflow = createLangGraphWorkflow({
  decide: createModelDecide({ transport, model }),
  includeWriteTools: true,
  approvalHandler,
});
const result = await workflow.run({ task: '查订单 A-1001', actor: currentUser.id });
// result.answer / result.steps（按节点记录）/ result.audit
```

图结构为 `START → recognizeIntent →（条件边）→ executeTool → summarize → END`；无需工具时条件边直接跳到 `summarize`。节点只返回状态增量，工具校验、审批与审计仍由 ToolRegistry 负责。Day 2 为单轮执行，工具调用循环与最大步数在 Day 3 引入。

## 职责

- 工作流编排：State、Node、Edge、Conditional Edge、START/END
- 工具调用循环：最大迭代次数、失败分支、收尾节点
- 状态持久化：按 `thread_id` 保存 Checkpoint，支持中断恢复
- Human-in-the-loop：高风险工具的人工审批与恢复执行
- 记忆：会话内短期上下文、必要的长期记忆
- 可观测性：执行轨迹、每步输入输出、耗时与 token
- 可靠性：超时、重试、幂等、降级与评估用例

## 规划节点（示意）

```text
意图识别 → 工具选择 → 工具执行 → 结果校验 → 结果总结
                          ↘ 需审批 → 人工确认 ↗
```

## 约定

- 所有循环必须有最大步数，避免无限调用。
- 高风险工具（写操作、外部副作用）默认走审批，不自动执行。
- 执行轨迹需可落库，便于复盘与线上问题定位。

## 开发任务清单

- [x] 手写简化 Agent Loop（记录每轮决策、工具入参与结果），作为对照实现
- [x] ToolRegistry：注册、Zod 参数校验、执行超时、最大调用次数、错误隔离
- [x] 只读业务工具：queryOrder、queryCustomer、calculateMetric（模拟数据）
- [x] 模型原生 Tool Calling：决策适配器 + fetch 传输层，完成「查订单再统计金额」多步任务
- [x] Tool Agent v1：统一入口、离线演示与 12 项端到端验收场景
- [x] LangChain.js 对照实现：ChatModel、Tool、Prompt、Runnable、输出解析，与手写版轨迹一致
- [x] LangGraph 基础：State、Node、Edge、Conditional Edge、START/END 三节点图（Day 2，单轮）
- [ ] LangGraph 工作流：意图识别 → 工具执行 → 结果总结，含条件路由与循环终止
- [ ] Checkpoint：按 `thread_id` 持久化，支持中断后恢复
- [x] HITL：高风险工具 `interrupt` 审批，未批准不执行并记录审计
- [x] 审计：操作者、参数、审批结果、执行状态全量留痕
- [ ] 记忆：会话摘要；仅保存明确允许的偏好，不无差别写入长期记忆
- [ ] 可靠性：工具超时/数据库失败的有限重试、失败节点恢复、人工接管
- [ ] 评估：30 条任务集，记录成功率、工具选择准确率、耗时、成本

## 验收标准

- [x] 所有循环有最大迭代次数与超时，超限可安全结束并返回原因
- [x] 工具参数校验失败时不执行工具，返回结构化错误
- [x] 高风险工具未审批绝不执行，审计中包含操作者与参数
- [ ] 中断后可恢复执行，状态正确且会话相互隔离
- [x] 执行轨迹可查：节点、输入、输出、耗时、错误
- [ ] 30 条任务评测有指标记录，并能定位失败类型
- [x] 计划步骤经 Schema 与工具白名单校验后才执行
