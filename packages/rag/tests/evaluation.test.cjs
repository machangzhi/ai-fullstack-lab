/** 文件作用：验证 RAG 指标计算与失败环节定位（Week 6 Day 5）。 */

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluateRagCase, summarizeRagEvaluations } = require('../dist/index.js');

function input(overrides = {}) {
  return {
    relevantChunkIds: ['a'],
    retrievedChunkIds: ['a', 'b'],
    citedChunkIds: ['a'],
    unknownCitationCount: 0,
    refused: false,
    labels: { faithful: true, relevant: true, quality: 2 },
    ...overrides,
  };
}

describe('RAG 单案例评估', () => {
  test('计算 Hit、Recall 与正确引用', () => {
    const result = evaluateRagCase(input({ relevantChunkIds: ['a', 'b'] }));

    assert.equal(result.hit, true);
    assert.equal(result.recallAtK, 1);
    assert.equal(result.citationCorrect, true);
    assert.equal(result.citationPrecision, 1);
    assert.equal(result.failureStage, 'pass');
  });

  test('拒答不进入引用指标，但未召回仍定位为检索失败', () => {
    const result = evaluateRagCase(input({
      retrievedChunkIds: ['b'],
      citedChunkIds: [],
      refused: true,
    }));

    assert.equal(result.hit, false);
    assert.equal(result.citationCorrect, null);
    assert.equal(result.citationPrecision, null);
    assert.equal(result.failureStage, 'retrieval');
  });

  test('无引用、错引用与未知引用都不能通过', () => {
    for (const overrides of [
      { citedChunkIds: [] },
      { citedChunkIds: ['b'] },
      { citedChunkIds: [], unknownCitationCount: 1 },
    ]) {
      const result = evaluateRagCase(input(overrides));
      assert.equal(result.citationCorrect, false);
      assert.equal(result.citationPrecision, 0);
      assert.equal(result.failureStage, 'citation');
    }
  });

  test('忠实度与回答相关性是不同失败环节', () => {
    const hallucinated = evaluateRagCase(input({
      labels: { faithful: false, relevant: true, quality: 0 },
    }));
    const offTopic = evaluateRagCase(input({
      labels: { faithful: true, relevant: false, quality: 1 },
    }));

    assert.equal(hallucinated.failureStage, 'faithfulness');
    assert.equal(offTopic.failureStage, 'answer');
  });
});

describe('RAG 汇总指标', () => {
  test('分别汇总检索、引用、忠实度、质量与失败数量', () => {
    const evaluations = [
      evaluateRagCase(input()),
      evaluateRagCase(input({ retrievedChunkIds: ['b'], citedChunkIds: [], refused: true })),
      evaluateRagCase(input({ citedChunkIds: [] })),
      evaluateRagCase(input({ labels: { faithful: false, relevant: true, quality: 0 } })),
    ];
    const summary = summarizeRagEvaluations(evaluations, 1);

    assert.equal(summary.caseCount, 4);
    assert.equal(summary.hitRate, 0.75);
    assert.equal(summary.citationCaseCount, 3);
    assert.equal(summary.citationCorrectRate, 2 / 3);
    assert.equal(summary.faithfulnessRate, 0.75);
    assert.equal(summary.passRate, 0.25);
    assert.equal(summary.unknownCitationCount, 1);
    assert.deepEqual(summary.failures, { retrieval: 1, citation: 1, faithfulness: 1, answer: 0 });
  });
});
