# Week 7 Day 4：权限与隔离

> 目标：给知识库加上成员与角色，并确保任何检索都不可能越过用户的可访问范围。
>
> 结论：角色矩阵覆盖读/写/管理；检索范围由服务端计算并强制下推到 SQL；无权限时不再退化成全库检索。

## 一、角色模型

```text
KnowledgeBase.ownerId  ──▶ OWNER（隐式，不落成员表）
KnowledgeBaseMember    ──▶ VIEWER / EDITOR
```

OWNER 不写入成员表，避免出现「两个所有者」或「所有者被误删」；成员表只表达被授权者。

| 操作 | VIEWER | EDITOR | OWNER |
| --- | :---: | :---: | :---: |
| 查看知识库、文档列表 | ✅ | ✅ | ✅ |
| 检索 / 问答 | ✅ | ✅ | ✅ |
| 查看任务状态 | ✅ | ✅ | ✅ |
| 上传文档 | ❌ | ✅ | ✅ |
| 删除文档 | ❌ | ✅ | ✅ |
| 删除知识库 | ❌ | ❌ | ✅ |
| 查看成员 | ✅ | ✅ | ✅ |
| 添加 / 移除成员 | ❌ | ❌ | ✅ |

## 二、错误语义

| 情况 | 返回 | 原因 |
| --- | --- | --- |
| 不是成员、也不是所有者 | `404 KNOWLEDGE_BASE_NOT_FOUND` | 不泄露资源是否存在 |
| 是 VIEWER 但尝试写操作 | `403 KNOWLEDGE_ACCESS_DENIED` | 对方已知资源存在，403 更准确 |
| 添加不存在的用户 | `404 KNOWLEDGE_MEMBER_USER_NOT_FOUND` | — |
| 重复添加成员 | `409 KNOWLEDGE_MEMBER_EXISTS` | — |
| 把所有者加为成员 | `400 KNOWLEDGE_MEMBER_INVALID` | — |

## 三、检索强制隔离

过去 `knowledgeBaseId` 只是可选过滤，不传就会检索全库。现在改为服务端计算范围：

```text
POST /knowledge/search | /knowledge/ask
  ├─ 传了 knowledgeBaseId → 校验读权限 → 范围 = [该知识库]
  └─ 未传              → 范围 = 当前用户全部可访问知识库
                          （自有 + 被授权）
```

范围一路传到 SQL：

```sql
WHERE d."status" = 'READY'
  AND d."knowledgeBaseId" IN ($1, $2, ...)
```

当范围为空时：

- 不调用 Embedding（省成本）；
- 直接返回空结果与 `embeddingModel: "none"`；
- **不会**因为参数缺失而回退成全库检索。

问答链路复用同一份 `SearchKnowledgeInput`，因此 `/knowledge/ask` 自动继承隔离，无需另写一套过滤。

## 四、接口

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| GET | `/knowledge/bases` | 登录（返回自有 + 被授权，附 `role`） |
| GET | `/knowledge/bases/:id` | VIEWER+ |
| POST | `/knowledge/bases` | 登录 |
| DELETE | `/knowledge/bases/:id` | OWNER |
| GET | `/knowledge/bases/:id/documents` | VIEWER+ |
| DELETE | `/knowledge/bases/:id/documents/:docId` | EDITOR+ |
| POST | `/knowledge/documents` | EDITOR+ |
| GET | `/knowledge/bases/:id/documents/:docId/status` | VIEWER+ |
| POST | `/knowledge/search`、`/knowledge/ask` | 按可访问范围自动过滤 |
| GET | `/knowledge/bases/:id/members` | VIEWER+ |
| POST | `/knowledge/bases/:id/members` | OWNER |
| DELETE | `/knowledge/bases/:id/members/:userId` | OWNER |

### 添加成员

```json
{ "email": "alice@example.com", "role": "VIEWER" }
```

只接受已注册用户邮箱；角色仅 `VIEWER` / `EDITOR`。

## 五、前端配合

知识库列表返回 `role`，页面据此收敛操作：

- `OWNER`：显示删除知识库按钮；
- `EDITOR`：可以上传、删除文档；
- `VIEWER`：隐藏上传与删除，显示「只读角色」提示。

前端隐藏只是体验优化，真正的权限判断全部在后端；直接调用接口同样会被拒绝。

## 六、实现位置

| 文件 | 职责 |
| --- | --- |
| [schema.prisma](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/schema.prisma) | `KnowledgeBaseRole`、`KnowledgeBaseMember` |
| [migration.sql](file:///d:/StudyAI/ai-fullstack-lab/apps/api/prisma/migrations/20261206100000_add_knowledge_base_members/migration.sql) | 成员表、唯一索引与外键 |
| [knowledge-base.service.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge-base.service.ts) | 角色解析、读写管理权限、成员 CRUD、可访问范围 |
| [knowledge.controller.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/knowledge.controller.ts) | 成员接口与 `resolveScope` |
| [vector-store.sql.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/api/src/modules/knowledge/vector-store.sql.ts) | `knowledgeBaseId IN (...)` 过滤 |
| [KnowledgeBaseView.vue](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/views/KnowledgeBaseView.vue) | 按角色收敛操作 |

## 七、验证

- API：134/134 通过（Day 4 新增 8 项权限测试、1 项范围过滤测试）；
- 新增覆盖：
  - VIEWER 可读、删除文档 403；
  - EDITOR 可删文档、删知识库 403；
  - 非成员 404；
  - 空范围不调用 Embedding；
  - `IN` 过滤为参数化 SQL；
  - 添加成员、重复 409、所有者不可加入、成员列表含 OWNER；
- 全仓库 lint 0 error，typecheck、build 通过。

## 八、限制

- 没有组织/租户层级：当前隔离粒度是「用户 + 知识库成员」，多租户需要再加 `tenantId` 与组织成员表；
- 成员管理只提供接口，管理界面留到后续；
- 角色只有 VIEWER / EDITOR，没有「按文档授权」或「按标签授权」；
- 检索范围按知识库 ID 列表拼接，知识库数量很多时应改为子查询或 `EXISTS`；
- 迁移尚未在本地执行（无可用 PostgreSQL），部署时需 `db:deploy`。
