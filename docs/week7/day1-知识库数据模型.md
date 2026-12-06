# Week 7 Day 1：知识库数据模型

> 目标：把 RAG 从「全局文档集合」升级为「用户 → 知识库 → 文档 → 切片」的产品化结构，并支持创建知识库、文档列表与删除。
>
> 产物：3 张表/关系调整、1 个迁移、知识库 CRUD 接口、文档管理接口、11 项新增测试。

## 一、模型设计

```text
User 1 ── n KnowledgeBase 1 ── n Document 1 ── n DocumentChunk
                                      │
                                      └── n IngestionTask
```

| 表 | 关键字段 | 说明 |
| --- | --- | --- |
| `knowledge_bases` | `ownerId`、`name`、`description` | 归属当前用户；`(ownerId, name)` 唯一 |
| `documents` | 新增 `knowledgeBaseId` | 删除知识库时级联删除文档 |
| `document_chunks` | `documentId`、`embedding` | 结构不变，随文档级联删除 |
| `ingestion_tasks` | `status`、`attempts`、`errorCode`、`startedAt/finishedAt` | Day 2 接入异步队列 |

### 为什么任务表挂在文档上

任务描述的是「这份文档的处理过程」，而不是知识库的。挂在文档上有两个好处：

1. 删除文档时任务随外键级联清理，不会留下悬挂记录；
2. 一个文档可以有多次尝试，`attempts` 与时间戳保留失败历史，便于排查反复失败的资料。

### 为什么现在是 ownerId 而不是完整租户

Day 1 先建立最小隔离边界：一个知识库只属于一个用户。`ownerId` 就是后续 ACL、组织/租户模型的落点；Day 4 会在它之上扩展「知识库成员」与「强制检索范围」，而不是推翻重来。

## 二、状态机

```text
QUEUED → PROCESSING → SUCCEEDED
                     ↘ FAILED（可重试）
```

- `attempts` 限制重试次数，避免坏文档无限重跑；
- `errorCode` 存稳定错误码（如 `KNOWLEDGE_PARSE_FAILED`），不存供应商原始报文；
- `errorMessage` 只放简短说明，不写文件正文和密钥；
- `startedAt/finishedAt` 用于计算处理耗时。

Day 1 只建表；Day 2 才把解析与向量化移到后台任务，并让这些字段真正流转。

## 三、接口

所有接口都需要 JWT，知识库按 `ownerId` 隔离。查询不属于自己的资源统一返回 `404`，不返回 `403`，避免泄露资源是否存在。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/api/knowledge/bases` | 创建知识库 |
| GET | `/api/knowledge/bases` | 当前用户的知识库列表（含文档数） |
| GET | `/api/knowledge/bases/:id` | 知识库详情 |
| DELETE | `/api/knowledge/bases/:id` | 删除知识库及全部文档、切片、任务 |
| GET | `/api/knowledge/bases/:id/documents` | 文档分页列表，支持 `status`、`q` |
| DELETE | `/api/knowledge/bases/:id/documents/:documentId` | 删除文档及切片、任务 |
| POST | `/api/knowledge/documents` | 上传文档，必须带 `knowledgeBaseId` |
| POST | `/api/knowledge/search` | 可传 `knowledgeBaseId` 限定检索范围 |
| POST | `/api/knowledge/ask` | 同上，问答也支持限定知识库 |

### 创建知识库

```json
{ "name": "规章制度库", "description": "差旅、考勤与采购制度" }
```

同名返回 `409 KNOWLEDGE_BASE_EXISTS`。

### 文档列表

```text
GET /api/knowledge/bases/cm8kb123/documents?page=1&pageSize=20&status=READY&q=差旅
```

返回标准分页结构，每条带 `chunkCount`：

```json
{
  "items": [
    {
      "id": "cm8doc",
      "title": "差旅制度",
      "filename": "travel.pdf",
      "format": "pdf",
      "status": "READY",
      "chunkCount": 12,
      "charCount": 8421,
      "blockCount": 6,
      "createdAt": "2026-12-06T01:00:00.000Z",
      "updatedAt": "2026-12-06T01:00:00.000Z"
    }
  ],
  "total": 21,
  "page": 1,
  "pageSize": 20,
  "totalPages": 2
}
```

### 上传行为变化

`POST /api/knowledge/documents` 新增必填表单字段 `knowledgeBaseId`。服务端在解析文件之前先校验归属，避免为别人的知识库消耗解析与 Embedding 成本。

```bash
curl -X POST http://localhost:9527/api/knowledge/documents \
  -H "Authorization: Bearer $TOKEN" \
  -F "knowledgeBaseId=cm8kb123" \
  -F "file=@travel.pdf"
```

## 四、数据迁移

迁移文件：[migration.sql](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/migrations/20261206090000_add_knowledge_bases/migration.sql)

历史文档没有知识库归属。迁移策略：

1. 取最早注册的用户，创建 `kb_default`「默认知识库」；
2. 把所有历史 `documents` 归档到该知识库；
3. 回填完成后才把 `knowledgeBaseId` 收紧为 `NOT NULL` 并加外键。

若出现「有文档但没有任何用户」的异常数据，`SET NOT NULL` 会失败并整体回滚，而不是静默写入无法归属的文档。数据库当前没有可用连接，迁移尚未在本地执行；部署时需运行：

```bash
pnpm --filter @ai-lab/api db:deploy
```

## 五、实现位置

| 文件 | 职责 |
| --- | --- |
| [schema.prisma](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/schema.prisma) | KnowledgeBase、IngestionTask、Document 归属关系 |
| [knowledge-base.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge-base.service.ts) | 知识库 CRUD、归属校验、文档分页与删除 |
| [knowledge.controller.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.controller.ts) | 新接口与上传归属校验 |
| [create-knowledge-base.dto.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/dto/create-knowledge-base.dto.ts) | 名称与说明校验 |
| [list-documents.dto.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/dto/list-documents.dto.ts) | 分页、状态与关键词参数 |
| [ingest-document.dto.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/dto/ingest-document.dto.ts) | multipart 中的 `knowledgeBaseId` |
| [vector-store.sql.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/vector-store.sql.ts) | 检索增加知识库条件 |
| [knowledge-base.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/apps/api/tests/knowledge-base.test.cjs) | 归属、分页、级联删除与错误映射测试 |

## 六、验证

- API：106/106 通过（Day 1 新增 11 项）；
- RAG：64/64 通过；
- 全仓库 lint 0 error，typecheck、build 通过；
- `prisma validate` 通过，Prisma Client 已按新模型生成；
- 迁移未执行：本地没有可用 PostgreSQL，需部署时 `db:deploy`。

## 七、设计边界

- 检索的 `knowledgeBaseId` 目前是可选过滤；Day 4 会把「用户可访问范围」作为强制条件，不再依赖调用方自觉传入。
- 任务表暂未写入数据；Day 2 引入队列后由 worker 创建与推进。
- 未做知识库成员共享：当前只有 owner 可访问，Day 4 再扩展 ACL。
