# Week 8 Day 5：安全与人工确认

> 目标：让 Agent 能执行危险操作，但**永远不能自己决定执行**——最小权限、只读优先、写操作必须人工确认，且全过程可审计。
>
> 结论：安全不能靠 Prompt 里的「请不要随便退款」。真正的边界在代码：默认拒绝、审批先于执行、拒绝也留痕。

## 一、只读优先与最小权限

| 工具 | 权限 | 说明 |
| --- | --- | --- |
| `queryOrder` / `queryCustomer` / `calculateMetric` | `read` | 无副作用，直接执行 |
| `refundOrder` | `write` | 产生资金变动，执行前必须人工确认 |

两条默认规则：

1. 不写 `permission` 的工具按 `read` 处理，但注册表**默认只注册只读工具**，写工具需要显式开启（`includeWriteTools`）；
2. 注册了写工具却没提供审批函数时，执行结果是 `TOOL_APPROVAL_REQUIRED`，**不会执行**（fail closed）。

## 二、审批契约

```ts
interface ApprovalRequest {
  actor: string;          // 发起人，来自调用方身份，模型无权指定
  tool: string;
  description: string;    // 给审批人看的说明
  permission: 'write';
  input: unknown;         // 已通过 Zod 校验的参数
}

type ApprovalHandler = (request: ApprovalRequest) => Promise<{ approved: boolean; reason?: string }>;
```

- 审批函数由调用方注入：终端确认、前端弹窗、企业 IM 卡片都可以；
- 返回结构而不是布尔，拒绝原因会同时写进审计和回填给模型的错误信息；
- 审批函数本身抛错（通道故障）时同样拒绝，不存在「确认不了就先执行」。

## 三、审批发生在哪一步

```text
参数校验 → 调用次数 → [write?] 审批 → 执行 → 审计
                │          │
                │          ├─ 无审批函数  → TOOL_APPROVAL_REQUIRED（不执行）
                │          ├─ 审批抛错    → TOOL_APPROVAL_ERROR（不执行）
                │          └─ 未批准      → TOOL_NOT_APPROVED（不执行）
                └─ 超限 → TOOL_CALL_LIMIT
```

关键顺序：

- 校验失败不进入审批，避免把脏参数展示给审批人；
- **拒绝不消耗调用次数**，模型修正后重新申请不会被配额误伤；
- 只有真正获批才开始计时与执行。

## 四、退款工具

```ts
refundOrder({ orderId: 'A-1001', reason: '重复下单' })
// → { orderId, amount: 1200, currency: 'CNY', status: 'refunded', reason, refundedAt }
```

- 仅 `paid` / `shipped` / `completed` 可退款，已取消或待支付返回 `TOOL_INVALID_INPUT`；
- 查无订单返回 `TOOL_NOT_FOUND`；
- 今日的退款是模拟实现，不修改内存数据，保证测试可重复；真实退款应由业务服务落库并保证幂等。

## 五、审计日志

每次工具调用都会写入一条记录（只读工具也记，只是审批字段为 `not_required`）：

| 字段 | 含义 |
| --- | --- |
| `id` / `timestamp` | 自增序号与 ISO 时间 |
| `actor` | 操作者，来自调用方身份 |
| `tool` / `permission` | 工具名与权限级别 |
| `input` | **校验后**的参数（已 trim） |
| `approval` | `approved` / `rejected` / `not_required` / `missing` / `error` |
| `status` | `executed` / `rejected` / `blocked` / `failed` |
| `error` / `durationMs` | 失败原因与耗时 |

约定：

- 只记录业务参数，不记录密钥、堆栈、内部地址；
- `AuditLog.list()` 返回副本，调用方无法篡改历史；
- 多个注册表可以共享同一个 `AuditLog`，便于按请求或按用户汇总。

## 六、与 Agent Loop 集成

```ts
const registry = createToolRegistry({
  includeWriteTools: true,
  approvalHandler: async (request) => confirmInConsole(request),
});

await runAgentLoop({
  task: '给订单 A-1004 退款',
  tools: registry.toAgentTools({ actor: 'user-42' }),
  decide: createModelDecide({ transport, model }),
});
```

- 拒绝时 `toAgentTools()` 抛出 `ToolExecutionError`，循环记录 `tool_error`，模型据此如实告知用户；
- 轨迹（AgentStep）给调试看，审计（AuditEntry）给合规看：前者含模型推理，后者只含事实；
- `actor` 一路从调用方传到审计，模型无法伪造。

## 七、错误码

| 错误码 | 含义 | 工具是否执行 |
| --- | --- | --- |
| `TOOL_APPROVAL_REQUIRED` | 写操作但没有审批通道 | 否 |
| `TOOL_NOT_APPROVED` | 审批人拒绝 | 否 |
| `TOOL_APPROVAL_ERROR` | 审批通道异常 | 否 |
| `TOOL_NOT_FOUND` / `TOOL_INVALID_INPUT` | 业务校验失败（批准后） | 已进入执行，审计记 `failed` |

## 八、实现位置

| 文件 | 职责 |
| --- | --- |
| [approval.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/approval.ts) | 审批请求、结果与处理函数类型 |
| [audit.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/audit.ts) | `AuditLog` 与审计条目结构 |
| [tool-registry.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tool-registry.ts) | 审批闸门、默认拒绝、审计写入、`toAgentTools({ actor })` |
| [tools/refund-order.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/refund-order.ts) | 模拟退款工具（`permission: 'write'`） |
| [tools/registry.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tools/registry.ts) | `includeWriteTools` 开关 |
| [approval.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/approval.test.cjs) | 16 项离线用例 |

## 九、验证

- `packages/agent` 测试 96/96 通过（Day 1~4 共 80 + 今日 16），新增覆盖：
  - 默认注册表不含写工具，开启后描述符为 `write`；
  - 无审批函数 → `TOOL_APPROVAL_REQUIRED`，不执行；
  - 审批请求包含操作者、参数、描述；通过后执行并留痕；
  - 拒绝 → `TOOL_NOT_APPROVED`，工具不执行，拒绝原因进审计；
  - 审批函数抛错 → `TOOL_APPROVAL_ERROR`，仍不执行；
  - 拒绝不消耗调用次数，获批后仍可执行；
  - 只读工具不触发审批，审计为 `not_required`；
  - 审计保存校验后参数、id 递增、`list()` 返回副本、支持共享 `AuditLog`；
  - 循环集成：拒绝记 `tool_error`，获批记 `tool_ok`，`actor` 正确落审计；
- `lint` 0 error 0 warning，`typecheck`、`build` 通过。

## 十、限制与下一步

- 审批是进程内回调，没有持久化「待审批」状态，进程重启会丢失；
- 没有审批超时与提醒，长时间无人确认会占住这次请求；
- 审计存在内存，重启即清空，生产环境需要落库（Day 6 可直接复用 `AuditEntry` 结构）；
- 目前没有「批量审批」与「按金额分级审批」，需要业务侧在 `approvalHandler` 里自行实现；
- 退款为模拟动作，没有幂等键，重复批准会重复退款。
