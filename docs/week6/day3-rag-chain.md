# Week 6 Day 3：RAG 链路集成

> 目标：用 LangChain.js 把 Retriever、RAG Prompt、LLM 与引用解析组合起来，交付 `/api/knowledge/ask`。
>
> 产物：`KnowledgeAskService`、问答 DTO 与路由、7 项新增测试。

## 一、完整链路

```text
POST /api/knowledge/ask
        │
        ▼
Retriever：KnowledgeService.search
  问题 → Embedding → pgvector Top-K → 带来源命中
        │
        ▼
Prompt：buildRagPrompt
  命中 → S1/S2 上下文 → 数量与 Token 预算
        │
        ├── 零命中：直接返回固定拒答，不调用模型
        ▼
LLM：AiService.completeMessages
  system + user → 超时/重试/并发/熔断 → 模型回答
        │
        ▼
Citation Resolver：resolveRagCitations
  [S1] → 文档、chunkId、页码/段落；未知编号单独报告
```

这里使用 `@langchain/core` 的 `RunnableLambda + pipe` 组织四个步骤。LangChain 只承担链式组合，不替换已有的检索、Prompt 或模型客户端，避免同一项目出现两套错误处理和可靠性策略。

## 二、为什么复用现有组件

| 组件 | 复用原因 |
| --- | --- |
| `KnowledgeService.search` | 已包含 Embedding、维度校验、Top-K/阈值/过滤与指标 |
| `buildRagPrompt` | Day 2 已固定拒答协议、来源编号和上下文预算 |
| `AiService.completeMessages` | 新增的内部入口，复用模型档案、超时、重试、并发、熔断与稳定错误码 |
| `resolveRagCitations` | 把模型短编号还原为可展示的结构化引用 |

`AiService.completeMessages` 只供服务端内部模块调用；HTTP 客户端仍不能提交 system Prompt 或消息数组。

## 三、接口

### 请求

`POST /api/knowledge/ask`，需要 JWT。检索参数与 `/knowledge/search` 一致，额外支持 `profileId`：

```json
{
  "query": "一线城市住宿标准是多少？",
  "topK": 5,
  "minSimilarity": 0.5,
  "filters": {
    "formats": ["pdf"],
    "documentIds": ["doc-travel"]
  },
  "profileId": "default"
}
```

`topK` 同时限制召回条数与进入 Prompt 的最大来源数，避免「检索 20 条、Prompt 又默认只取 5 条」的隐式分叉。Token 预算仍由服务端控制。

### 成功响应示例

```json
{
  "query": "一线城市住宿标准是多少？",
  "answer": "一线城市住宿标准为每晚六百元。[S1]\n\n来源：\n- [S1] 《差旅管理制度》第 2 页",
  "refused": false,
  "citations": [
    {
      "id": "S1",
      "chunkId": "chunk-hotel",
      "documentId": "doc-travel",
      "documentTitle": "差旅管理制度",
      "label": "[S1] 《差旅管理制度》第 2 页（住宿标准）"
    }
  ],
  "unknownSourceIds": [],
  "debug": {
    "hitCount": 1,
    "includedChunkIds": ["chunk-hotel"],
    "omittedChunkIds": [],
    "estimatedContextTokens": 42
  },
  "meta": {
    "embeddingModel": "text-embedding-3-small",
    "model": "deepseek-chat",
    "profileId": "default",
    "usage": {
      "embedding": { "promptTokens": 4, "totalTokens": 4 },
      "generation": { "promptTokens": 100, "completionTokens": 20, "totalTokens": 120 }
    },
    "timing": {
      "embeddingMs": 8,
      "searchMs": 5,
      "generationMs": 600,
      "totalMs": 620
    }
  }
}
```

实际数值由供应商返回；上面仅说明响应结构。

### 零命中响应

- `answer` 固定为「根据提供的资料，无法回答这个问题。」；
- `refused = true`；
- `citations = []`；
- `meta.model`、`meta.usage.generation` 为 `null`；
- `generationMs = 0`，没有模型费用。

若模型在有资料时仍拒答，`refused` 也会按固定拒答文案识别。模型虚构 `[S9]` 等编号时，编号进入 `unknownSourceIds`，不会伪造对应文档。

## 四、实现位置

| 文件 | 职责 |
| --- | --- |
| [knowledge-ask.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge-ask.service.ts) | LangChain Runnable 链路、零命中短路、响应与指标 |
| [ask-knowledge.dto.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/dto/ask-knowledge.dto.ts) | 复用检索参数并校验公开模型档案 ID |
| [knowledge.controller.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.controller.ts) | 新增 `POST /api/knowledge/ask` |
| [ai.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/ai/ai.service.ts) | 内部 Prompt 调用入口，复用可靠性与错误映射 |
| [knowledge-ask.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/apps/api/tests/knowledge-ask.test.cjs) | 链路、短路、Top-K、未知引用、错误与 DTO 测试 |

## 五、验证边界

测试真实执行 LangChain Runnable，但 Mock 检索与模型边界，不访问数据库、Embedding 或模型供应商。覆盖：

1. 四步链路的参数传递与响应结构；
2. 零命中不调用模型；
3. `topK` 限制 Prompt 来源数并记录省略片段；
4. 未知引用编号可观测；
5. 模型错误保持 `AI_TIMEOUT` 等稳定错误码；
6. DTO 继承检索校验并限制 `profileId`。

当前服务器尚未配置 Embedding 密钥，因此真实 `/knowledge/ask` 端到端验收仍无法执行。Day 4 做查询改写与召回对比，Day 5 再用基准集评估检索命中、引用正确率与回答质量。
