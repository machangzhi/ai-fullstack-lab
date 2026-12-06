# Enterprise RAG v1 部署说明

> 适用环境：Ubuntu + PostgreSQL 14+ + pgvector 0.8 + Nginx，参考现有 `/lab/` 子路径部署。
>
> 关键顺序：**先迁移，再重启 worker**。worker 启动即轮询 `ingestion_tasks`，表不存在会持续报错。

## 一、前置条件

- 已安装 `pgvector` 扩展；
- Node.js 22+、pnpm 已就绪；
- 服务目录可写（默认 `/var/www/lab-api`）；
- 已配置聊天模型与 Embedding 密钥。

## 二、环境变量

在服务端 `.env` 中补充：

```bash
# 上传暂存目录（必须可写；处理成功/终态失败后自动删除文件）
UPLOAD_DIR=/var/www/lab-api/uploads

# 入库 worker
INGESTION_WORKER_ENABLED=true
INGESTION_POLL_INTERVAL_MS=1000

# Embedding（必须为 1536 维，与 vector(1536) 和 HNSW 索引一致）
EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_MODEL=text-embedding-3-small
EMBEDDING_API_KEY=******
EMBEDDING_DIMENSIONS=1536
```

若使用 1024 维模型，必须同时修改 schema、重建迁移与全部向量，不能只改环境变量。

## 三、构建

```bash
cd /var/www/lab-api   # 或仓库根目录
pnpm install --frozen-lockfile
pnpm --filter @ai-lab/rag build
pnpm --filter @ai-lab/ai-core build
pnpm --filter @ai-lab/api build
pnpm --filter @ai-lab/web build
```

## 四、数据库迁移

本周新增 4 个迁移，必须按文件名顺序执行：

```text
20261206090000_add_knowledge_bases          # 知识库 + 文档归属 + 任务表
20261206093000_add_document_storage_path    # documents.storagePath
20261206100000_add_knowledge_base_members   # 成员与角色
20261206103000_add_knowledge_query_logs     # 查询指标
```

执行：

```bash
pnpm --filter @ai-lab/api db:deploy
```

迁移行为说明：

- `add_knowledge_bases` 会取最早注册用户创建 `kb_default`「默认知识库」，把历史文档归档进去；
- 回填完成后才把 `documents.knowledgeBaseId` 收紧为 `NOT NULL`；
- 若出现「有文档但没有用户」的异常数据，迁移会失败并回滚整个事务，而不是写入无归属文档；
- 所有迁移都是**增量**的，回滚代码不需要回滚 schema。

部署前先备份：

```bash
pg_dump "$DATABASE_URL" > backup-$(date +%Y%m%d-%H%M%S).sql
```

## 五、目录与权限

```bash
mkdir -p /var/www/lab-api/uploads
chown -R ubuntu:ubuntu /var/www/lab-api/uploads
chmod 750 /var/www/lab-api/uploads
```

`uploads/` 已在 `.gitignore` 中；它是临时区，处理成功即删除，不需要单独备份，但要监控磁盘占用。

## 六、重启服务

```bash
sudo systemctl restart lab-api
sudo systemctl is-active lab-api
sudo journalctl -u lab-api -n 50 --no-pager
```

日志中应看到：

```text
入库 worker 已启动，轮询间隔 1000ms
```

## 七、冒烟验证

```text
GET  /lab/api/health                  → 200
GET  /lab/                            → 200
GET  /lab/docs                        → 200
```

业务闭环：

1. 登录获取 Token；
2. 创建知识库；
3. 上传 PDF / Markdown，期望 `202` 且返回 `documentId`、`taskId`；
4. 轮询 `/status`，期望 `QUEUED → PROCESSING → SUCCEEDED`，文档变为 `READY`；
5. 调用 `/search`，期望命中片段相似度高于阈值；
6. 调用 `/ask`，期望回答含 `[S1]` 引用；无资料时返回固定拒答句；
7. 调用 `/metrics?days=7`，期望出现刚才的查询记录与 Token 用量。

完整 curl 流程见 [day6-项目一验收.md](computer://d:\StudyAI\ai-fullstack-lab\docs\week7\day6-项目一验收.md) 第五节。

## 八、常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| worker 每秒报 `ingestion_tasks` 不存在 | 未迁移就重启 | 先 `db:deploy` 再重启 |
| 上传返回 503 `KNOWLEDGE_EMBEDDING_UNAVAILABLE` | Embedding 未配置 | 配置密钥并重启 |
| 上传返回 400 `KNOWLEDGE_INVALID_FILE` | 文件头与扩展名不符 | 确认文件未改扩展名 |
| 文档一直 `QUEUED` | worker 被禁用或进程未起 | 检查 `INGESTION_WORKER_ENABLED` 与进程 |
| 文档 `FAILED`，错误码 `KNOWLEDGE_PARSE_FAILED` | 文件损坏或加密 PDF | 换文件重试，必要时解密 |
| 检索命中为空但文档 READY | 阈值过高或查询不匹配 | 降低阈值 / 开启查询改写 |
| 迁移卡在 `SET NOT NULL` | 存在无用户归属的历史文档 | 手工指定归属后重跑迁移 |

## 九、回滚

```bash
cd /var/www/lab-api
git checkout <上一版本>
pnpm install --frozen-lockfile
pnpm --filter @ai-lab/api build
sudo systemctl restart lab-api
```

schema 是增量变更，旧代码可以继续运行；如需回滚数据库，使用第四节备份恢复，并注意会丢失迁移后产生的知识库数据。

## 十、运维建议

- 单实例部署：worker 与 API 同进程，一次只处理一个任务；
- 多实例部署：任务抢占由条件更新保证不重复，但 Embedding 配额需要统一评估；
- 指标表按天增长，建议每周归档 `knowledge_query_logs` 中 30 天前的数据；
- `uploads/` 出现长期文件，说明有任务卡在中间态，应检查 `PROCESSING` 超时任务。
