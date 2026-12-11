# Week 6 Day 6：RAG 周项目验收

> 交付目标：RAG 问答 API、检索调试页面、30 条评测集与改进记录。
>
> 验收结论：代码与离线验收通过；真实 Embedding/向量库端到端验收仍待服务器密钥配置。

## 一、交付清单

| 交付物 | 入口 | 状态 |
| --- | --- | --- |
| 文档入库 | `POST /api/knowledge/ingest` | Day 5 已交付 |
| 检索 API | `POST /api/knowledge/search` | Top-K、阈值、Metadata Filter |
| RAG 问答 API | `POST /api/knowledge/ask` | Prompt、引用、拒答、可选查询改写 |
| 检索调试页面 | `/knowledge`，顶部「RAG 调试」 | 本日完成 |
| 30 条问答基准 | `packages/rag/evals/datasets/rag-benchmark.json` | 本日验收复核 |
| 评估报告 | `packages/rag/reports/rag-evaluation.md` | 指标与失败分类完整 |
| 改进记录 | 本文第四节 | 按失败环节对应措施 |

## 二、检索调试页面

页面文件：[KnowledgeView.vue](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/views/KnowledgeView.vue)  
请求类型：[knowledge.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/api/knowledge.ts)  
路由：[router/index.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/router/index.ts)

### 调试流程

1. 输入问题，设置 Top-K、相似度阈值与文档格式；
2. 先点「仅检索」，检查相关片段、相似度、页码/章节和 chunkId；
3. 再点「RAG 问答」，检查回答、引用、未知编号和拒答；
4. 需要时开启「查询改写」，对比用户原问题与实际检索查询；
5. 展开原始调试数据，核对 Token 用量和各阶段耗时。

### 页面可观测信息

- 检索：命中数量、Embedding 模型、总耗时、相似度、来源位置、Token 数；
- 问答：回答、结构化引用、未知来源编号、拒答状态；
- 改写：是否启用、是否应用、回退原因、改写前后查询；
- 上下文：命中数、进入 Prompt 数、预算省略数与估算 Token；
- 耗时：改写、Embedding + 检索、生成、总耗时。

页面复用现有 axios client，自动携带 JWT、刷新 Token 并显示稳定错误码。Embedding 未配置时会显示配置提示，不会把 503 误当成零命中。

浏览器检查：未登录访问 `/knowledge` 会跳到 `/login?redirect=/knowledge`，登录表单可见，顶部存在「RAG 调试」导航，鉴权路由验收通过。

## 三、30 条评测复核

| 指标 | 离线结果 |
| --- | ---: |
| Hit@3 / Recall@3 | 86.7% |
| 引用正确率 | 88.5% |
| 忠实度 | 93.3% |
| 回答相关性 | 96.7% |
| 平均回答质量 | 86.7% |
| 全链路通过率 | 66.7% |

失败分布：检索 4、引用 3、忠实度 2、回答质量 1；通过 20。

这些数字来自合成检索分数、固定 mockAnswer 和人工标签，用于验证评估流程，**不是线上真实质量结论**。真实验收必须替换为 `/knowledge/ask` 的实际输出。

## 四、失败定位与改进记录

| 失败案例 | 定位 | 已采取/后续措施 |
| --- | --- | --- |
| q02、q08、q14、q22 | 检索未命中 | Day 4 已提供可开关改写；真实环境复测后再决定同义词、multi-query |
| q05 | 正确事实错引来源 | 保留 chunkId 映射检查，调试页展示每个引用来源 |
| q11 | 回答正确但漏引用 | Prompt 已要求事实结论后标引用，后续真实生成重点抽检 |
| q17 | 虚构 `[S9]` | `unknownSourceIds` 已在 API 和页面显式报警 |
| q07、q19 | 数字或结论不受资料支持 | 标记忠实度失败，不用字符串相似度掩盖；真实评估增加人工复核 |
| q20 | 回答相关领域但没回应问题 | 单独保留回答相关性指标，不与检索命中混为一谈 |
| Day 4 q10 | 改写丢失「电脑/资产」约束 | 改写 Prompt 要求保留实体；页面同时展示原问题和改写查询 |

暂时不上线 Rerank：当前离线失败样例不足以证明初召回已经「找得全但排不准」。先用真实数据区分查询漂移、召回不足与排序问题，再增加复杂度。

## 五、验收命令与结果

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm --filter @ai-lab/rag test
pnpm --filter @ai-lab/api test
pnpm --filter @ai-lab/rag compare:retrieval
pnpm --filter @ai-lab/rag compare:rewrite
pnpm --filter @ai-lab/rag eval:rag
```

- RAG：64/64 测试通过；
- API：94/94 测试通过；
- Web：`vue-tsc` 与 Vite 构建通过，新页面 lint 0 警告；
- 全仓库 lint 0 error，typecheck、build 通过；
- 浏览器：RAG 路由与登录守卫检查通过。

## 六、未完成的真实环境验收

服务器已有 pgvector 和数据库迁移，但未配置 `EMBEDDING_API_KEY`，所以以下链路尚不能判定通过：

```text
真实文档上传 → Embedding 入库 → pgvector 检索 → 模型回答 → 引用展示
```

配置后应按本页流程重新验收，并把 30 条基准的 mockAnswer 换成真实回答。代码层面的 Week 6 交付已完成，真实质量门禁仍保持开放，不能提前标记为线上验收通过。
