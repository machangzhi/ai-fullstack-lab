/**
 * 文件作用：知识库检索与 RAG 问答 API 类型和请求方法（Week 6 Day 6）。
 *
 * 类型与 NestJS DTO/响应保持对应；请求统一走带 JWT、自动刷新和错误拆壳的 client。
 */

import { apiDelete, apiGet, apiPost, apiUpload } from './client';

export type KnowledgeFormat = 'pdf' | 'markdown' | 'txt';
export type DocumentStatus = 'PENDING' | 'READY' | 'FAILED';
export type TaskStatus = 'QUEUED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED';

export type AccessRole = 'OWNER' | 'VIEWER' | 'EDITOR';

export interface KnowledgeBase {
  id: string;
  name: string;
  description: string | null;
  documentCount: number;
  /** 当前用户在该知识库中的角色，决定界面可用操作。 */
  role: AccessRole;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDocument {
  id: string;
  title: string;
  filename: string;
  format: string;
  status: DocumentStatus;
  charCount: number;
  blockCount: number;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedKnowledgeDocuments {
  items: KnowledgeDocument[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface IngestAccepted {
  documentId: string;
  title: string;
  filename: string;
  status: 'PENDING';
  taskId: string;
  taskStatus: 'QUEUED';
}

export interface IngestionStatus {
  documentId: string;
  documentStatus: DocumentStatus;
  task: {
    id: string;
    status: TaskStatus;
    attempts: number;
    errorCode: string | null;
    errorMessage: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    createdAt: string;
  } | null;
}

export interface DocumentListQuery {
  page?: number;
  pageSize?: number;
  status?: DocumentStatus;
  q?: string;
}

const basePath = '/knowledge/bases';

export function listKnowledgeBases(): Promise<KnowledgeBase[]> {
  return apiGet<KnowledgeBase[]>(basePath);
}

export function createKnowledgeBase(payload: {
  name: string;
  description?: string;
}): Promise<KnowledgeBase> {
  return apiPost<KnowledgeBase>(basePath, payload);
}

export function deleteKnowledgeBase(knowledgeBaseId: string): Promise<{ knowledgeBaseId: string }> {
  return apiDelete<{ knowledgeBaseId: string }>(`${basePath}/${knowledgeBaseId}`);
}

export function listKnowledgeDocuments(
  knowledgeBaseId: string,
  query: DocumentListQuery = {},
): Promise<PaginatedKnowledgeDocuments> {
  const params = new URLSearchParams();
  if (query.page) params.set('page', String(query.page));
  if (query.pageSize) params.set('pageSize', String(query.pageSize));
  if (query.status) params.set('status', query.status);
  if (query.q?.trim()) params.set('q', query.q.trim());

  const suffix = params.size ? `?${params.toString()}` : '';
  return apiGet<PaginatedKnowledgeDocuments>(
    `${basePath}/${knowledgeBaseId}/documents${suffix}`,
  );
}

export function deleteKnowledgeDocument(
  knowledgeBaseId: string,
  documentId: string,
): Promise<{ documentId: string; knowledgeBaseId: string }> {
  return apiDelete<{ documentId: string; knowledgeBaseId: string }>(
    `${basePath}/${knowledgeBaseId}/documents/${documentId}`,
  );
}

export function uploadKnowledgeDocument(
  knowledgeBaseId: string,
  file: File,
): Promise<IngestAccepted> {
  const form = new FormData();
  form.append('knowledgeBaseId', knowledgeBaseId);
  form.append('file', file);
  return apiUpload<IngestAccepted>('/knowledge/documents', form);
}

export function getIngestionStatus(
  knowledgeBaseId: string,
  documentId: string,
): Promise<IngestionStatus> {
  return apiGet<IngestionStatus>(
    `${basePath}/${knowledgeBaseId}/documents/${documentId}/status`,
  );
}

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
