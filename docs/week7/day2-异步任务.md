# Week 7 Day 2：异步任务

> 目标：把解析与向量化从上传请求里剥离，改为「先入队、后处理」，并用任务状态机支撑重试、幂等与前端轮询。
>
> 结论：上传接口降到只做落盘与建任务；后台 worker 单并发处理，失败按 4xx/5xx 区分是否重试。

## 一、为什么必须异步

同步版本的上传接口要等完整链路：

```text
上传 → 解析 PDF → 切片 → 批量 Embedding → 写库 → 返回
```

问题不在于「慢」，而在于**慢得不可控**：一次 Embedding 批次超时或限流，整个 HTTP 请求就失败，用户还得重新上传；大文件还会把请求拖到网关超时。

拆开之后，两段职责各自有明确的时间上限：

| 阶段 | 耗时特征 | 失败处理 |
| --- | --- | --- |
| 上传 | 与文件大小线性相关，无网络调用 | 立即返回 400/413 |
| 处理 | 与外部 Embedding 服务相关，波动大 | 任务重试，不打扰用户 |

## 二、状态机

```text
          enqueue
            │
            ▼
        ┌────────┐   claim(条件更新)   ┌────────────┐
        │ QUEUED │ ─────────────────▶ │ PROCESSING │
        └────────┘                     └────────────┘
            ▲                              │
            │ 可重试且未达上限               ├── 成功 ──▶ SUCCEEDED
            └──────────────────────────────┤
                                           └── 4xx 或达上限 ──▶ FAILED
```

- **抢占**：`UPDATE ... WHERE status='QUEUED'`，只有一个 worker 能把任务改成 `PROCESSING`；多实例部署也不会重复处理。
- **重试**：`attempts` 每次抢占 +1，最多 3 次；5xx/限流可重试，4xx（格式不支持、文件丢失）直接终止。
- **幂等**：切片写入是「先删旧切片 → 整体写入 → 同事务标记 READY」；重复执行结果一致。文档已 READY 时任务直接成功，不再调用模型。
- **文件生命周期**：上传落盘 → 处理成功删除 → 终态失败删除；重试期间保留，避免文件被提前删掉。

## 三、上传与处理流程

```text
POST /knowledge/documents
  1. 校验 JWT、知识库归属
  2. 写文件到 UPLOAD_DIR（文件名由服务端生成）
  3. 建 PENDING 文档（记录相对路径 storagePath）
  4. 建 QUEUED 任务
  5. 202 返回 { documentId, taskId, status: 'PENDING' }

worker（每 1s 轮询）
  1. 抢占一个 QUEUED 任务
  2. 读原文件 → 解析 → 切片 → 批量 Embedding
  3. 事务替换切片并把文档置 READY
  4. 任务置 SUCCEEDED，删除原文件
```

### 接口

`POST /api/knowledge/documents`（multipart，202）

```json
{
  "documentId": "cm8doc",
  "title": "travel",
  "filename": "travel.pdf",
  "status": "PENDING",
  "taskId": "cm8task",
  "taskStatus": "QUEUED"
}
```

`GET /api/knowledge/bases/:knowledgeBaseId/documents/:documentId/status`

```json
{
  "documentId": "cm8doc",
  "documentStatus": "PENDING",
  "task": {
    "id": "cm8task",
    "status": "PROCESSING",
    "attempts": 1,
    "errorCode": null,
    "errorMessage": null,
    "startedAt": "2026-12-06T02:00:00.000Z",
    "finishedAt": null,
    "createdAt": "2026-12-06T01:59:58.000Z"
  }
}
```

前端建议 1~2 秒轮询，看到 `SUCCEEDED` / `FAILED` 停止；`attempts` 与 `errorMessage` 直接用于提示，不需要解析日志。

## 四、为什么用数据库队列而不是 BullMQ

当前项目没有 Redis，任务量小，数据库队列已经能完整表达抢占、重试与状态查询。代价是：

- 轮询有 1 秒级延迟；
- 单进程一次只处理一个任务；
- 多实例靠条件更新保证不重复，但吞吐仍受数据库限制。

当任务量或并发上来时，替换点只有 [ingestion-queue.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/ingestion-queue.service.ts) 的调度部分，业务处理与状态字段不变。

## 五、实现位置

| 文件 | 职责 |
| --- | --- |
| [ingestion-queue.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/ingestion-queue.service.ts) | 任务入队、抢占、状态流转、重试 |
| [document-storage.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/document-storage.service.ts) | 上传文件落盘、读取、删除与路径穿越防护 |
| [knowledge.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.service.ts) | `createUpload` 接收、`processDocument` 后台处理 |
| [vector-store.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/vector-store.service.ts) | `createPendingDocument`、`replaceChunks`、`markDocumentFailed` |
| [knowledge.controller.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.controller.ts) | 202 上传响应与状态查询接口 |
| [migration.sql](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/migrations/20261206093000_add_document_storage_path/migration.sql) | `documents.storagePath` |

## 六、配置

```bash
# 上传暂存目录，默认 <cwd>/uploads
UPLOAD_DIR=/var/www/lab-api/uploads
# worker 轮询间隔，最小 100ms
INGESTION_POLL_INTERVAL_MS=1000
# 紧急关闭后台处理（上传仍可入队）
INGESTION_WORKER_ENABLED=true
```

服务器部署注意：

1. 先执行 `pnpm --filter @ai-lab/api db:deploy`，否则 worker 会因任务表不存在每秒报错；
2. `UPLOAD_DIR` 必须对运行用户可写；
3. 该目录是临时区，处理成功即删除，不需要单独备份，但要监控磁盘占用。

## 七、验证

- API：124/124 通过（Day 2 新增 18 项，覆盖抢占、重试、幂等、状态查询）；
- RAG：64/64 通过；
- 全仓库 lint 0 error，typecheck、build 通过。

测试覆盖的关键路径：

| 场景 | 断言 |
| --- | --- |
| 正常处理 | 抢占 → PROCESSING → SUCCEEDED，文件被删除 |
| 无任务 | 不产生 update |
| 并发抢占失败 | 不调用处理逻辑 |
| 已 READY 重放 | 不调用 Embedding，直接成功 |
| 502 | 未达上限回到 QUEUED，保留原文件 |
| 422 | 直接 FAILED，标记文档失败并删文件 |
| 达到上限 | 终止并清理 |
| 文档被删 | 任务终止，错误码 `KNOWLEDGE_DOCUMENT_NOT_FOUND` |

## 八、遗留问题

- 任务没有独立的指数退避与延迟队列：失败后下一轮轮询立即重试，靠次数上限兜底；
- 进程重启时 `PROCESSING` 中的任务会停留在中间态，缺少启动时的超时回收（Day 3 前端会暴露状态，可在 Week 8 补）；
- 上传文件没有做内容类型二次校验（只校验扩展名与 MIME），后续可加魔数检查。
