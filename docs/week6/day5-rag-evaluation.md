# Week 6 Day 5：RAG 评估

> 目标：准备 30 条问答基准集，记录检索命中、引用正确率、忠实度与回答质量，并把失败定位到具体环节。
>
> 产物：30 条基准数据、可复用评估器、评估报告、5 项新增测试。

## 一、为什么不能只看「回答像不像」

RAG 失败可能发生在不同层：

```text
解析/切片 → 检索 → Prompt/引用 → 模型忠实度 → 回答是否切题
```

如果相关片段根本没被召回，模型再会回答也只能拒答或编造；如果检索正确但引用错了，问题在引用约束，而不是向量库。因此评估必须逐层记录，不能只给一个总分。

## 二、指标体系

| 指标 | 计算方式 | 数据来自 |
| --- | --- | --- |
| Hit@K | Top-K 中是否至少有一个相关片段 | 程序计算 |
| Recall@K | 被召回的相关片段数 / 标注相关片段总数 | 程序计算 |
| 引用正确率 | 非拒答中，有引用、无未知编号且全部指向相关片段的比例 | 程序计算 |
| 引用精确率 | 相关且存在的引用数 / 全部引用数；无引用记 0 | 程序计算 |
| 忠实度 | 回答事实是否被本次资料支持 | 人工标签 |
| 回答相关性 | 是否真正回应用户问题 | 人工标签 |
| 回答质量 | 0 错误、1 部分正确、2 完整正确，汇总时除以 2 | 人工标签 |

拒答没有引用，因此不进入引用正确率分母；但如果它本该召回资料，仍会被定位成检索失败。

**字符串重合度不能代替忠实度。** 模型可能用与原文很相似的措辞说出错误数字，也可能用完全不同的措辞正确表达同一事实。

## 三、30 条基准集

每条数据包含：

- `query`：用户问题；
- `referenceAnswer`：人工参考答案；
- `relevantChunkIds`：相关切片标注；
- `scores`：本次离线检索使用的合成相似度；
- `mockAnswer`：用于走通引用解析与评估的固定回答；
- `labels`：忠实度、相关性、0/1/2 质量标签，未单独覆盖时使用默认合格标签。

基准集覆盖差旅、考勤、采购、IT、资产与信息安全六类问题，并故意保留 10 个失败案例：4 个检索失败、3 个引用失败、2 个忠实度失败、1 个回答相关性失败。

数据：[rag-benchmark.json](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/evals/datasets/rag-benchmark.json)

## 四、评估结果

运行：

```bash
pnpm --filter @ai-lab/rag eval:rag
```

Top-3 汇总：

| 指标 | 结果 |
| --- | ---: |
| Hit@3 | 86.7% |
| Recall@3 | 86.7% |
| 引用正确率（26 条非拒答） | 88.5% |
| 引用精确率 | 88.5% |
| 忠实度 | 93.3% |
| 回答相关性 | 96.7% |
| 平均回答质量 | 86.7% |
| 全链路通过率 | 66.7% |
| 未知引用编号 | 1 个 |

失败分布：检索 4、引用 3、忠实度 2、回答质量 1，通过 20。

报告：[rag-evaluation.md](computer://d:\StudyAI\ai-fullstack-lab\packages\rag\reports\rag-evaluation.md)

## 五、失败如何转成改进

| 案例 | 定位 | 下一步 |
| --- | --- | --- |
| q02、q08、q14、q22 | 相关片段未召回 | 检查改写、同义词、K 与阈值，不先改生成 Prompt |
| q05 | 把正确事实引到错误来源 | 检查引用编号与 chunkId 映射 |
| q11 | 回答正确但漏引用 | 加强「每个事实结论后标注」约束 |
| q17 | 虚构 `[S9]` | 保留 `unknownSourceIds`，生成后校验并记录 |
| q07、q19 | 数字/结论与资料冲突 | 加强只依据资料约束，人工复核高风险的数字 |
| q20 | 回答了年假天数，没回答是否需提前申请 | 增加回答相关性评审，不能只检查检索命中 |

Day 4 的 multi-query 与 Rerank 不应盲目上线：当前只有 4 个检索失败，应先用真实数据确认失败是否由查询漂移或候选排序造成，再决定增加哪一层复杂度。

## 六、实现位置

| 文件 | 职责 |
| --- | --- |
| [types.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/src/evaluation/types.ts) | 评估输入、人工标签、单案例与汇总类型 |
| [evaluate.ts](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/src/evaluation/evaluate.ts) | Hit/Recall、引用、质量指标与失败环节定位 |
| [evaluate-rag-benchmark.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/scripts/evaluate-rag-benchmark.cjs) | 执行 30 条基准并生成报告 |
| [evaluation.test.cjs](file:///d:/StudyAI/ai-fullstack-lab/packages/rag/tests/evaluation.test.cjs) | 指标、拒答、错误引用与失败分类测试 |

失败定位顺序固定为：**检索 → 引用 → 忠实度 → 回答质量**。这样不会在资料未召回时，误把问题归到模型生成。

## 七、验证边界

- RAG：64/64 测试通过，其中 Day 5 新增 5 项；
- API：94/94 测试通过；
- 全仓库 lint 0 error，typecheck、build 通过；
- 当前结果来自合成检索分数、固定 mockAnswer 与人工标签，不是线上真实质量结论。

配置 Embedding 后，应把 `mockAnswer` 替换为 `/knowledge/ask` 的实际回答，并使用真实向量库命中重新生成报告。Day 6 将基于这些失败分类完成 RAG 问答 API、检索调试页面与改进记录验收。
