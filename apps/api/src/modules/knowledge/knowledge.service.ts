/**
 * 文件作用：知识库上传接收与后台入库处理（Week 5 Day 6，Week 7 Day 2 改为异步）。
 *
 * 上传链路（请求内）：
 *   保存文件到 UPLOAD_DIR → 创建 PENDING 文档 → 返回 documentId，立即响应
 *
 * 处理链路（后台 worker）：
 *   读取文件 → 解析 → 切片 → 批量 Embedding → 事务替换切片并标记 READY
 *
 * 设计取舍：
 * - 解析、切片、Embedding、存储都通过可替换依赖调用，测试可以完全离线；
 * - 任何一步失败都映射成稳定错误码，由任务表记录，不把底层文案抛给前端；
 * - 重试安全依赖 replaceChunks 的「先删后写 + 事务」，而不是依赖任务只执行一次。
 */

import { Injectable } from '@nestjs/common';
import { extname } from 'node:path';
import {
  DocumentParseError,
  EmbeddingError,
  chunkDocument,
  parseDocument,
  type ParsedDocument,
} from '@ai-lab/rag';
import { AppError } from '../../common/errors/app-error';
import { DocumentStorageService } from './document-storage.service';
import { verifyFileSignature } from './file-signature';
import { EmbeddingGateway } from './embedding.gateway';
import { VectorStoreError } from './vector-store.errors';
import { VectorStoreService } from './vector-store.service';
import { VECTOR_DIMENSION, type VectorChunkInput } from './vector-store.types';
import type { VectorSearchFilters } from './vector-store.types';

export interface IngestDocumentFile {
  /** 文档归属的知识库；Week 7 起上传必须指定。 */
  knowledgeBaseId: string;
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
}

export interface UploadAccepted {
  documentId: string;
  title: string;
  filename: string;
  status: 'PENDING';
}

export interface ProcessMetrics {
  parseMs: number;
  chunkMs: number;
  embedMs: number;
  storeMs: number;
  totalMs: number;
}

export interface ProcessDocumentResult {
  documentId: string;
  title: string;
  format: ParsedDocument['format'];
  blockCount: number;
  charCount: number;
  chunkCount: number;
  chunkStrategy: string;
  embeddingModel: string;
  dimensions: number;
  usage: { promptTokens: number; totalTokens: number };
  warnings: string[];
  metrics: ProcessMetrics;
}

export interface SearchKnowledgeInput {
  query: string;
  topK?: number;
  documentId?: string;
  /** 只检索指定知识库（Week 7 Day 1）。 */
  knowledgeBaseId?: string;
  /** 当前用户可访问的知识库集合；空数组表示无权限，直接返回空结果。 */
  knowledgeBaseIds?: string[];
  minSimilarity?: number;
  /** 文档格式、章节、元数据等硬过滤条件（Week 6 Day 1）。 */
  filters?: VectorSearchFilters;
}

export interface SearchKnowledgeResult {
  query: string;
  hits: Awaited<ReturnType<VectorStoreService['searchSimilar']>>;
  meta: {
    embeddingModel: string;
    dimensions: number;
    embeddingMs: number;
    searchMs: number;
    totalMs: number;
    usage: { promptTokens: number; totalTokens: number };
  };
}

const EXTENSION_FORMATS: Record<string, string> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.txt': 'txt',
  '.md': 'markdown',
  '.markdown': 'markdown',
};

@Injectable()
export class KnowledgeService {
  constructor(
    private readonly store: VectorStoreService,
    private readonly embeddings: EmbeddingGateway,
    private readonly storage: DocumentStorageService,
  ) {}

  /**
   * 校验并接收上传：只做「落盘 + 建 PENDING 文档」，不解析、不调用模型。
   * 这样上传接口的耗时与文件大小线性相关，而与解析/Embedding 无关。
   */
  async createUpload(file: IngestDocumentFile): Promise<UploadAccepted> {
    if (!file?.buffer?.length) {
      throw new AppError('文件为空', 'KNOWLEDGE_EMPTY_FILE', 400);
    }
    if (typeof file.knowledgeBaseId !== 'string' || !file.knowledgeBaseId.trim()) {
      throw new AppError(
        '缺少 knowledgeBaseId，文档必须归属某个知识库',
        'KNOWLEDGE_INVALID_INPUT',
        400,
      );
    }

    const filename = file.originalname?.trim() || 'untitled';
    const extension = extname(filename).toLowerCase();
    const format = EXTENSION_FORMATS[extension] ?? 'txt';
    const title = filename.replace(/\.[^.]+$/, '') || filename;

    // 扩展名与 MIME 都可伪造，落盘前再按文件头校验一次。
    const signature = verifyFileSignature(file.buffer, extension);
    if (!signature.ok) {
      throw new AppError(
        signature.reason ?? '文件内容校验失败',
        'KNOWLEDGE_INVALID_FILE',
        400,
      );
    }

    const storagePath = await this.storage.save(file.buffer, filename);

    try {
      const created = await this.store.createPendingDocument({
        knowledgeBaseId: file.knowledgeBaseId.trim(),
        title,
        filename,
        mimeType: file.mimetype || 'application/octet-stream',
        format,
        storagePath,
      });

      return { documentId: created.documentId, title, filename, status: 'PENDING' };
    } catch (error) {
      // 建文档失败时不能留下无主文件。
      await this.storage.remove(storagePath);
      throw toStoreError(error);
    }
  }

  /** 后台任务入口：同一文档重复执行的结果一致（切片整体替换）。 */
  async processDocument(documentId: string): Promise<ProcessDocumentResult> {
    const document = await this.loadDocument(documentId);
    if (!document.storagePath) {
      throw new AppError('文档缺少原文件，无法处理', 'KNOWLEDGE_FILE_MISSING', 400);
    }

    const buffer = await this.readFile(document.storagePath);
    const startedAt = Date.now();

    const parsed = await this.parse({
      originalname: document.filename,
      mimetype: document.mimeType,
      buffer,
    });
    const parsedAt = Date.now();

    const chunked = chunkDocument(parsed);
    if (chunked.chunks.length === 0) {
      throw new AppError('文档没有可索引的正文内容', 'KNOWLEDGE_EMPTY_DOCUMENT', 400);
    }
    const chunkedAt = Date.now();

    const embedded = await this.embed(chunked.chunks.map((chunk) => chunk.text));
    const embeddedAt = Date.now();

    const vectorByIndex = new Map(
      embedded.items.map((item) => [item.index, item.vector] as const),
    );
    const chunks: VectorChunkInput[] = chunked.chunks.map((chunk) => {
      const vector = vectorByIndex.get(chunk.index);
      if (!vector || vector.length !== VECTOR_DIMENSION) {
        throw new AppError(
          `向量维度与索引配置不一致：期望 ${VECTOR_DIMENSION}，实际 ${vector?.length ?? 0}`,
          'KNOWLEDGE_VECTOR_MISMATCH',
          503,
        );
      }

      return {
        index: chunk.index,
        text: chunk.text,
        page: chunk.page,
        pageEnd: chunk.pageEnd,
        sectionPath: chunk.sectionPath,
        blockIndexes: chunk.blockIndexes,
        tokenCount: chunk.tokenCount,
        embedding: vector,
      };
    });

    const stored = await this.replaceChunks({
      documentId,
      title: parsed.title,
      format: parsed.format,
      charCount: parsed.charCount,
      blockCount: parsed.blockCount,
      metadata: {
        ...parsed.metadata,
        ...(parsed.warnings.length || chunked.warnings.length
          ? { warnings: [...parsed.warnings, ...chunked.warnings] }
          : {}),
      },
      chunks,
    });
    const storedAt = Date.now();

    await this.storage.remove(document.storagePath);

    const warnings = [...parsed.warnings, ...chunked.warnings];

    return {
      documentId: stored.documentId,
      title: parsed.title,
      format: parsed.format,
      blockCount: parsed.blockCount,
      charCount: parsed.charCount,
      chunkCount: chunks.length,
      chunkStrategy: chunked.strategy,
      embeddingModel: embedded.model,
      dimensions: embedded.dimensions,
      usage: embedded.usage,
      warnings,
      metrics: {
        parseMs: parsedAt - startedAt,
        chunkMs: chunkedAt - parsedAt,
        embedMs: embeddedAt - chunkedAt,
        storeMs: storedAt - embeddedAt,
        totalMs: storedAt - startedAt,
      },
    };
  }

  async search(input: SearchKnowledgeInput): Promise<SearchKnowledgeResult> {
    const query = input.query?.trim();
    if (!query) {
      throw new AppError('query 不能为空', 'KNOWLEDGE_INVALID_INPUT', 400);
    }
    if (query.length > 500) {
      throw new AppError('query 不能超过 500 个字符', 'KNOWLEDGE_INVALID_INPUT', 400);
    }

    const startedAt = Date.now();

    // 没有任何可访问知识库时不调用 Embedding：既省成本，也保证不会退化成全库检索。
    if (input.knowledgeBaseIds !== undefined && input.knowledgeBaseIds.length === 0) {
      return {
        query,
        hits: [],
        meta: {
          embeddingModel: 'none',
          dimensions: VECTOR_DIMENSION,
          embeddingMs: 0,
          searchMs: 0,
          totalMs: 0,
          usage: { promptTokens: 0, totalTokens: 0 },
        },
      };
    }

    const embedded = await this.embed([query]);
    const embeddedAt = Date.now();

    const vector = embedded.items[0]?.vector;
    if (!vector || vector.length !== VECTOR_DIMENSION) {
      throw new AppError(
        `向量维度与索引配置不一致：期望 ${VECTOR_DIMENSION}，实际 ${vector?.length ?? 0}`,
        'KNOWLEDGE_VECTOR_MISMATCH',
        503,
      );
    }

    let hits: Awaited<ReturnType<VectorStoreService['searchSimilar']>>;
    try {
      hits = await this.store.searchSimilar({
        embedding: vector,
        topK: input.topK,
        documentId: input.documentId,
        knowledgeBaseId: input.knowledgeBaseId,
        knowledgeBaseIds: input.knowledgeBaseIds,
        minSimilarity: input.minSimilarity,
        filters: input.filters,
      });
    } catch (error) {
      throw toStoreError(error);
    }
    const searchedAt = Date.now();

    return {
      query,
      hits,
      meta: {
        embeddingModel: embedded.model,
        dimensions: embedded.dimensions,
        embeddingMs: embeddedAt - startedAt,
        searchMs: searchedAt - embeddedAt,
        totalMs: searchedAt - startedAt,
        usage: embedded.usage,
      },
    };
  }

  /** 供 worker 判断是否需要处理：已 READY 的文档不重复消耗模型。 */
  async getDocumentState(
    documentId: string,
  ): Promise<{ status: 'PENDING' | 'READY' | 'FAILED' } | null> {
    try {
      const document = await this.store.getDocumentForProcessing(documentId);
      return document ? { status: document.status } : null;
    } catch (error) {
      throw toStoreError(error);
    }
  }

  /** 终态失败：删除暂存文件并标记文档 FAILED。 */
  async abandonDocument(documentId: string): Promise<void> {
    try {
      const document = await this.store.getDocumentForProcessing(documentId);
      if (document?.storagePath) {
        await this.storage.remove(document.storagePath);
      }
      await this.store.markDocumentFailed(documentId);
    } catch (error) {
      throw toStoreError(error);
    }
  }

  private async loadDocument(documentId: string) {
    try {
      const document = await this.store.getDocumentForProcessing(documentId);
      if (!document) {
        throw new AppError('文档不存在', 'KNOWLEDGE_DOCUMENT_NOT_FOUND', 404);
      }
      return document;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw toStoreError(error);
    }
  }

  private async readFile(storagePath: string): Promise<Buffer> {
    try {
      return await this.storage.read(storagePath);
    } catch {
      throw new AppError('原文件已丢失，无法处理', 'KNOWLEDGE_FILE_MISSING', 400);
    }
  }

  private async parse(file: {
    originalname: string;
    mimetype: string;
    buffer: Buffer;
  }): Promise<ParsedDocument> {
    try {
      return await parseDocument({
        filename: file.originalname,
        buffer: file.buffer,
        mimeType: file.mimetype,
      });
    } catch (error) {
      if (error instanceof DocumentParseError) {
        if (error.code === 'UNSUPPORTED_FORMAT') {
          throw new AppError(error.message, 'KNOWLEDGE_UNSUPPORTED_FORMAT', 400);
        }
        if (error.code === 'EMPTY_DOCUMENT') {
          throw new AppError(error.message, 'KNOWLEDGE_EMPTY_DOCUMENT', 400);
        }
        throw new AppError('文档解析失败', 'KNOWLEDGE_PARSE_FAILED', 422);
      }
      throw new AppError('文档解析失败', 'KNOWLEDGE_PARSE_FAILED', 500);
    }
  }

  private async embed(texts: string[]): Promise<Awaited<ReturnType<EmbeddingGateway['embed']>>> {
    try {
      return await this.embeddings.embed(texts);
    } catch (error) {
      if (error instanceof EmbeddingError) {
        if (error.code === 'INVALID_CONFIG') {
          throw new AppError(
            'Embedding 服务未配置，请设置 EMBEDDING_API_KEY 等环境变量',
            'KNOWLEDGE_EMBEDDING_UNAVAILABLE',
            503,
          );
        }
        if (error.code === 'INVALID_INPUT') {
          throw new AppError(error.message, 'KNOWLEDGE_EMBEDDING_INPUT_INVALID', 400);
        }
      }
      throw new AppError('Embedding 服务调用失败', 'KNOWLEDGE_EMBEDDING_FAILED', 502);
    }
  }

  private async replaceChunks(input: Parameters<VectorStoreService['replaceChunks']>[0]) {
    try {
      return await this.store.replaceChunks(input);
    } catch (error) {
      throw toStoreError(error);
    }
  }
}

function toStoreError(error: unknown): AppError {
  if (error instanceof VectorStoreError) {
    if (error.code === 'INVALID_INPUT') {
      return new AppError(error.message, 'KNOWLEDGE_INVALID_INPUT', 400);
    }
    if (error.code === 'INVALID_VECTOR') {
      return new AppError('向量维度或数值不合法', 'KNOWLEDGE_VECTOR_MISMATCH', 503);
    }
  }
  return new AppError('向量库暂时不可用', 'KNOWLEDGE_STORE_UNAVAILABLE', 503);
}
