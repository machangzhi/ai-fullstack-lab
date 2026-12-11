# Week 8 Day 1：Agent 概念

> 目标：分清 Agent 与 Chain 的差别，并用不到 300 行代码手写一遍 ReAct 循环，把「模型怎么想、工具怎么调、什么时候必须停」变成可测试的代码。
>
> 结论：循环本身不复杂，难的是终止条件与轨迹。先手写，再用框架，才知道框架替我们省了什么、藏了什么。

## 一、Chain 与 Agent 的区别

```text
Chain：固定路径
  question ─▶ retrieve ─▶ prompt ─▶ llm ─▶ answer
  （步骤在代码里写死，模型只负责「生成」）

Agent：路径由模型决定
  question ─▶ 模型决策 ─┬─▶ 调用工具 ─▶ 结果回填 ─┐
                        └─▶ 直接回答 ◀───────────┘
  （跑几轮、调哪个工具、传什么参数，运行时才确定）
```

Week 6 的 RAG 问答是 Chain：无论问题是什么，都必须先检索再生成。
Agent 则把「下一步做什么」交给模型，因此必须具备**能力边界**与**止损机制**，否则就是一个可以无限调用接口的循环。

## 二、ReAct 的最小形态

ReAct = Reasoning + Acting，一轮由三部分组成：

| 阶段 | 产物 | 本项目中的落点 |
| --- | --- | --- |
| Thought | 模型给出的决策与理由 | `AgentDecision.reasoning` |
| Action | 工具名 + 参数 | `AgentDecision.tool` / `input` |
| Observation | 工具返回值或错误 | 回填成 `role: "tool"` 的消息 |

循环继续的条件只有一个：模型还没有给出 `final` 回答。

## 三、终止条件必须由代码保证

只靠 Prompt 写「不要反复调用」是不可靠的。本次实现了三道闸门：

| 机制 | 默认值 | 触发后 | 为什么需要 |
| --- | --- | --- | --- |
| `maxSteps` | 6（1~20） | `stopReason: max_steps` | 模型可能一直在「再查一次」 |
| `maxRepeatedCalls` | 2 | `stopReason: no_progress` | 同名工具 + 相同入参反复出现，说明模型原地打转 |
| `maxConsecutiveFailures` | 3 | `stopReason: tool_failure` | 工具不可用或参数永远不对，继续重试只会烧 Token |

补充约定：

- 工具失败**不抛异常**，而是把 `{ error }` 作为观察结果回填，让模型有机会换工具或如实告知；
- 成功调用会把连续失败计数清零，避免「两次失败 + 一次成功」被误判为故障；
- 只有调用方参数写错（空 task、非法 `maxSteps`、重名工具）才抛 `AgentError`，属于编程错误，不该被循环吞掉。

## 四、执行轨迹

每一轮都会写入一条 `AgentStep`，字段与落库需求对齐：

```json
{
  "index": 1,
  "decision": "tool",
  "status": "tool_ok",
  "reasoning": "先查订单",
  "tool": "queryOrder",
  "input": { "orderId": "A-1" },
  "output": { "status": "已发货" },
  "durationMs": 3
}
```

`status` 取值：`tool_ok` / `tool_error` / `unknown_tool` / `skipped`（判定无进展而跳过）/ `final` / `model_error`。

轨迹与消息流是两份数据：消息流给模型看（受上下文长度限制），轨迹给人和审计看（可以全量保留）。Day 5 的审计日志直接复用这份结构。

## 五、消息流

```text
system  ──▶ 角色与边界
user    ──▶ 任务
assistant ─▶ 工具调用意图（附 toolCall）
tool    ──▶ 工具结果 / 错误
assistant ─▶ 最终回答
```

决策函数拿到的是消息快照（浅拷贝），不是循环内部的同一个数组引用——否则异步决策期间的历史会被后续轮次悄悄改写。

## 六、为什么先不用 LangChain

Day 3 要写的 `ToolRegistry`（注册、Zod 校验、超时、错误隔离）、Day 4 的模型原生 Tool Calling、Day 5 的人工确认，都需要一个**自己能完全控制**的循环作为参照实现：

- 框架报错时，能判断是 Prompt 问题、工具问题，还是框架的路由问题；
- 框架不支持的边界（例如「同一入参最多两次」）可以自己补；
- 评测时可以只替换 `decide` 函数，循环行为保持不变。

## 七、实现位置

| 文件 | 职责 |
| --- | --- |
| [types.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/types.ts) | 决策、工具、消息、轨迹、终止原因的类型契约 |
| [agent-loop.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/agent-loop.ts) | ReAct 循环、三道终止闸门、轨迹记录 |
| [errors.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/errors.ts) | `AgentError` 与错误码 |
| [agent-loop.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/agent-loop.test.cjs) | 15 项离线用例 |

决策函数通过 `decide` 注入，因此今天的测试完全不联网：

```ts
const result = await runAgentLoop({
  task: '查一下订单 A-1 的状态',
  tools: [queryOrderTool],
  decide,          // Day 1 用脚本模拟，Day 4 换成真实模型
  maxSteps: 6,
});
```

## 八、验证

- `packages/agent` 测试 15/15 通过，覆盖：
  - 单步 / 多步工具调用与消息顺序；
  - 第二轮决策能读到上一轮的观察结果；
  - 未知工具、工具抛错、连续失败停止、失败计数重置；
  - 重复调用判定无进展（第三次不再执行工具）；
  - 达到最大步数、模型决策抛错；
  - 空 task、非法 `maxSteps`、工具重名；
- `lint` 0 error，`typecheck`、`build` 通过；
- 根目录 `pnpm-lock.yaml` 已纳入新包 `@ai-lab/agent`。

## 九、限制与下一步

- Day 1 的工具**没有参数校验**：模型传 `{ "orderId": 123 }` 也会被执行，Day 3 用 Zod 补上；
- 没有单次工具超时，慢工具会拖住整轮，Day 3 处理；
- 没有并发限制与重试，Day 6 的可靠性再统一收敛；
- `decide` 目前是纯函数注入，Day 4 接入模型原生 Tool Calling 后，消息流里要使用真正的 `tool_calls` 结构；
- 轨迹只存在内存，落库与查询接口在 Day 5 / Day 6 完成。
