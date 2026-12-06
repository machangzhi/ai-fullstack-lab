/**
 * 文件作用：知识库检索与 RAG 问答 API 类型和请求方法（Week 6 Day 6）。
 *
 * 类型与 NestJS DTO/响应保持对应；请求统一走带 JWT、自动刷新和错误拆壳的 client。
 */

import { apiPost } from './client';

export type KnowledgeFormat = 'pdf' | 'markdown' | 'txt';

export interface KnowledgeSearchFilters {
  documentIds?: string[];
  formats?: KnowledgeFormat[];
  filenameContains?: string;
  titleContains?: string;
  sectionPathPrefix?: string[];
  metadata?: Record<string, string>;
}

export interface KnowledgeSearchRequest {
  query: string;
  topK?: number;
  minSimilarity?: number;
  filters?: KnowledgeSearchFilters;
}

export interface KnowledgeSearchHit {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  format: KnowledgeFormat;
  chunkIndex: number;
  content: string;
  page: number | null;
  pageEnd: number | null;
  sectionPath: string[];
  blockIndexes: number[];
  tokenCount: number;
  similarity: number;
}

export interface KnowledgeSearchResult {
  query: string;
  hits: KnowledgeSearchHit[];
  meta: {
    embeddingModel: string;
    dimensions: number;
    embeddingMs: number;
    searchMs: number;
    totalMs: number;
    usage: { promptTokens: number; totalTokens: number };
  };
}

export interface KnowledgeAskRequest extends KnowledgeSearchRequest {
  profileId?: string;
  rewriteQuery?: boolean;
}

export interface KnowledgeCitation {
  id: string;
  chunkId: string;
  documentId: string;
  documentTitle: string;
  label: string;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface KnowledgeAskResult {
  query: string;
  retrievalQuery: string;
  answer: string;
  refused: boolean;
  rewrite: {
    enabled: boolean;
    applied: boolean;
    status: 'disabled' | 'applied' | 'unchanged' | 'invalid-output' | 'error';
  };
  citations: KnowledgeCitation[];
  unknownSourceIds: string[];
  debug: {
    hitCount: number;
    includedChunkIds: string[];
    omittedChunkIds: string[];
    estimatedContextTokens: number;
  };
  meta: {
    embeddingModel: string;
    model: string | null;
    profileId: string | null;
    usage: {
      rewrite: TokenUsage | null;
      embedding: { promptTokens: number; totalTokens: number };
      generation: TokenUsage | null;
    };
    timing: {
      rewriteMs: number;
      embeddingMs: number;
      searchMs: number;
      generationMs: number;
      totalMs: number;
    };
  };
}

export function searchKnowledge(payload: KnowledgeSearchRequest): Promise<KnowledgeSearchResult> {
  return apiPost<KnowledgeSearchResult>('/knowledge/search', payload);
}

export function askKnowledge(payload: KnowledgeAskRequest): Promise<KnowledgeAskResult> {
  return apiPost<KnowledgeAskResult>('/knowledge/ask', payload);
}
