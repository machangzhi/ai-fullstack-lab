/**
 * 文件作用：RAG 离线评估类型（Week 6 Day 5）。
 *
 * 检索与引用可以程序计算；忠实度和回答相关性需要人工或模型评审。
 * 类型把两类数据显式分开，避免把字符串相似度冒充成忠实度。
 */

export type RagFailureStage = 'retrieval' | 'citation' | 'faithfulness' | 'answer' | 'pass';

export interface RagAnswerLabels {
  /** 回答中的事实是否被本次检索资料支持；拒答不引入事实，通常标 true。 */
  faithful: boolean;
  /** 是否真正回应了用户问题，而非只说了相关领域的话。 */
  relevant: boolean;
  /** 人工综合质量：0 错误，1 部分正确，2 完整正确。 */
  quality: 0 | 1 | 2;
}

export interface RagEvaluationInput {
  relevantChunkIds: string[];
  retrievedChunkIds: string[];
  /** 从回答引用编号还原出的 chunkId，已去重。 */
  citedChunkIds: string[];
  unknownCitationCount: number;
  refused: boolean;
  labels: RagAnswerLabels;
}

export interface RagCaseEvaluation {
  hit: boolean;
  recallAtK: number;
  /** 拒答没有引用，记 null，不进入引用正确率分母。 */
  citationCorrect: boolean | null;
  /** 非拒答回答中，相关且存在的引用占比；无引用记 0。 */
  citationPrecision: number | null;
  faithful: boolean;
  answerRelevant: boolean;
  quality: 0 | 1 | 2;
  failureStage: RagFailureStage;
}

export interface RagEvaluationSummary {
  caseCount: number;
  hitRate: number;
  recallAtK: number;
  citationCaseCount: number;
  citationCorrectRate: number;
  citationPrecision: number;
  faithfulnessRate: number;
  answerRelevanceRate: number;
  /** 0~1，quality/2 的平均值。 */
  averageQuality: number;
  passRate: number;
  unknownCitationCount: number;
  failures: Record<Exclude<RagFailureStage, 'pass'>, number>;
}
