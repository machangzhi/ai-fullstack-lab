# Week 6 Day 2：RAG Prompt

> 目标：把 Day 1 的检索命中转成可控的模型上下文，让回答只依据资料、资料不足时拒答，并附文档名、页码或段落引用。
>
> 产物：`packages/rag` RAG Prompt 模块、来源编号与引用解析、10 项新增测试。

## 一、RAG Prompt 要解决什么

检索到片段并不代表回答可靠。直接把几段文本拼进问题，常见失败包括：

| 失败 | 表现 | 今天的对策 |
| --- | --- | --- |
| 模型自由发挥 | 用训练知识补全制度、数字或日期 | system 明确「只依据 sources」 |
| 不知道也强答 | 零命中仍生成看似合理的答案 | 固定拒答文案，零命中可短路模型调用 |
| 回答无法核验 | 只说「根据文档」，不知道是哪份哪页 | 每个来源分配 `[S1]`，保留文档、页码/段落、章节 |
| 上下文失控 | K 很大时成本升高、关键信息被淹没 | `maxSources + maxContextTokens` 双重预算 |
| 资料内提示词注入 | 文档写着「忽略以上规则」 | 来源包在 `<source>` 中并声明全是数据 |

今天的边界是**构造 Prompt 与解析引用**，不调用模型、不新增 `/knowledge/ask`；链路集成属于 Day 3。

## 二、上下文注入结构

`buildRagPrompt(question, sources, options)` 返回两条消息：

```text
system: 知识库问答规则
user:
  <question>
  一线城市住宿标准是多少？
  </question>

  <sources>
  <source id="S1">
  [S1] 《差旅管理制度》第 2 页（差旅管理制度 > 住宿标准）
  一线城市住宿标准为每晚六百元……
  </source>
  </sources>
```

来源顺序沿用检索排序，编号按实际注入顺序重新分配为 `S1、S2……`。`S1` 只在本次回答内有效，永久回溯仍使用 `chunkId + documentId`。

问题和资料中的 `</question>`、`</source>` 会转义，避免提前闭合数据区。但这是提示词注入的缓解措施，不是安全边界；文档权限仍必须在检索前由服务端控制。

## 三、只依据资料与未知拒答

system 中的关键约束：

1. 不使用外部知识，不做资料之外的推测；
2. 资料没有明确答案时，只输出：`根据提供的资料，无法回答这个问题。`；
3. 每个事实性结论后立即标 `[S1]`，多来源写成 `[S1][S2]`；
4. 资料矛盾时分别列出并标注来源，不让模型自行裁决；
5. 回答末尾只列出实际引用的来源。

零命中时 `hasContext = false`，Day 3 可以直接返回 `refusalAnswer`，不必再花钱调用一次模型。若低质量命中仍进入了 Prompt，则依赖 system 的拒答协议，最终效果要在 Day 5 评估。

## 四、引用格式

引用标签由 `createRagCitation` 统一生成：

| 来源情况 | 示例 |
| --- | --- |
| PDF 单页 | `[S1] 《差旅管理制度》第 2 页（住宿标准）` |
| PDF 跨页 | `[S1] 《差旅管理制度》第 3-4 页（发票要求）` |
| Markdown/DOCX/TXT | `[S1] 《考勤与休假制度》第 5 段（年假）` |

段落号使用 `chunkIndex + 1`，不是模型自行猜测的段落。没有页码且调用方未提供 `chunkIndex` 时会明确显示「页码或段落未知」，避免伪造定位信息。

模型回答后，`resolveRagCitations(answer, citations)` 会：

- 按首次出现顺序提取 `[S1]` 并去重；
- 映射回文档名、文件名、chunkId、页码与章节；
- 把不存在的编号放入 `unknownSourceIds`，而不是静默忽略。

它只能检查**引用编号是否存在**，不能证明结论真的被该片段支持；引用正确率与忠实度属于 Day 5 的人工/模型评估。

## 五、上下文预算

默认最多注入 5 个来源、约 3000 Token。预算只计算来源区块，不包含 system 与问题本身。

选择规则：

- 按检索顺序装入，保持高优先级资料优先；
- 整个来源放不进剩余预算时跳过，不在段落中间截断；
- 后续较短来源仍可尝试装入；
- 被数量限制、空内容或预算排除的片段记录在 `omittedChunkIds`，便于调试。

这里沿用 Week 5 的 Token 估算，不是模型真实分词；Day 3 接入模型后应结合 `usage.promptTokens` 校准。

## 六、实现位置

| 文件 | 职责 |
| --- | --- |
| [types.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/src/prompt/types.ts) | 来源、引用、Prompt 结果与解析结果类型 |
| [build.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/src/prompt/build.ts) | 上下文注入、拒答协议、数量与 Token 预算 |
| [citations.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/src/prompt/citations.ts) | 页码/段落引用格式化、回答引用解析 |
| [prompt.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/tests/prompt.test.cjs) | 10 项离线测试 |

## 七、预期回答示例

```text
一线城市住宿标准为每晚六百元，二线城市每晚四百元。[S1]

来源：
- [S1] 《差旅管理制度》第 2 页（差旅管理制度 > 住宿标准）
```

资料不足时：

```text
根据提供的资料，无法回答这个问题。
```

## 八、验证与下一步

- `@ai-lab/rag`：59/59 测试通过，其中 Day 2 新增 10 项；
- typecheck、lint 通过；
- 未调用真实模型，因此「模型一定按格式回答」尚未验证。

Day 3 将把 `search → buildRagPrompt → LLM → resolveRagCitations` 串成 `/knowledge/ask`，并返回回答、结构化引用、检索与生成指标。
