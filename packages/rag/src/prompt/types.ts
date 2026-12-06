/**
 * 文件作用：RAG Prompt 的公共类型（Week 6 Day 2）。
 *
 * 检索命中只负责「找到资料」，这里定义「资料如何进入模型上下文」以及
 * 「回答中的来源编号如何映射回文档」。类型刻意保持结构化，方便 Day 3
 * 直接传入向量库命中，也方便 Day 5 检查引用是否存在。
 */

/** 一个可注入 Prompt 的检索片段；向量库命中可以直接作为该类型使用。 */
export interface RagPromptSource {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  content: string;
  sectionPath?: string[];
  /** PDF 起始页，从 1 开始；非 PDF 为 null。 */
  page?: number | null;
  /** 跨页片段的结束页。 */
  pageEnd?: number | null;
  /** 文档内切片序号，从 0 开始；无页码时用于「第 N 段」引用。 */
  chunkIndex?: number;
}

/** 一条可展示给用户的来源引用。label 已包含文档名与页码或段落。 */
export interface RagCitation {
  id: string;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  page: number | null;
  pageEnd: number | null;
  sectionPath: string[];
  label: string;
}

export interface RagPromptOptions {
  /** 最多注入的片段数，默认 5，范围 1~20。 */
  maxSources?: number;
  /** 来源区块的估算 Token 预算，默认 3000；不包含 system 与问题本身。 */
  maxContextTokens?: number;
}

export interface RagPromptMessage {
  role: 'system' | 'user';
  content: string;
}

export interface RagPromptResult {
  messages: RagPromptMessage[];
  systemPrompt: string;
  userPrompt: string;
  /** 实际注入的来源；ID 与 Prompt 中的 [S1] 一一对应。 */
  citations: RagCitation[];
  includedChunkIds: string[];
  /** 因 maxSources、空内容或 Token 预算而未注入的片段。 */
  omittedChunkIds: string[];
  /** 没有可用资料时，Day 3 可直接拒答而不调用模型。 */
  hasContext: boolean;
  refusalAnswer: string;
  estimatedContextTokens: number;
}

/** 从模型回答中解析来源编号的结果；未知编号不会被静默丢弃。 */
export interface RagCitationResolution {
  citations: RagCitation[];
  unknownSourceIds: string[];
}
