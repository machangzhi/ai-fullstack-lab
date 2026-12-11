# Week 7 Day 3：前端知识库管理

> 目标：把 Day 1 的知识库模型与 Day 2 的异步任务，变成用户能操作、能观察的界面。
>
> 产物：知识库管理页 `/knowledge/bases`、6 个新 API 封装、状态轮询与失败原因查看。

## 一、页面结构

```text
┌──────────────────────────────────────────────────────────┐
│  Week 07 · 知识库产品化                        [Day 3]   │
│  知识库管理                                              │
├──────────────────┬───────────────────────────────────────┤
│ 知识库 (2)        │  规章制度库                    12 篇    │
│ ┌──────────────┐ │  [上传文档] [全部状态▾] [搜索] [刷新]  │
│ │ 新库名称      │ │  ┌─────────────────────────────────┐  │
│ │ 说明（可选）  │ │  │ 差旅制度  [可检索]               │  │
│ │ [创建]        │ │  │ travel.pdf · PDF · 1.2 万字 ... │  │
│ └──────────────┘ │  └─────────────────────────────────┘  │
│ ▸ 规章制度库  12 │  ┌─────────────────────────────────┐  │
│ ▸ 产品文档     3 │  │ 采购流程  [处理失败]  [查看原因] │  │
└──────────────────┴───────────────────────────────────────┘
```

左侧是知识库的创建与选择，右侧只管理当前知识库的文档。选择关系由 `selectedBaseId` 单向驱动，避免两个面板各自维护一份数据。

## 二、状态与轮询

文档有三种状态，页面上映射成用户能理解的文案：

| 文档状态 | 任务状态 | 展示 |
| --- | --- | --- |
| `PENDING` | `QUEUED` | 排队中 |
| `PENDING` | `PROCESSING` | 处理中 |
| `READY` | `SUCCEEDED` | 可检索 |
| `FAILED` | `FAILED` | 处理失败 + 查看原因 |

轮询规则：

1. 列表中存在 `PENDING` 文档时，每 2 秒并行查询这些文档的 `/status`；
2. 有文档离开 `PENDING` 时刷新一次列表，拿到切片数和最新状态；
3. 全部进入终态后清除定时器；
4. 切换知识库或组件卸载时清理定时器。

没有采用「上传后一直轮询固定时长」：那样会在文档很快完成时产生多余请求，也会在长时间任务中提前停掉。按列表状态决定轮询生命周期更直接。

## 三、上传交互

```text
选择文件 → POST /knowledge/documents (multipart)
        → 202 { documentId, taskId }
        → 提示「已入队」
        → 刷新列表 → 2 秒轮询状态
```

- 文件选择由隐藏的 `<input type="file">` 承担，按钮只负责触发，样式与页面一致；
- 上传期间禁用按钮，防止重复点击产生多份任务；
- 失败时展示后端稳定错误码；`EMBEDDING` 相关错误额外提示「配置密钥后重新上传」。

### multipart 的一个细节

axios 实例默认 `Content-Type: application/json`。直接提交 `FormData` 会丢失 boundary，服务端无法解析。因此在[请求拦截器](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/api/client.ts)中对 `FormData` 删除该头，让浏览器自动生成：

```ts
if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
  config.headers.delete('Content-Type');
}
```

## 四、失败原因查看

列表接口只返回文档状态，不返回任务错误。失败文档点「查看原因」时才请求 `/status`，把 `errorCode` 与 `errorMessage` 展开在卡片下方。

这样做的好处是列表响应保持轻量；代价是失败详情需要一次额外请求，但只发生在用户主动查看时。

## 五、API 封装

[knowledge.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/api/knowledge.ts) 新增：

| 方法 | 用途 |
| --- | --- |
| `listKnowledgeBases` | 知识库列表 |
| `createKnowledgeBase` | 创建 |
| `deleteKnowledgeBase` | 删除（级联文档与切片） |
| `listKnowledgeDocuments` | 文档分页、状态、关键词 |
| `deleteKnowledgeDocument` | 删除文档 |
| `uploadKnowledgeDocument` | multipart 上传 |
| `getIngestionStatus` | 任务状态查询 |

[client.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/api/client.ts) 增加 `apiDelete`、`apiUpload` 两个简写，仍复用 JWT、401 刷新与统一错误拆壳。

## 六、实现位置

| 文件 | 职责 |
| --- | --- |
| [KnowledgeBaseView.vue](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/views/KnowledgeBaseView.vue) | 知识库与文档管理界面 |
| [knowledge.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/api/knowledge.ts) | 类型与请求封装 |
| [client.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/api/client.ts) | FormData 处理、DELETE/上传简写 |
| [router/index.ts](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/router/index.ts) | `/knowledge/bases` 路由与登录守卫 |
| [App.vue](file:///d:/StudyAI/ai-fullstack-lab/apps/web/src/App.vue) | 顶部「知识库」导航 |

## 七、验证

- `vue-tsc --noEmit` 通过；
- Vite 构建通过，新页面独立分包（约 8.5KB JS + 5.4KB CSS）；
- ESLint 对新增文件 0 error（仅项目既有的模板格式 warning 规则）；
- 浏览器验证：未登录访问 `/knowledge/bases` 跳转 `/login?redirect=/knowledge/bases`，登录表单与「知识库」导航均正常。

## 八、限制

- 没有做真实登录后的端到端验收：本地缺少可连接的 PostgreSQL 与 Embedding 密钥；
- 上传没有进度条，只有「上传中」状态；大文件依赖浏览器自身的上传进度；
- 轮询是固定 2 秒，没有退避；文档很多时可改为只查任务表的分页接口；
- 删除使用 `window.confirm`，后续可替换为页面内确认弹窗。
