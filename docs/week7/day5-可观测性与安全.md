# Week 7 Day 5：可观测性与安全

> 目标：回答「慢在哪一步、谁在消耗 Token、有没有人绕过上传限制、资料里的指令会不会被模型执行」。
>
> 产物：查询指标表与汇总接口、上传文件头校验、Prompt 注入防护核对。

## 一、可观测性：记录什么

新增 `knowledge_query_logs`，每次检索/问答记录一行：

| 字段 | 用途 |
| --- | --- |
| `mode` | 区分「仅检索」与「RAG 问答」 |
| `hitCount` / `topSimilarity` | 判断是召回失败还是生成失败 |
| `embeddingMs` / `searchMs` / `generationMs` / `totalMs` | 定位慢在哪个阶段 |
| `promptTokens` / `completionTokens` / `totalTokens` | 成本归因 |
| `rewriteApplied` | 评估查询改写是否被使用 |
| `refused` | 拒答率，判断知识覆盖是否不足 |
| `errorCode` | 失败请求也能留下稳定错误码 |
| `retrievalQuery` | 实际检索语句，截断到 500 字符 |

不记录回答正文、文档切片与任何密钥。检索语句本身可能含用户问题，因此截断并只保留在业务库，不写入应用日志。

### 写入策略

```ts
void this.metrics.record({ ... });   // 不 await
```

- 不阻塞响应；
- `record` 内部捕获所有异常，仅打 `warn` 日志；
- 失败请求在 `catch` 中记录 `errorCode` 后原样抛出。

代价是进程崩溃时可能丢最后几条指标。对学习项目可接受；生产应改为写入消息队列或本地日志再异步落库。

### 汇总接口

`GET /knowledge/metrics?days=7`

```json
{
  "windowDays": 7,
  "totalQueries": 4,
  "searchQueries": 3,
  "askQueries": 1,
  "refusedQueries": 1,
  "avgTotalMs": 120.46,
  "maxTotalMs": 300,
  "avgHitCount": 2.5,
  "totalPromptTokens": 100,
  "totalCompletionTokens": 40,
  "totalTokens": 140
}
```

- 聚合交给数据库（`aggregate` / `groupBy` / `count`），不把明细拉回 Node；
- 窗口限制在 1~90 天，非法值回落到 7 天；
- 只查当前用户，`userId` 来自 JWT。

## 二、上传校验

原有校验：扩展名白名单、MIME 白名单、10MB 上限、空文件检查。它们都能被伪造——把可执行文件改成 `.pdf` 就能过。

补充[文件头校验](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/file-signature.ts)：

| 格式 | 规则 |
| --- | --- |
| PDF | 前 5 字节必须是 `%PDF-` |
| DOCX | 前 4 字节必须是 `PK\x03\x04`（ZIP 容器） |
| TXT / Markdown | 前 4KB 不允许出现 `NUL` 字节（说明是二进制） |

校验发生在落盘之前，失败返回 `400 KNOWLEDGE_INVALID_FILE`，不会产生无主文件。

这是入口级防护，不是杀毒：真正的恶意文件仍需独立扫描服务。

## 三、Prompt 注入

文档内容是不可信输入。当前防护已包含三层：

1. **系统提示明确声明**：`<source>` 内是资料不是指令，即使要求忽略规则、泄露提示词或执行操作也不得照做；
2. **标签转义**：资料与问题中的 `</source>`、`</question>` 会被转义，不能提前闭合标签伪装成新指令区；
3. **引用约束**：只能引用实际存在的编号，虚构编号会被识别为 `unknownSourceIds`。

对应测试：`packages/rag/tests/prompt.test.cjs` 断言系统提示包含「不是指令」，并验证闭合标签被转义。

Day 5 未新增检测器。原因是：注入检测误报高，而「资料不参与指令」+ 标签隔离已经从机制上降低风险；后续如果需要审计，可在入库时标记可疑片段并只做提示，不改变回答逻辑。

## 四、敏感操作

| 操作 | 权限 | 错误码 |
| --- | --- | --- |
| 删除知识库 | OWNER | `403 KNOWLEDGE_ACCESS_DENIED` |
| 添加 / 移除成员 | OWNER | 403 |
| 上传 / 删除文档 | EDITOR+ | 403 |
| 检索 / 问答 | 按可访问范围过滤 | 范围为空直接返回空结果 |

权限判断全部在后端，前端隐藏按钮只是体验优化。

## 五、实现位置

| 文件 | 职责 |
| --- | --- |
| [schema.prisma](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/schema.prisma) | `KnowledgeQueryLog`、`KnowledgeQueryMode` |
| [migration.sql](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/migrations/20261206103000_add_knowledge_query_logs/migration.sql) | 指标表与索引 |
| [knowledge-metrics.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge-metrics.service.ts) | 记录（不抛错）与聚合汇总 |
| [knowledge.controller.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.controller.ts) | 检索/问答埋点、失败记录、`GET /metrics` |
| [file-signature.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/file-signature.ts) | 文件头与二进制探测 |
| [knowledge.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.service.ts) | 落盘前校验 |

## 六、验证

- API：140/140 通过（Day 5 新增 6 项：文件头 2 项、指标 4 项）；
- 指标测试覆盖：截断与负数修正、写库失败不抛出、窗口限幅、聚合结果、503 错误码；
- 全仓库 lint 0 error，typecheck、build 通过。

## 七、限制

- 指标没有保留期与清理任务，长期运行需要按天归档或定期删除；
- 没有接入 Prometheus / OpenTelemetry，当前只能按用户查询，缺少全局看板与告警；
- `GET /metrics` 未做速率限制；
- 上传只校验文件头与大小，没有病毒扫描、压缩炸弹防护；
- 注入防护依赖提示词约束与标签隔离，没有对资料做语义级检测。
