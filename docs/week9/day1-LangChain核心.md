# Week 9 Day 1：LangChain.js 核心

> 目标：用 LangChain.js 的 ChatModel、Tool、Prompt、Runnable 和输出解析重写 Tool Agent 的模型与工具层，同时保留 Week 8 手写实现作对照。
>
> 结论：`createLangChainToolAgent()` 与原生 `createToolAgent()` 返回相同轨迹结构；11 项新增测试通过，多步调用、非法参数和人工审批行为一致。

## 一、参考实现与选型

开发前检索了 GitHub 上的同类实现，采用官方 [langchain-ai/langchainjs](https://github.com/langchain-ai/langchainjs)：

- 18,395 stars；
- 最近更新：2026-12-10；
- 建议：**直接使用官方抽象，不重写框架**。

仓库已有 `@langchain/core@1.5.2`，今天只复用该核心包，不引入高层 `createAgent`、供应商 SDK 或 LangGraph。原因是对照实验应该一次只替换一层：今天替换模型与工具抽象，Day 2 再替换状态图和循环编排。

## 二、核心概念落到本项目

| LangChain 抽象 | 本项目位置 | 负责什么 |
| --- | --- | --- |
| `BaseChatModel` | `TransportChatModel` | 把现有 ModelTransport 适配为 LangChain ChatModel |
| `StructuredTool` / `tool()` | `createLangChainToolSet()` | 描述工具、绑定 Schema、承载执行函数 |
| `ChatPromptTemplate` | `createLangChainDecide()` | 通过 `MessagesPlaceholder` 接收完整消息历史 |
| `Runnable` / `.pipe()` | 决策链 | 组合 Prompt → ChatModel.bindTools() |
| `JsonOutputParser` | StructuredTool 包装 | 把工具 JSON 文本恢复为轨迹中的对象 |
| Retriever | 今天不新增 | Tool Agent 无检索需求；知识库检索仍由 Week 6/7 RAG 链路负责 |

关键边界：LangChain 负责**抽象与组合**，ToolRegistry 仍负责**安全与执行**。没有因为换框架而复制或绕过审批、超时、调用次数和审计。

## 三、两条实现路径

```text
原生实现
AgentMessage → createModelDecide → ModelTransport
             → registry.toAgentTools() → ToolRegistry

LangChain 实现
AgentMessage → BaseMessage[] → ChatPromptTemplate
             → TransportChatModel.bindTools(StructuredTool[])
             → ModelTransport
             → LangChain Tool → JsonOutputParser → ToolRegistry
```

两者最终汇合到同一个 `runAgentLoop()` 和 `ToolRegistry`，因此可以逐字段比较：

- 最终回答与 `stopReason`；
- 工具顺序、入参和输出；
- 每步状态与错误；
- 操作者、审批状态和执行审计。

## 四、使用方式

```ts
const transport = createFetchTransport({ baseUrl, apiKey });
const model = new TransportChatModel({ transport, model: modelName });
const agent = createLangChainToolAgent({
  model,
  includeWriteTools: true,
  approvalHandler,
});

const result = await agent.run({
  task: '查订单 A-1001，再统计客户已支付金额',
  actor: currentUser.id,
});
```

`result` 与原生 Tool Agent 一样包含 `answer`、`steps`、`messages`、`stopReason` 和本次 `audit`。

## 五、两个协议差异与处理

### 1. 非法 JSON 不能被静默改成空对象

当前 LangChain 版本会把部分非法 `arguments` 的 `tool_calls.args` 解析成 `{}`。如果直接信任该字段，订单号丢失后只会得到「缺少参数」，原始错误证据也没了。

解决：`TransportChatModel` 保留原始 `tool_call_chunks`；决策层优先读取 chunk 中的原始 arguments，自行解析。非法 JSON 原样交给注册表拒绝，与原生实现一致。

### 2. 避免双重参数校验产生两套错误

LangChain StructuredTool 的 JSON Schema 分支会先抛通用的 `ToolInputParsingException`，而项目需要字段级 `TOOL_INVALID_INPUT`。

解决：仅对该异常交还 ToolRegistry 重新校验；业务异常不重试、不重复执行。这样模型看到的错误格式在两条实现中保持一致。

## 六、实现位置

| 文件 | 职责 |
| --- | --- |
| [model.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/langchain/model.ts) | `TransportChatModel`、消息转换、`bindTools()` |
| [decide.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/langchain/decide.ts) | Prompt → ChatModel Runnable、Tool Calling 决策解析 |
| [tools.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/langchain/tools.ts) | StructuredTool 与 JsonOutputParser 包装 |
| [agent.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/src/langchain/agent.ts) | LangChain 版 Tool Agent 统一入口 |
| [langchain-agent.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/agent/tests/langchain-agent.test.cjs) | 11 项协议、安全、多步与对照测试 |

## 七、验证

新增 11 项离线用例：

- 普通文本 ChatModel 调用、模型名与温度传递；
- `bindTools()` 生成 function tools 和 JSON Schema；
- 非法 JSON 保留原始 chunk；
- StructuredTool 输出解析、actor 审计、字段级参数错误；
- 写工具拒绝与获批；
- 查订单再统计金额的多步任务；
- 重复调用仍以 `no_progress` 终止；
- 同一模型响应下，LangChain 与原生实现的工具轨迹、输出、回答和审计一致。

Agent 包测试共 **119/119** 通过（Week 8 的 108 + 今日 11）。

## 八、限制与 Day 2 边界

- 今天仍使用手写 Agent Loop，目的是隔离变量做对照；Day 2 才迁移到 LangGraph StateGraph。
- `TransportChatModel` 是非流式最小实现，不支持并行工具调用。
- 没有为了覆盖名词而新增 Retriever 工具；检索继续由现有 RAG 模块承担。
- 测试验证协议适配与回归行为，不代表真实模型选择准确率。
