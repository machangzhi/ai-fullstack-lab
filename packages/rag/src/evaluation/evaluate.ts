/**
 * 文件作用：计算 RAG 单案例与汇总指标（Week 6 Day 5）。
 *
 * 失败定位顺序固定为：检索 → 引用 → 忠实度 → 回答质量。
 * 例如资料根本没召回时，不能靠后续引用或生成指标把案例判成通过。
 */

import type {
  RagCaseEvaluation,
  RagEvaluationInput,
  RagEvaluationSummary,
} from './types';

export function evaluateRagCase(input: RagEvaluationInput): RagCaseEvaluation {
  if (!input.relevantChunkIds.length) {
    throw new Error('relevantChunkIds 至少需要一个相关片段');
  }
  if (![0, 1, 2].includes(input.labels.quality)) {
    throw new Error('quality 必须是 0、1 或 2');
  }

  const retrieved = new Set(input.retrievedChunkIds);
  const relevant = new Set(input.relevantChunkIds);
  const matched = [...relevant].filter((id) => retrieved.has(id));
  const hit = matched.length > 0;
  const recallAtK = matched.length / relevant.size;

  let citationCorrect: boolean | null = null;
  let citationPrecision: number | null = null;
  if (!input.refused) {
    const citationCount = input.citedChunkIds.length + input.unknownCitationCount;
    const relevantCitations = input.citedChunkIds.filter((id) => relevant.has(id)).length;
    citationCorrect =
      citationCount > 0 &&
      input.unknownCitationCount === 0 &&
      relevantCitations === input.citedChunkIds.length;
    citationPrecision = citationCount > 0 ? relevantCitations / citationCount : 0;
  }

  const failureStage = !hit
    ? 'retrieval'
    : citationCorrect === false
      ? 'citation'
      : !input.labels.faithful
        ? 'faithfulness'
        : !input.labels.relevant || input.labels.quality < 2
          ? 'answer'
          : 'pass';

  return {
    hit,
    recallAtK,
    citationCorrect,
    citationPrecision,
    faithful: input.labels.faithful,
    answerRelevant: input.labels.relevant,
    quality: input.labels.quality,
    failureStage,
  };
}

export function summarizeRagEvaluations(
  evaluations: RagCaseEvaluation[],
  unknownCitationCount = 0,
): RagEvaluationSummary {
  if (!evaluations.length) {
    throw new Error('评估案例不能为空');
  }

  const citationCases = evaluations.filter((item) => item.citationCorrect !== null);
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

  return {
    caseCount: evaluations.length,
    hitRate: average(evaluations.map((item) => Number(item.hit))),
    recallAtK: average(evaluations.map((item) => item.recallAtK)),
    citationCaseCount: citationCases.length,
    citationCorrectRate: citationCases.length
      ? average(citationCases.map((item) => Number(item.citationCorrect)))
      : 0,
    citationPrecision: citationCases.length
      ? average(citationCases.map((item) => item.citationPrecision ?? 0))
      : 0,
    faithfulnessRate: average(evaluations.map((item) => Number(item.faithful))),
    answerRelevanceRate: average(evaluations.map((item) => Number(item.answerRelevant))),
    averageQuality: average(evaluations.map((item) => item.quality / 2)),
    passRate: average(evaluations.map((item) => Number(item.failureStage === 'pass'))),
    unknownCitationCount,
    failures: {
      retrieval: evaluations.filter((item) => item.failureStage === 'retrieval').length,
      citation: evaluations.filter((item) => item.failureStage === 'citation').length,
      faithfulness: evaluations.filter((item) => item.failureStage === 'faithfulness').length,
      answer: evaluations.filter((item) => item.failureStage === 'answer').length,
    },
  };
}
