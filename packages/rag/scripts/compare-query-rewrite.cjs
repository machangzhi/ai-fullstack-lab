#!/usr/bin/env node
/**
 * 文件作用：对 15 个问题比较 query rewrite 前后的召回效果（Week 6 Day 4）。
 *
 * 数据集中的相似度是人工构造的，不代表真实 Embedding 分布；它用于验证
 * Hit@K、Recall@K、Top-1 命中率与改善/退化统计流程。真实改写质量仍需
 * 在配置模型后重新采样评估，不能用本报告代替。
 */

const fs = require('node:fs');
const path = require('node:path');
const { searchCandidates } = require('../dist/index.js');

const datasetPath = path.join(__dirname, '..', 'evals', 'datasets', 'query-rewrite.json');
const reportPath = path.join(__dirname, '..', 'reports', 'query-rewrite.md');
const dataset = JSON.parse(fs.readFileSync(datasetPath, 'utf8'));

function validateDataset(data) {
  if (!Number.isInteger(data.topK) || data.topK < 1 || data.topK > 20) {
    throw new Error('topK 必须是 1~20 的整数');
  }
  if (!Array.isArray(data.cases) || data.cases.length !== 15) {
    throw new Error(`需要恰好 15 个问题，实际 ${data.cases?.length ?? 0}`);
  }
  const corpusIds = new Set(data.corpus.map((item) => item.chunkId));
  if (corpusIds.size !== data.corpus.length) {
    throw new Error('corpus 存在重复 chunkId');
  }
  for (const testCase of data.cases) {
    if (!testCase.query?.trim() || !testCase.rewrittenQuery?.trim()) {
      throw new Error(`${testCase.id} 缺少原查询或改写查询`);
    }
    if (!testCase.relevantChunkIds?.length) {
      throw new Error(`${testCase.id} 缺少 relevantChunkIds`);
    }
    for (const id of testCase.relevantChunkIds) {
      if (!corpusIds.has(id)) throw new Error(`${testCase.id} 引用了未知片段 ${id}`);
    }
    for (const variant of ['baseline', 'rewritten']) {
      for (const [id, score] of Object.entries(testCase.scores?.[variant] ?? {})) {
        if (!corpusIds.has(id)) throw new Error(`${testCase.id}.${variant} 未知片段 ${id}`);
        if (typeof score !== 'number' || score < 0 || score > 1) {
          throw new Error(`${testCase.id}.${variant}.${id} 分数必须在 0~1`);
        }
      }
    }
  }
}

function candidatesFor(testCase, variant, corpus) {
  const scores = testCase.scores[variant] ?? {};
  return corpus.map((item) => ({
    ...item,
    page: item.page ?? null,
    similarity: scores[item.chunkId] ?? 0.05,
  }));
}

function measure(hits, relevantChunkIds) {
  const ids = hits.map((hit) => hit.chunkId);
  const matched = relevantChunkIds.filter((id) => ids.includes(id));
  return {
    hit: matched.length > 0 ? 1 : 0,
    recall: matched.length / relevantChunkIds.length,
    top1Relevant: relevantChunkIds.includes(ids[0]) ? 1 : 0,
    chunkIds: ids,
  };
}

function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function percent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function signedPercentPoints(value) {
  const points = value * 100;
  return `${points >= 0 ? '+' : ''}${points.toFixed(1)}pp`;
}

validateDataset(dataset);

const perQuery = dataset.cases.map((testCase) => {
  const baselineHits = searchCandidates(
    candidatesFor(testCase, 'baseline', dataset.corpus),
    testCase.query,
    { topK: dataset.topK },
  );
  const rewrittenHits = searchCandidates(
    candidatesFor(testCase, 'rewritten', dataset.corpus),
    testCase.rewrittenQuery,
    { topK: dataset.topK },
  );
  const baseline = measure(baselineHits, testCase.relevantChunkIds);
  const rewritten = measure(rewrittenHits, testCase.relevantChunkIds);
  return {
    id: testCase.id,
    query: testCase.query,
    rewrittenQuery: testCase.rewrittenQuery,
    relevantChunkIds: testCase.relevantChunkIds,
    baseline,
    rewritten,
    change: rewritten.recall > baseline.recall ? 'improved'
      : rewritten.recall < baseline.recall ? 'regressed' : 'same',
  };
});

const summary = {
  questionCount: perQuery.length,
  topK: dataset.topK,
  baseline: {
    hitRate: average(perQuery.map((item) => item.baseline.hit)),
    recallAtK: average(perQuery.map((item) => item.baseline.recall)),
    top1RelevantRate: average(perQuery.map((item) => item.baseline.top1Relevant)),
  },
  rewritten: {
    hitRate: average(perQuery.map((item) => item.rewritten.hit)),
    recallAtK: average(perQuery.map((item) => item.rewritten.recall)),
    top1RelevantRate: average(perQuery.map((item) => item.rewritten.top1Relevant)),
  },
  improved: perQuery.filter((item) => item.change === 'improved').length,
  regressed: perQuery.filter((item) => item.change === 'regressed').length,
  same: perQuery.filter((item) => item.change === 'same').length,
};

const lines = [
  '# Week 6 Day 4：Query Rewrite 召回对比',
  '',
  `> 15 个固定问题，Top-${dataset.topK}。相似度为合成数据，仅验证评估流程，不代表真实模型效果。`,
  '',
  '## 汇总',
  '',
  '| 指标 | 改写前 | 改写后 | 变化 |',
  '| --- | ---: | ---: | ---: |',
  `| Hit@${dataset.topK} | ${percent(summary.baseline.hitRate)} | ${percent(summary.rewritten.hitRate)} | ${signedPercentPoints(summary.rewritten.hitRate - summary.baseline.hitRate)} |`,
  `| Recall@${dataset.topK} | ${percent(summary.baseline.recallAtK)} | ${percent(summary.rewritten.recallAtK)} | ${signedPercentPoints(summary.rewritten.recallAtK - summary.baseline.recallAtK)} |`,
  `| Top-1 相关率 | ${percent(summary.baseline.top1RelevantRate)} | ${percent(summary.rewritten.top1RelevantRate)} | ${signedPercentPoints(summary.rewritten.top1RelevantRate - summary.baseline.top1RelevantRate)} |`,
  '',
  `按 Recall 变化：改善 ${summary.improved} 题，退化 ${summary.regressed} 题，持平 ${summary.same} 题。`,
  '',
  '## 逐题结果',
  '',
  '| ID | 原问题 | 改写查询 | 基线 Hit / Recall | 改写 Hit / Recall | 变化 |',
  '| --- | --- | --- | ---: | ---: | --- |',
  ...perQuery.map((item) => {
    const delta = item.rewritten.recall - item.baseline.recall;
    return `| ${item.id} | ${item.query} | ${item.rewrittenQuery} | ${item.baseline.hit} / ${percent(item.baseline.recall)} | ${item.rewritten.hit} / ${percent(item.rewritten.recall)} | ${delta > 0 ? '改善' : delta < 0 ? '退化' : '持平'} |`;
  }),
  '',
  '## 解读',
  '',
  '- 改写把口语问题补成正式术语时，相关片段更容易进入 Top-K。',
  '- q10 故意保留一个改写退化案例：查询被泛化为「离职流程手续交接」后，丢失了「电脑/资产归还」约束。线上应保留原始实体，并记录改写前后查询。',
  '- 本报告不证明真实模型一定改善召回；真实评估需要重新生成 Embedding 或使用真实向量库分数。',
  '',
];

fs.mkdirSync(path.dirname(reportPath), { recursive: true });
fs.writeFileSync(reportPath, lines.join('\n'), 'utf8');
console.log(JSON.stringify(summary, null, 2));
console.log(`报告：${reportPath}`);
