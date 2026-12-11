# Week 6 Day 4：检索增强

> 目标：理解 Rerank、查询改写、多查询召回的适用场景，实现可开关的 query rewrite，并对 15 个问题比较改写前后的召回效果。
>
> 产物：`QueryRewriteService`、`rewriteQuery` 请求开关、15 题合成召回对比、6 项新增测试。

## 一、三种增强手段的边界

| 手段 | 适用场景 | 代价与风险 | 今天是否实现 |
| --- | --- | --- | --- |
| Query Rewrite | 口语化、简称、指代不清，查询与文档术语不一致 | 多一次模型调用；改写漂移会丢掉约束 | 是，可开关 |
| Multi-query Recall | 一个问题包含多个意图，或不同表述可能覆盖不同片段 | 多次 Embedding/检索，合并去重复杂 | 否，Day 5 后再按失败案例决定 |
| Rerank | 初召回数量较多，需要更精细地重排 | 增加模型或 Cross-Encoder 成本，不能补回未召回片段 | 否，当前 Top-K 较小 |

核心原则：**改写和扩召回负责「找得到」，Rerank 负责「排得准」**。如果相关片段根本没进入候选池，Rerank 无能为力。

## 二、在线 Query Rewrite 链路

```text
原问题
  │ rewriteQuery = true
  ▼
QueryRewriteService → 正式检索查询
  │失败/输出不合格：回退原问题并记录状态
  ▼
Embedding + pgvector 检索
  │
  ▼
RAG Prompt（仍使用用户原问题）→ LLM → 引用解析
```

请求示例：

```json
{
  "query": "酒店一晚上能报多少？",
  "topK": 3,
  "rewriteQuery": true,
  "profileId": "default"
}
```

响应新增：

```json
{
  "query": "酒店一晚上能报多少？",
  "retrievalQuery": "出差 住宿标准 城市 每晚金额",
  "rewrite": {
    "enabled": true,
    "applied": true,
    "status": "applied"
  }
}
```

`meta.usage.rewrite` 与 `meta.timing.rewriteMs` 单独记录改写成本，不与 Embedding 或最终生成用量混淆。

### 状态语义

| status | 含义 | 实际检索查询 |
| --- | --- | --- |
| `disabled` | 未开启，默认行为 | 原问题 |
| `applied` | 改写有效且与原问题不同 | 改写查询 |
| `unchanged` | 模型返回内容与原问题相同 | 原问题 |
| `invalid-output` | 输出为空或超过 500 字 | 原问题 |
| `error` | 模型超时、限流、配置错误等 | 原问题 |

改写是增强步骤，失败不应阻断整个问答；但所有回退都显式可见，不能把静默失败当成改写成功。

## 三、两个关键设计

1. **检索查询与回答问题是两份数据**：改写文本只用于 Embedding 和检索，Prompt 的 `<question>` 永远是用户原问题，避免模型按改写后的广义问题回答。
2. **保留约束，禁止自由发挥**：改写 Prompt 要求保留实体、数字、时间与约束，只输出一句查询，不回答问题、不生成多个版本。输出会清理常见前缀、引号和换行，超长或空输出直接回退。

## 四、15 题召回对比

运行：

```bash
pnpm --filter @ai-lab/rag compare:rewrite
```

固定 Top-3，结果如下：

| 指标 | 改写前 | 改写后 | 变化 |
| --- | ---: | ---: | ---: |
| Hit@3 | 53.3% | 93.3% | +40.0pp |
| Recall@3 | 50.0% | 93.3% | +43.3pp |
| Top-1 相关率 | 53.3% | 93.3% | +40.0pp |

按 Recall 变化：改善 8 题、退化 1 题、持平 6 题。

其中 q10 是故意保留的退化案例：「离职电脑要还吗？」被改写成「离职流程手续交接」后，丢失了「电脑/资产归还」约束，原本能命中的片段反而掉出 Top-3。这说明线上不能只汇报「开启改写后平均提升」，还要逐题检查退化。

**重要限制：** 数据集使用人工构造的相似度，只验证 Hit@K、Recall@K、Top-1 相关率和改善/退化统计流程，不代表真实 Embedding 或真实模型改写效果。配置模型后应重新采样计算。

报告：[query-rewrite.md](computer://d:\StudyAI\ai-fullstack-lab\packages\rag\reports\query-rewrite.md)

## 五、实现位置

| 文件 | 职责 |
| --- | --- |
| [query-rewrite.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/query-rewrite.service.ts) | 改写 Prompt、输出清理、状态与失败回退 |
| [knowledge-ask.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge-ask.service.ts) | 在 Retriever 前插入可选改写步骤，保留原问题进 Prompt |
| [ask-knowledge.dto.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/dto/ask-knowledge.dto.ts) | `rewriteQuery` 布尔开关 |
| [query-rewrite.json](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/evals/datasets/query-rewrite.json) | 15 题、相关片段标注与合成相似度 |
| [compare-query-rewrite.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/scripts/compare-query-rewrite.cjs) | Hit@K、Recall@K、Top-1 与逐题对比报告 |
| [knowledge-ask.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/apps/api/tests/knowledge-ask.test.cjs) | 开关、原问题保留、输出清理、回退与 DTO 测试 |

## 六、验证与下一步

- API：94/94 测试通过，其中 Day 4 新增 6 项；
- RAG：59/59 测试通过；
- 全仓库 lint 0 error，typecheck、build 通过；
- 未调用真实改写模型，真实召回提升尚未验证。

Day 5 将准备 30 条问答基准集，记录检索命中、引用正确率与回答质量，并据此决定是否需要 multi-query 或 Rerank。
