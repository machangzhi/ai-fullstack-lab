# Week 9 Day 2：LangGraph 基础

> 目标：用 LangGraph.js 的 State、Node、Edge、Conditional Edge、START/END，搭出「意图识别 → 工具执行 → 结果总结」三节点图。
>
> 结论：`createLangGraphWorkflow()` 用条件边决定是否执行工具；无需工具时直接进入总结，不浪费第二次模型调用。10 项离线用例通过，工具校验、审批、审计行为与 Week 8 一致。

## 一、参考实现与选型

开发前检索 GitHub，采用官方 [langchain-ai/langgraphjs](https://github.com/langchain-ai/langgraphjs)：

- 3,457 stars；
- 最近更新：2026-12-10；
- 建议：**直接使用官方 StateGraph，不手写调度器**。

项目已装 `@langchain/langgraph@1.8.0`，与 `@langchain/core@1.5.2`、`zod@4.6.7` 的 peer 依赖范围匹配。
今天只引入核心图能力：`StateGraph`、`Annotation`、`START`、`END`、`addConditionalEdges`；不引入 checkpoint（Day 4）和 interrupt（Day 5）。

## 二、五个概念落到本项目

| 概念 | 在本项目中的位置 | 说明 |
| --- | --- | --- |
| State | `WorkflowState`（`langgraph/state.ts`） | 图上唯一共享数据：task、intent、toolResult、steps、answer 等 |
| Node | `recognizeIntent` / `executeTool` / `summarize` | 每个节点只返回要更新的字段，不碰完整状态 |
| Edge | `executeTool → summarize → END` | 固定顺序用普通边 |
| Conditional Edge | `routeAfterIntent()` | 只读 `state.intent`，返回下一节点名或 `END` |
| START / END | 入口与终止 | 显式声明，编译期即可校验节点可达性 |

关键约束：**节点名不能与状态字段同名**。最初把节点命名为 `intent`，LangGraph 在 `addNode` 时直接报错 `intent is already being used as a state attribute`，因此改为 `recognizeIntent`。这是图框架与普通函数最直观的差异之一。

## 三、图结构

```text
START
  ↓
recognizeIntent ──── 需要工具 ────→ executeTool ──→ summarize ──→ END
      │                                                  ↑
      ├──────────── 无需工具 ────────────────────────────┘
      │
      └──────────── 模型异常 ────────────────────────────→ END
```

- **recognizeIntent**：调用决策函数（原生 `createModelDecide` 或 LangChain 决策链均可），把结果写入 `intent`。
- **executeTool**：直接调用 `ToolRegistry.execute()`，拿到结构化结果；不抛异常。
- **summarize**：工具路径把 observation 回填给模型生成最终回答；无工具路径直接复用意图节点的回答，少一次模型调用。
- **routeAfterIntent**：条件边只做判断，不执行工具——这是和手写循环里「边思考边执行」最大的结构差异。

## 四、状态增量而不是整份状态

节点返回的是局部更新：

```ts
// 意图识别节点
return { intent: decision, steps: [step] };

// 工具执行节点
return { toolResult: { ok, output, error, errorCode }, steps: [step] };
```

`steps` 用拼接 reducer 合并，节点只追加自己的一条轨迹：

```ts
steps: Annotation<WorkflowStep[]>({
  reducer: (current, next) => [...current, ...next],
  default: () => [],
}),
```

这样轨迹天然按节点执行顺序排列，不需要在每个节点里手写 `[...state.steps, step]`。

## 五、安全边界没有因为换框架而消失

| 风险 | 处理 |
| --- | --- |
| 参数非法 | `ToolRegistry.execute()` 用 Zod 校验，返回 `TOOL_INVALID_INPUT`，工具不执行 |
| 未注册工具 | 返回 `TOOL_NOT_REGISTERED`，不进入业务代码 |
| 写操作 | 仍走审批；未批准返回 `TOOL_NOT_APPROVED`，审计记录 `rejected` |
| 超时 / 次数限制 | 仍由注册表统一控制 |
| 模型异常 | 意图识别节点捕获后写入 `error`，条件边直接结束，`stopReason = model_error` |

图只负责「谁下一个执行」，不接管校验与审批。

## 六、使用方式

```ts
const workflow = createLangGraphWorkflow({
  decide: createModelDecide({ transport, model }),
  includeWriteTools: true,
  approvalHandler,
});

const result = await workflow.run({
  task: '查订单 A-1001 并说明支付情况',
  actor: currentUser.id,
});
// result.answer / result.intent / result.toolResult / result.steps / result.audit
```

`decide` 是注入点：可以换成 Day 1 的 LangChain 决策链，图的其他部分不用改。

## 七、实现位置

| 文件 | 职责 |
| --- | --- |
| [state.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/langgraph/state.ts) | State 定义、轨迹与结果类型 |
| [workflow.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/langgraph/workflow.ts) | 三个节点、条件边、编译与运行入口 |
| [langgraph-workflow.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/langgraph-workflow.test.cjs) | 10 项离线用例 |
| [langgraph-workflow-demo.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/examples/langgraph-workflow-demo.cjs) | 三场景离线演示 |

## 八、验证

新增 10 项离线用例：

- 无需工具时条件边直达总结，且不产生第二次模型调用；
- 需要工具时节点顺序为 `recognizeIntent → executeTool → summarize`；
- 参数错误、未注册工具、写工具拒绝与获批；
- 意图识别异常时提前结束，不进入总结节点；
- 空任务在进入图之前被拒绝；
- 同一工作流多次运行时调用计数重置、审计只返回本次新增；
- 原生 `createModelDecide` 驱动的完整两轮请求（含工具列表差异）。

## 九、边界与 Day 3 衔接

- 今天**不循环**：一次运行最多执行一个工具，工具调用轮次和最大步数留到 Day 3。
- 今天**不持久化**：没有 checkpointer 和 `thread_id`，留到 Day 4。
- 总结阶段不向模型提供工具，避免出现「总结时又调工具」的分支；Day 3 会用条件边把这条路径变成合法循环。
- 测试验证图结构与安全边界，不代表真实模型的意图识别准确率。
