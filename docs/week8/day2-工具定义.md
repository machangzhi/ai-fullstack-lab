# Week 8 Day 2：工具定义

> 目标：为 Agent 设计三个只读业务工具，把「名称、描述、参数、权限、返回值、错误语义」当成接口契约写清楚，而不是随手包一个函数。
>
> 结论：工具是模型能触碰业务的唯一通道。描述决定模型选不选它，校验决定脏参数能不能进来，错误码决定模型能否自我纠正。

## 一、工具设计的六个要素

| 要素 | 要回答的问题 | 本项目落点 |
| --- | --- | --- |
| 名称 | 模型怎么在多个工具中区分它 | `name`，动词 + 名词，如 `queryOrder` |
| 描述 | 什么时候该用、什么时候不该用 | `description`，写清返回什么、是否只读 |
| 参数 | 需要哪些输入、类型与是否必填 | Zod `inputSchema`（Day 3 起）+ 运行时校验 |
| 权限 | 有没有副作用、是否要审批 | `permission: 'read' \| 'write'` |
| 返回值 | 成功时给模型什么结构 | 结构化对象，可直接序列化进上下文 |
| 错误 | 失败时模型能怎么补救 | `ToolError`，稳定错误码 + 可读 message |

描述是给模型看的 Prompt，不是给同事看的注释——它直接决定工具选择准确率。

## 二、三个只读工具

| 工具 | 入参 | 返回 | 典型错误 |
| --- | --- | --- | --- |
| `queryOrder` | `orderId`（必填） | 订单号、客户、状态、金额、商品明细 | 订单不存在 |
| `queryCustomer` | `customerId` 或 `email`（二选一） | 客户编号、姓名、等级、区域 | 客户不存在 / 两个都传 |
| `calculateMetric` | `metric`（必填）、`customerId`（可选过滤） | 指标值、单位、参与计算的订单数、过滤条件 | 指标不在白名单 / 客户不存在 |

`calculateMetric` 只接受白名单指标，不接受任何表达式或 SQL：

| 指标 | 含义 | 口径 |
| --- | --- | --- |
| `paid_amount` | 已支付金额合计 | 状态为 `paid` / `shipped` / `completed` |
| `order_count` | 订单总数 | 全部状态，含 `cancelled` |
| `average_order_amount` | 已支付订单平均金额 | 同上，保留两位小数 |

口径写进文档和描述，而不是留在代码里：同一条「本月销售多少」的问题，口径不同答案就不同。

## 三、只读优先

三个工具都标记 `permission: 'read'`：

- 描述里明确写「只读，不会修改订单」，让模型知道调用没有副作用；
- 工具描述随消息一起下发，Day 5 的审批流按 `permission` 分流：只读直接放行，写操作必须人工确认；
- `queryOrder` / `queryCustomer` 返回数据副本，调用方（包括模型产生的后续逻辑）改返回值不会污染模拟数据。

## 四、参数校验先于业务逻辑

模型传入的参数属于不可信输入，校验顺序固定为三步：

```text
入参是对象？ → 字段都在白名单内？ → 类型与非空正确？
      ↓ 否            ↓ 否                  ↓ 否
            抛 TOOL_INVALID_INPUT，业务逻辑完全不执行
```

校验通过后才查数据，再把「查不到」和「参数错」分成两个错误码，模型才能判断该换参数还是换工具。

Day 3 会用 Zod 重写这层校验，但入口与错误语义不变，因此今天的测试可以继续用：

```ts
queryOrder({ orderId: 1001 });
// ToolError: 参数 orderId 必须是非空字符串 (TOOL_INVALID_INPUT)
```

## 五、错误语义

| 错误码 | 触发场景 | 回填给模型后应发生什么 |
| --- | --- | --- |
| `TOOL_INVALID_INPUT` | 入参不是对象、缺少必填字段、类型错误、出现未声明字段、指标不在白名单 | 修正参数后重试，或向用户说明 |
| `TOOL_NOT_FOUND` | 参数合法但订单 / 客户不存在 | 核对单号，或如实回答查无此单 |
| `unknown_tool`（循环层） | 模型调用了未注册的工具 | 换一个已注册的工具 |

错误信息只描述「哪个字段、什么问题」，不回显内部实现（SQL、堆栈、数据表结构）。

## 六、返回值设计

- **结构化对象**，不是自然语言：模型可以稳定读取字段，也便于评测断言；
- **带 `sampleSize` 与 `filters`**：`value: 0` 到底是没数据还是真的为 0，一眼可辨；
- 金额统一保留两位小数，避免浮点尾差进入上下文；
- 只返回业务需要的字段，不把整行数据库记录丢给模型（既省 Token，也少泄露）。

## 七、实现位置

| 文件 | 职责 |
| --- | --- |
| [types.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/types.ts) | `ToolPermission`，工具声明带权限与 `inputSchema` |
| [errors.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/errors.ts) | `ToolError` 与 `TOOL_INVALID_INPUT` / `TOOL_NOT_FOUND` |
| [data.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/data.ts) | 5 条订单、3 个客户的模拟数据 |
| [input.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/input.ts) | 对象校验、字段白名单、字符串读取 |
| [query-order.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/query-order.ts) | 订单查询工具 |
| [query-customer.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/query-customer.ts) | 客户查询工具 |
| [calculate-metric.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/calculate-metric.ts) | 指标白名单与计算 |
| [tools/index.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/index.ts) | `readOnlyTools` 工具集出口 |
| [tools.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/tools.test.cjs) | 25 项离线用例 |

工具可以直接挂进 Day 1 的循环：

```ts
const result = await runAgentLoop({
  task: '查一下张伟的订单 A-1001，并统计他的已支付金额',
  tools: [...readOnlyTools],
  decide,
});
```

## 八、验证

- `packages/agent` 测试 40/40 通过（Day 1 的 15 项 + 今日 25 项），新增覆盖：
  - 工具元数据：名称、描述、`permission`、必填参数；
  - 参数错误：非对象、缺字段、类型错误、空字符串、未声明字段；
  - 查无记录：订单、客户、指标过滤客户三种 `TOOL_NOT_FOUND`；
  - 计算口径：全量 17860.5 元、按客户过滤排除已取消订单、订单总数、平均金额；
  - 只读性：返回副本，执行后模拟数据序列化结果不变；
  - 集成：多步任务（查订单 → 算指标 → 回答）与参数错误回填后模型自我纠正；
- `lint` 0 error 0 warning，`typecheck`、`build` 通过。

## 九、限制与下一步

- 手写校验只覆盖字符串与对象，数字 / 布尔 / 枚举留给 Day 3 的 Zod；
- 没有单次超时与调用次数上限：循环层有重复调用闸门，但工具级超时在 Day 3 补；
- 数据在内存且量小，不涉及分页与索引；
- `queryCustomer` 不校验邮箱格式，非法格式与查无此人同样返回 `TOOL_NOT_FOUND`；
- `calculateMetric` 只支持白名单指标，暂不支持时间范围过滤。
