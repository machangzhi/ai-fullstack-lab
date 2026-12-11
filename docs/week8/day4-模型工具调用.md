# Week 8 Day 4：模型工具调用

> 目标：把 Day 1 手写的循环接到模型原生 Tool Calling 上——模型自己决定调哪个工具、传什么参数，服务端执行后把结果回填，直到给出最终回答。
>
> 结论：循环不用改，只需要换一个 `decide`。真正的工作量在协议翻译：工具 Schema 怎么下发、`tool_call_id` 怎么配对、非法参数怎么回到模型。

## 一、一次完整的工具往返

```text
请求 1   system + user + tools[queryOrder, queryCustomer, calculateMetric]
响应 1   assistant: tool_calls = [{ id, name: "queryOrder", arguments: "{\"orderId\":\"A-1001\"}" }]

请求 2   + assistant(tool_calls 原样回填) + tool(tool_call_id, 订单结果)
响应 2   assistant: tool_calls = [{ name: "calculateMetric", arguments: "{...}" }]

请求 3   + assistant(tool_calls) + tool(...) + assistant(tool_calls) + tool(...)
响应 3   assistant: "订单 A-1001 已支付，客户 C-01 累计已支付 1200 元。"
```

三个必须遵守的协议细节：

| 细节 | 不遵守的后果 |
| --- | --- |
| assistant 的 `tool_calls` 要原样带回下一轮 | 模型认为没有调用过工具，重复调用 |
| 每条 tool 消息必须带匹配的 `tool_call_id` | 供应商直接 400，或结果对不上号 |
| `arguments` 是 JSON 字符串，不是对象 | 服务端解析失败 / 参数错位 |

## 二、只替换 decide

Day 1 的循环只依赖一个接口：

```ts
type AgentDecide = (context: { messages; step; tools }) => AgentDecision;
```

Day 4 提供 `createModelDecide()` 作为实现，循环本身零改动：

```ts
const registry = createToolRegistry();
const transport = createFetchTransport({
  baseUrl: process.env.MODEL_BASE_URL!,
  apiKey: process.env.MODEL_API_KEY!,
});
const decide = createModelDecide({ transport, model: process.env.MODEL_NAME!, temperature: 0.2 });

const result = await runAgentLoop({
  task: '查一下张伟的订单 A-1001，并统计他的已支付金额',
  tools: registry.toAgentTools(),
  decide,
});
```

这也是 Day 1 坚持「决策函数注入」的回报：离线测试与真实模型共用同一套循环、轨迹和终止条件。

## 三、工具 Schema 来自注册表

模型看到的 `parameters` 不是手写的，而是 Day 3 用 Zod 推导出来的 JSON Schema：

```json
{
  "type": "function",
  "function": {
    "name": "queryOrder",
    "description": "按订单号查询订单详情……只读，不会修改订单。",
    "parameters": {
      "type": "object",
      "properties": { "orderId": { "type": "string", "description": "订单号，例如 A-1001" } },
      "required": ["orderId"],
      "additionalProperties": false
    }
  }
}
```

同一份 Schema 同时承担三件事：告诉模型怎么传参、注册表执行前校验、拒绝多余字段。描述写得越清楚，模型选错工具的概率越低。

没有 `inputSchema` 的手工工具按「无参数对象」下发，保证请求体始终合法。

## 四、消息翻译与 id 配对

循环的消息流只保存「工具名 + 入参」，没有供应商的 call id。转换时按出现顺序生成 `call_1`、`call_2`……：

```text
AgentMessage                                  ChatMessage
assistant(content: "", toolCall)          →   assistant { content: null, tool_calls: [{ id: "call_1", ... }] }
tool(tool: "queryOrder", content: "...")  →   tool { tool_call_id: "call_1", content: "..." }
```

同一次请求内 id 前后一致即可满足协议——`tool_call_id` 不需要跨请求稳定，供应商只校验它在本次对话中出现过。

## 五、参数是字符串，错误要回到模型

模型返回的 `arguments` 是不可信字符串：

- 空字符串视为 `{}`；
- JSON 解析失败**不直接中断**，而是把原始字符串交给工具层，由 Zod 校验返回 `TOOL_INVALID_INPUT`；
- 工具错误以 `tool` 消息回填，模型有机会修正参数再试一次。

这比在适配器里抛异常更好：错误原因（哪个字段、什么类型）由工具层统一产生，和人工调用时的口径完全一致。

其余异常——响应缺失 `choices`、既无内容也无工具调用、一次返回多个工具调用——属于适配器无法自愈的情况，抛错后循环记录 `model_error` 并停止。

## 六、传输层

`createFetchTransport()` 只做四件事：

1. 拼接 `{baseUrl}/chat/completions`；
2. 带上 `Authorization: Bearer <apiKey>` 与 JSON body；
3. 超时用 `AbortController`，`finally` 清理定时器；
4. 错误信息只保留状态码与截断后的响应片段，绝不回显密钥。

`fetch` 通过 `fetchImpl` 注入，所以今天 18 项测试全部离线：既验证了 URL / 请求头 / body，也验证了 401、非 JSON 响应与超时路径。

## 七、多步任务链路

测试里的三轮脚本模型复现了本周的验收场景：

| 轮次 | 模型决策 | 服务端动作 | 轨迹 |
| --- | --- | --- | --- |
| 1 | `queryOrder(A-1001)` | 注册表校验并执行 | `tool_ok`，返回订单 |
| 2 | `calculateMetric(paid_amount, C-01)` | 同上 | `tool_ok`，`value: 1200` |
| 3 | 纯文本回答 | — | `final` |

第三轮请求中可以看到两条 assistant 调用、两条 tool 结果，`call_1` / `call_2` 一一对应。

## 八、实现位置

| 文件 | 职责 |
| --- | --- |
| [model-decide.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/model-decide.ts) | 消息翻译、响应解析、`createModelDecide()` |
| [model-transport.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/model-transport.ts) | Chat Completions 协议类型、`createFetchTransport()`、超时与错误脱敏 |
| [tool-registry.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/tool-registry.ts) | 提供带 `inputSchema` 的工具描述 |
| [model-decide.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/model-decide.test.cjs) | 18 项离线用例（含多步任务） |

## 九、验证

- `packages/agent` 测试 80/80 通过（Day 1 15 + Day 2 25 + Day 3 22 + 今日 18），新增覆盖：
  - 请求体：模型名、采样参数、`tool_choice`、工具 Schema 与 `required` 字段；
  - 无工具时不发送 `tools` / `tool_choice`；无 Schema 的工具按空对象下发；
  - 响应解析：`tool_calls` → 工具决策、空 arguments、非法 JSON、并行调用、空内容、缺 `choices`；
  - 消息往返：`call_1` / `call_2` 与 `tool_call_id` 一一对应，空思考文本转 `null`；
  - 传输层：URL、鉴权头、body、401 脱敏、非 JSON 响应、20ms 超时；
  - 多步任务：查订单 → 统计金额 → 回答，以及未知工具、非法参数、上游失败三条异常路径；
- `lint` 0 error 0 warning，`typecheck`、`build` 通过。

## 十、限制与下一步

- 一次只支持一个工具调用：并行 `tool_calls` 会显式报错，循环与轨迹结构需要先支持多动作；
- 未做流式输出，长回答仍是一次性返回；
- 未累计 token 用量，接入计费需要把 `usage` 逐轮相加（apps/api 已有类似实现可参照）；
- 供应商返回的 call id 没有持久化，跨请求恢复会话时需要改为保存原始 id；
- 真实模型联调需要配置 `MODEL_BASE_URL` / `MODEL_API_KEY` / `MODEL_NAME`，今日测试全部离线。
