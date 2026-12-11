#!/usr/bin/env node
/**
 * 文件作用：运行 30 条 RAG 问答基准并生成评估报告（Week 6 Day 5）。
 *
 * 当前使用合成相似度、固定 mockAnswer 与人工标签，完整执行检索、Prompt、
 * 引用解析和指标计算，不调用真实模型。替换为真实检索/生成结果时可复用同一评估器。
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  RAG_REFUSAL_ANSWER,
  buildRagPrompt,
  evaluateRagCase,
  resolveRagCitations,
  searchCandidates,
  summarizeRagEvaluations,
} = require('../dist/index.js');

const datasetDir = path.join(__dirname, '..', 'evals', 'datasets');
const reportPath = path.join(__dirname, '..', 'reports', 'rag-evaluation.md');
const dataset = JSON.parse(fs.readFileSync(path.join(datasetDir, 'rag-benchmark.json'), 'utf8'));
const corpusDataset = JSON.parse(fs.readFileSync(path.join(datasetDir, dataset.corpusDataset), 'utf8'));

function validate(data, corpus) {
  if (!Array.isArray(data.cases) || data.cases.length !== 30) {
    throw new Error(`基准集必须恰好 30 条，实际 ${data.cases?.length ?? 0}`);
  }
  const ids = new Set(corpus.map((item) => item.chunkId));
  const caseIds = new Set();
  for (const testCase of data.cases) {
    if (caseIds.has(testCase.id)) throw new Error(`重复案例 ID：${testCase.id}`);
    caseIds.add(testCase.id);
    if (!testCase.query?.trim() || !testCase.referenceAnswer?.trim() || !testCase.mockAnswer?.trim()) {
      throw new Error(`${testCase.id} 缺少问题、参考答案或 mockAnswer`);
    }
    for (const id of testCase.relevantChunkIds ?? []) {
      if (!ids.has(id)) throw new Error(`${testCase.id} 未知相关片段 ${id}`);
    }
  }
}

function candidatesFor(testCase, corpus) {
  return corpus.map((item) => ({
    ...item,
    page: item.page ?? null,
    similarity: testCase.scores[item.chunkId] ?? 0.05,
  }));
}

function percent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

const stageNames = {
  retrieval: '检索',
  citation: '引用',
  faithfulness: '忠实度',
  answer: '回答质量',
  pass: '通过',
};

validate(dataset, corpusDataset.corpus);

const results = dataset.cases.map((testCase) => {
  const hits = searchCandidates(candidatesFor(testCase, corpusDataset.corpus), testCase.query, {
    topK: dataset.topK,
  });
  const prompt = buildRagPrompt(testCase.query, hits, { maxSources: dataset.topK });
  const resolved = resolveRagCitations(testCase.mockAnswer, prompt.citations);
  const evaluation = evaluateRagCase({
    relevantChunkIds: testCase.relevantChunkIds,
    retrievedChunkIds: hits.map((hit) => hit.chunkId),
    citedChunkIds: resolved.citations.map((citation) => citation.chunkId),
    unknownCitationCount: resolved.unknownSourceIds.length,
    refused: testCase.mockAnswer === RAG_REFUSAL_ANSWER,
    labels: { ...dataset.defaultLabels, ...testCase.labels },
  });
  return { testCase, evaluation, resolved };
});

const summary = summarizeRagEvaluations(
  results.map((item) => item.evaluation),
  results.reduce((sum, item) => sum + item.resolved.unknownSourceIds.length, 0),
);

const lines = [
  '# Week 6 Day 5：RAG 评估报告',
  '',
  `> 30 条问答基准，Top-${dataset.topK}。当前为合成检索分数、固定 mockAnswer 与人工标签；不代表真实模型效果。`,
  '',
  '## 汇总指标',
  '',
  '| 指标 | 结果 |',
  '| --- | ---: |',
  `| Hit@${dataset.topK} | ${percent(summary.hitRate)} |`,
  `| Recall@${dataset.topK} | ${percent(summary.recallAtK)} |`,
  `| 引用正确率（${summary.citationCaseCount} 条非拒答） | ${percent(summary.citationCorrectRate)} |`,
  `| 引用精确率 | ${percent(summary.citationPrecision)} |`,
  `| 忠实度 | ${percent(summary.faithfulnessRate)} |`,
  `| 回答相关性 | ${percent(summary.answerRelevanceRate)} |`,
  `| 平均回答质量（0~1） | ${percent(summary.averageQuality)} |`,
  `| 全链路通过率 | ${percent(summary.passRate)} |`,
  `| 未知引用编号 | ${summary.unknownCitationCount} 个 |`,
  '',
  '## 失败环节分布',
  '',
  '| 环节 | 数量 |',
  '| --- | ---: |',
  `| 检索 | ${summary.failures.retrieval} |`,
  `| 引用 | ${summary.failures.citation} |`,
  `| 忠实度 | ${summary.failures.faithfulness} |`,
  `| 回答质量 | ${summary.failures.answer} |`,
  `| 通过 | ${summary.caseCount - Object.values(summary.failures).reduce((sum, value) => sum + value, 0)} |`,
  '',
  '## 逐条结果',
  '',
  '| ID | 问题 | Hit | Recall | 引用 | 忠实 | 相关 | 质量 | 定位 |',
  '| --- | --- | ---: | ---: | --- | --- | --- | ---: | --- |',
  ...results.map(({ testCase, evaluation }) => {
    const citation = evaluation.citationCorrect === null ? '—' : evaluation.citationCorrect ? '正确' : '错误';
    return `| ${testCase.id} | ${testCase.query} | ${evaluation.hit ? 1 : 0} | ${percent(evaluation.recallAtK)} | ${citation} | ${evaluation.faithful ? '是' : '否'} | ${evaluation.answerRelevant ? '是' : '否'} | ${evaluation.quality}/2 | ${stageNames[evaluation.failureStage]} |`;
  }),
  '',
  '## 改进记录',
  '',
  '- 检索失败：q02、q08、q14、q22。优先检查查询改写、同义词与阈值，不应先改生成 Prompt。',
  '- 引用失败：q05 错引、q11 漏引、q17 虚构编号。应保留 unknownSourceIds，并在生成后校验引用。',
  '- 忠实度失败：q07、q19 的数字和结论与资料冲突。需要加强「只依据资料」约束并人工复核。',
  '- 回答相关性失败：q20 回答了年假天数而非是否提前申请。检索正确不代表回答了问题。',
  '',
  '## 指标边界',
  '',
  '- Hit@K 只要求任一相关片段出现；Recall@K 考虑标注的全部相关片段。',
  '- 引用正确率检查编号存在且指向相关片段，不证明每句话都被支持。',
  '- 忠实度、相关性和 0/1/2 质量分来自人工标签；不能由字符串重合度替代。',
  '- 本报告用于验证评估流程。真实验收需把 mockAnswer 替换为 `/knowledge/ask` 的实际输出，并重新计算检索分数。',
  '',
];

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, lines.join('\n'), 'utf8');
console.log(JSON.stringify(summary, null, 2));
console.log(`报告：${reportPath}`);
