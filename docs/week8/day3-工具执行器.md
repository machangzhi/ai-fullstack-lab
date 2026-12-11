# Week 8 Day 3：工具执行器

> 目标：把「工具能跑」升级为「工具可控」——注册、Zod 校验、执行超时、调用上限与错误隔离，任何一环失败都不能拖垮整轮 Agent。
>
> 结论：注册表是模型与业务系统之间唯一的闸门。校验失败不执行、超时能中断、异常不穿透，轨迹里只留下可直接解释的结构化错误。

## 一、Day 2 留下的四个洞

| 问题 | Day 2 的做法 | 风险 |
| --- | --- | --- |
| 参数校验 | 每个工具手写字符串判断 | 规则分散，数字 / 枚举 / 跨字段约束写不全 |
| 超时 | 无 | 一个慢工具挂住整轮，模型与用户只能干等 |
| 调用次数 | 只有循环层的「相同入参重复」闸门 | 换不同参数反复试探，照样烧成本 |
| 错误 | 工具直接 `throw` | 异常穿透到调用方，审计只能看到一句 message |

Day 3 把这四件事收口到 `ToolRegistry`，工具只负责业务。

## 二、注册契约

```ts
interface ToolDefinition {
  name: string;            // 字母开头，只含字母数字下划线，≤64
  description: string;     // 决定模型选不选它
  permission?: 'read' | 'write';  // 缺省 read
  inputSchema: ZodType;    // 参数唯一事实来源
  timeoutMs?: number;      // 单次超时，缺省 3000ms
  maxCalls?: number;       // 最大执行次数，缺省 5
  run: (input, context) => unknown | Promise<unknown>;
}
```

注册时就校验定义本身：名字合法、描述非空、`run` 是函数、`inputSchema` 能 `safeParse`、不重名。定义错误抛 `AgentError`（`AGENT_INVALID_TOOL` / `AGENT_DUPLICATE_TOOL`），属于编程错误，越早失败越好。

## 三、Zod 参数校验

### 单一事实来源

```ts
export const queryCustomerSchema = z
  .strictObject({
    customerId: z.string().trim().min(1, '不能为空').optional(),
    email: z.string().trim().min(1, '不能为空').optional(),
  })
  .refine((value) => Boolean(value.customerId) !== Boolean(value.email), {
    message: '参数 customerId 与 email 必须且只能提供一个',
    path: [],
  });
```

- `strictObject`：未声明字段直接拒绝，模型臆造参数不会进入业务；
- `.trim()`：转换发生在校验阶段，业务拿到的是干净字符串；
- `.refine`：跨字段约束（二选一）也能表达，不必在业务里补 if；
- `.describe()`：转成 JSON Schema 时保留参数说明，Day 4 直接给模型看。

### 校验失败的下场

`safeParse` 失败就返回 `TOOL_INVALID_INPUT`，附带逐条 `字段: 原因`：

```text
参数校验失败：orderId: Invalid input: expected string, received number
```

业务函数一行都不会执行，也**不消耗调用次数**——模型纠正参数重试不应该被计数惩罚。

### 顺便产出 JSON Schema

```ts
z.toJSONSchema(schema, { io: 'input' })
```

注册表的 `descriptors()` 与 `toAgentTools()` 都会带上 `inputSchema`，Day 4 接入模型原生 Tool Calling 时不用再写一份参数描述。

## 四、执行超时

```text
        ┌────────── run(input) ──────────┐
race ───┤                                ├──▶ 先到者生效
        └──── setTimeout(timeoutMs) ─────┘
                    │ 超时
                    ▼
        controller.abort() + TOOL_TIMEOUT
```

- 用 `Promise.race` 把工具执行和定时器赛跑，超时立即返回，不等工具自己结束；
- 同时 `AbortController.abort()`，把 `signal` 通过 `context` 交给工具，慢工具应监听它尽早释放连接；
- `finally` 里必清 `clearTimeout`：成功路径不清理，进程会被挂起的定时器拖住，测试尤其明显。

超时后业务可能仍在后台跑完，所以写操作必须幂等（Day 6 的重试与恢复会再强调）。

## 五、调用上限

- 默认每个工具最多执行 5 次，可按工具覆盖；
- **只统计真实执行**：参数校验失败、超限拒绝都不计数；
- 超限返回 `TOOL_CALL_LIMIT`，工具不执行；
- 一次新任务开始前调用 `resetCallCounts()`，注册表即可跨任务复用。

计数与循环层闸门互补：循环管「同一入参反复调用」，注册表管「单次调用本身的资源消耗」。

## 六、错误隔离与错误码

`execute()` 永不抛异常，所有结果都是 `ToolExecutionResult`：

| 错误码 | 来源 | 模型应该怎么做 |
| --- | --- | --- |
| `TOOL_INVALID_INPUT` | Zod 校验失败 | 修正参数后重试 |
| `TOOL_NOT_FOUND` | 工具抛 `ToolError` | 核对单号 / 如实回答查无记录 |
| `TOOL_NOT_REGISTERED` | 模型调了不存在的工具 | 换已注册工具 |
| `TOOL_TIMEOUT` | 超过 `timeoutMs` | 换更轻的查询，或告知超时 |
| `TOOL_CALL_LIMIT` | 超过 `maxCalls` | 停止重试，改用已有结果 |
| `TOOL_EXECUTION_ERROR` | 工具抛了非预期异常 | 视为工具故障，转人工或降级 |

与循环对接时，`toAgentTools()` 把「结构化失败」重新抛成异常，让 Day 1 的循环照常记录 `tool_error`——审计口径不变，注册表内部仍是「不抛」的。

## 七、职责边界

| 层 | 管什么 |
| --- | --- |
| `runAgentLoop` | 轮次上限、重复调用、连续失败、消息与轨迹 |
| `ToolRegistry` | 注册合法性、参数校验、单次超时、单工具调用上限、错误归一 |
| 工具自身 | 业务规则（查无记录、指标口径） |

三者互不越界：循环不需要知道 Zod，注册表不需要知道消息流，工具不需要知道超时怎么实现。

## 八、实现位置

| 文件 | 职责 |
| --- | --- |
| [tool-registry.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tool-registry.ts) | 注册、校验、超时、调用上限、错误隔离、`toAgentTools()` |
| [tools/input.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/input.ts) | `parseToolInput()` 与 Zod issue 格式化（替换 Day 2 手写校验） |
| [tools/query-order.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/query-order.ts) | `queryOrderSchema`（strictObject + trim） |
| [tools/query-customer.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/query-customer.ts) | 跨字段 `refine`：编号与邮箱二选一 |
| [tools/calculate-metric.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/calculate-metric.ts) | 指标 Schema + 白名单校验 |
| [tools/registry.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/registry.ts) | `createToolRegistry()`：三个只读工具 + 各自 Schema |
| [tool-registry.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/tool-registry.test.cjs) | 22 项离线用例 |

两种用法：

```ts
// 1. 直接执行，拿结构化结果（推荐给后端 / 审计）
const registry = createToolRegistry();
const result = await registry.execute('queryOrder', { orderId: 'A-1001' });
if (!result.ok) console.log(result.error.code, result.error.message);

// 2. 挂进 Agent Loop，失败自动记为 tool_error
runAgentLoop({ task: '查订单 A-1001', tools: registry.toAgentTools(), decide });
```

## 九、验证

- `packages/agent` 测试 62/62 通过（Day 1 15 + Day 2 25 + 今日 22），新增覆盖：
  - 注册：非法工具名、缺描述 / `run` / Schema、重名、非法默认值；
  - 校验：缺字段、类型错误、空串、非对象、多余字段，且业务逻辑未执行；
  - 校验失败不消耗调用次数；
  - 超时：立即返回 `TOOL_TIMEOUT`、`signal.aborted === true`、成功后不残留定时器；
  - 调用上限与 `resetCallCounts()`；
  - 错误隔离：`ToolError` 保留错误码、普通异常转 `TOOL_EXECUTION_ERROR`、单工具失败不影响其他工具；
  - 集成：描述符带 `inputSchema`、参数错误记 `tool_error`、超时不会挂住循环；
- `lint` 0 error 0 warning，`typecheck`、`build` 通过；
- `@ai-lab/agent` 新增依赖 `zod ^4.6.7`，`pnpm-lock.yaml` 已更新。

## 十、限制与下一步

- 超时只是「不再等待」，并不能真正杀死同步阻塞的工具；业务侧需要支持 `signal` 与幂等；
- 调用计数是进程内内存，重启即清零，多实例之间不共享（需要的话后续换 Redis）；
- 没有并发限流与队列，多个慢工具仍会占满事件循环之外的外部资源；
- `write` 工具目前只是标记，审批与审计在 Day 5 实现；
- 参数错误文案中 Zod 的默认提示仍是英文，字段路径足够定位，暂不做全量本地化。
