# Week 7 Day 6：项目一验收（Enterprise RAG v1）

> 验收对象：登录、知识库、文档处理、权限隔离、引用回答、评测报告、部署说明。
>
> 结论：**代码与离线验收通过**。真实环境闭环（上传 → Embedding → 检索 → 引用回答）需要在服务器完成迁移与 Embedding 配置后执行本文第五节。

## 一、验收矩阵

| 能力 | 验收点 | 证据 | 状态 |
| --- | --- | --- | --- |
| 登录 | JWT 登录、刷新、登出 | 既有 Auth 测试 | ✅ |
| 知识库 | 创建 / 列表 / 详情 / 删除 | `knowledge-base.test.cjs` | ✅ |
| 文档处理 | 上传落盘、任务入队、后台解析与向量化 | `knowledge.test.cjs`、`ingestion-queue.test.cjs` | ✅ |
| 状态展示 | QUEUED / PROCESSING / SUCCEEDED / FAILED | 状态接口 + 管理页轮询 | ✅ |
| 权限 | OWNER / EDITOR / VIEWER、成员管理 | `knowledge-base.test.cjs` | ✅ |
| 检索隔离 | 范围强制下推到 SQL | `knowledge.test.cjs`、`vector-store.test.cjs` | ✅ |
| 引用回答 | Prompt、引用解析、拒答、未知编号 | `packages/rag` 测试 | ✅ |
| 评测 | 30 条基准与失败定位 | `packages/rag/reports/rag-evaluation.md` | ✅（合成数据） |
| 可观测性 | 耗时、Token、拒答、错误码 | `knowledge-metrics.test.cjs` | ✅ |
| 真实闭环 | 真实文件 → 真实向量 → 真实回答 | 服务器执行第五节 | ⏳ 待执行 |

## 二、权限矩阵

| 操作 | VIEWER | EDITOR | OWNER |
| --- | :---: | :---: | :---: |
| 查看知识库 / 文档列表 / 任务状态 | ✅ | ✅ | ✅ |
| 检索 / 问答 | ✅ | ✅ | ✅ |
| 上传文档、删除文档 | ❌ | ✅ | ✅ |
| 删除知识库 | ❌ | ❌ | ✅ |
| 查看成员 | ✅ | ✅ | ✅ |
| 添加 / 移除成员 | ❌ | ❌ | ✅ |

无权限一律 `404`；有读权限但缺少写/管理权限为 `403`。

## 三、接口清单

### 知识库与文档

```text
POST   /api/knowledge/bases
GET    /api/knowledge/bases
GET    /api/knowledge/bases/:id
DELETE /api/knowledge/bases/:id
GET    /api/knowledge/bases/:id/documents
DELETE /api/knowledge/bases/:id/documents/:documentId
POST   /api/knowledge/documents                     (multipart, 202)
GET    /api/knowledge/bases/:id/documents/:docId/status
```

### 成员

```text
GET    /api/knowledge/bases/:id/members
POST   /api/knowledge/bases/:id/members
DELETE /api/knowledge/bases/:id/members/:userId
```

### 检索、问答与指标

```text
POST   /api/knowledge/search      { query, topK, minSimilarity, filters, knowledgeBaseId? }
POST   /api/knowledge/ask         { 同上, rewriteQuery?, profileId? }
GET    /api/knowledge/metrics?days=7
```

## 四、离线验收结果

- API：140/140 测试通过；
- RAG：64/64 测试通过；
- 全仓库 lint 0 error，typecheck、build 通过；
- 浏览器：`/knowledge/bases` 登录守卫与导航正常；
- 评测：Hit@3 / Recall@3 86.7%，忠实度 93.3%，全链路通过率 66.7%（基于合成分数与固定回答，仅验证流程）。

## 五、真实环境验收步骤

前置：服务器已执行全部迁移，`.env` 已配置 `EMBEDDING_API_KEY`、`UPLOAD_DIR`。

```bash
TOKEN=$(curl -s -X POST http://127.0.0.1:9527/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"******"}' | jq -r '.data.accessToken')

KB=$(curl -s -X POST http://127.0.0.1:9527/api/knowledge/bases \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"验收知识库","description":"Week 7 验收"}' | jq -r '.data.id')

curl -X POST http://127.0.0.1:9527/api/knowledge/documents \
  -H "Authorization: Bearer $TOKEN" \
  -F "knowledgeBaseId=$KB" -F "file=@./travel.md"

# 轮询状态，直到 READY
curl -s "http://127.0.0.1:9527/api/knowledge/bases/$KB/documents/$DOC/status" \
  -H "Authorization: Bearer $TOKEN" | jq '.data'

# 检索与问答
curl -s -X POST http://127.0.0.1:9527/api/knowledge/search \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"query\":\"住宿标准是多少\",\"knowledgeBaseId\":\"$KB\"}" | jq '.data.hits[0]'

curl -s -X POST http://127.0.0.1:9527/api/knowledge/ask \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"query\":\"住宿标准是多少\",\"knowledgeBaseId\":\"$KB\"}" | jq '.data | {answer, citations}'

# 指标
curl -s "http://127.0.0.1:9527/api/knowledge/metrics?days=7" \
  -H "Authorization: Bearer $TOKEN" | jq '.data'
```

验收判定：

1. 上传返回 `202` 且任务进入 `QUEUED`；
2. 状态最终为 `READY`，`chunkCount > 0`；
3. 检索 Top-1 与问题相关，相似度高于阈值；
4. 回答包含 `[S1]` 且引用指向真实切片；
5. 无法回答时返回固定拒答句；
6. 指标中出现对应 `SEARCH` / `ASK` 记录与 Token 用量。

## 六、已知限制

| 限制 | 影响 | 后续 |
| --- | --- | --- |
| 迁移未在本地执行 | 本地无法起真实数据库 | 部署时 `db:deploy` |
| Embedding 未配置 | 知识库接口返回 503 | 配置密钥后复测 |
| 成员管理无界面 | 只能通过 API 授权 | 后续补 UI |
| 进程重启时 `PROCESSING` 任务悬挂 | 任务不会自动回收 | 启动时扫描超时任务 |
| 无病毒扫描 | 只做文件头校验 | 接入扫描服务 |
| 指标无保留策略 | 表会持续增长 | 定期归档 |
| 队列为数据库轮询 | 吞吐与实时性有限 | 任务量上来换 BullMQ |

## 七、交付物索引

- 学习文档：[Day 1](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\day1-知识库数据模型.md) · [Day 2](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\day2-异步任务.md) · [Day 3](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\day3-前端知识库管理.md) · [Day 4](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\day4-权限与隔离.md) · [Day 5](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\day5-可观测性与安全.md)
- 部署说明：[deploy-enterprise-rag.md](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\deploy-enterprise-rag.md)
- 评测报告：`packages/rag/reports/rag-evaluation.md`（本地产物，未入库）
- 检索调试页：`/knowledge`；知识库管理页：`/knowledge/bases`
