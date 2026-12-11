/**
 * 文件作用：基于数据库的入库任务队列与 worker（Week 7 Day 2）。
 *
 * 为什么不用 Redis/BullMQ：当前项目没有 Redis，而任务量很小。
 * 用「表即队列 + 条件更新抢占」可以完整表达状态机、重试与幂等，
 * 未来换成 BullMQ 时，替换的是本文件的调度部分，业务处理不变。
 *
 * 并发安全：
 * - 抢占用 updateMany(status=QUEUED)，只有一个 worker 能把同一任务改成 PROCESSING；
 * - 单进程内用 running 标记避免定时器重入；
 * - 处理本身幂等：文档切片整体替换，重复执行不会产生重复数据。
 *
 * 重试：
 * - 5xx / 限流视为可重试，最多 MAX_ATTEMPTS 次；
 * - 4xx（格式不支持、文件丢失等）直接终止，避免无效重跑烧 Embedding 费用。
 */

import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IngestionTaskStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../../common/errors/app-error';
import { KnowledgeService } from './knowledge.service';

export const MAX_INGESTION_ATTEMPTS = 3;

export interface IngestionStatus {
  documentId: string;
  documentStatus: 'PENDING' | 'READY' | 'FAILED';
  task: {
    id: string;
    status: 'QUEUED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
    attempts: number;
    errorCode: string | null;
    errorMessage: string | null;
    startedAt: Date | null;
    finishedAt: Date | null;
    createdAt: Date;
  } | null;
}

@Injectable()
export class IngestionQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IngestionQueueService.name);
  private readonly enabled = process.env.INGESTION_WORKER_ENABLED !== 'false';
  private readonly pollIntervalMs = readInterval();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
  ) {}

  onModuleInit(): void {
    if (!this.enabled) {
      this.logger.warn('入库 worker 已禁用（INGESTION_WORKER_ENABLED=false）');
      return;
    }
    this.timer = setInterval(() => void this.tick(), this.pollIntervalMs);
    // unref：不因为定时器阻止进程退出。
    this.timer.unref?.();
    this.logger.log(`入库 worker 已启动，轮询间隔 ${this.pollIntervalMs}ms`);
    this.kick();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 上传接口调用：只建任务，不等待处理。 */
  async enqueue(documentId: string): Promise<{ taskId: string }> {
    const task = await this.prisma.ingestionTask.create({
      data: { documentId, status: IngestionTaskStatus.QUEUED },
      select: { id: true },
    });
    this.kick();
    return { taskId: task.id };
  }

  /** 处理一个待办任务；返回是否真的处理了。测试直接调用它，无需等定时器。 */
  async processNext(): Promise<boolean> {
    const candidate = await this.prisma.ingestionTask.findFirst({
      where: { status: IngestionTaskStatus.QUEUED },
      orderBy: { createdAt: 'asc' },
      select: { id: true, documentId: true },
    });
    if (!candidate) return false;

    const claimed = await this.prisma.ingestionTask.updateMany({
      where: { id: candidate.id, status: IngestionTaskStatus.QUEUED },
      data: {
        status: IngestionTaskStatus.PROCESSING,
        attempts: { increment: 1 },
        startedAt: new Date(),
      },
    });
    // 另一个 worker 已抢走，本轮不处理。
    if (claimed.count === 0) return false;

    await this.run(candidate.id, candidate.documentId);
    return true;
  }

  async getStatus(documentId: string): Promise<IngestionStatus> {
    const [document, task] = await Promise.all([
      this.prisma.document.findUnique({
        where: { id: documentId },
        select: { id: true, status: true },
      }),
      this.prisma.ingestionTask.findFirst({
        where: { documentId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    if (!document) {
      throw new AppError('文档不存在', 'KNOWLEDGE_DOCUMENT_NOT_FOUND', 404);
    }

    return {
      documentId: document.id,
      documentStatus: document.status,
      task: task
        ? {
            id: task.id,
            status: task.status,
            attempts: task.attempts,
            errorCode: task.errorCode,
            errorMessage: task.errorMessage,
            startedAt: task.startedAt,
            finishedAt: task.finishedAt,
            createdAt: task.createdAt,
          }
        : null,
    };
  }

  async cancelForDocument(documentId: string): Promise<void> {
    // 文档删除时由外键级联清理任务，这里只负责让正在处理的任务尽快失败。
    await this.prisma.ingestionTask.updateMany({
      where: { documentId, status: { in: [IngestionTaskStatus.QUEUED, IngestionTaskStatus.PROCESSING] } },
      data: {
        status: IngestionTaskStatus.FAILED,
        errorCode: 'KNOWLEDGE_DOCUMENT_DELETED',
        errorMessage: '文档已删除，任务取消',
        finishedAt: new Date(),
      },
    });
  }

  private kick(): void {
    if (!this.enabled) return;
    setImmediate(() => void this.tick());
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // 一次只处理一个：避免单进程并发打满模型配额。
      await this.processNext();
    } catch (error) {
      this.logger.error(`入库 worker 轮询失败：${error instanceof Error ? error.message : 'unknown'}`);
    } finally {
      this.running = false;
    }
  }

  private async run(taskId: string, documentId: string): Promise<void> {
    try {
      const document = await this.knowledge.getDocumentState(documentId);
      if (!document) {
        throw new AppError('文档已不存在', 'KNOWLEDGE_DOCUMENT_NOT_FOUND', 404);
      }

      // 幂等重放：已经 READY 的文档无需再次解析与调用模型。
      if (document.status !== 'READY') {
        await this.knowledge.processDocument(documentId);
      }

      await this.prisma.ingestionTask.update({
        where: { id: taskId },
        data: {
          status: IngestionTaskStatus.SUCCEEDED,
          errorCode: null,
          errorMessage: null,
          finishedAt: new Date(),
        },
      });
    } catch (error) {
      await this.handleFailure(taskId, documentId, error);
    }
  }

  private async handleFailure(taskId: string, documentId: string, error: unknown): Promise<void> {
    const failure = toFailure(error);
    const task = await this.prisma.ingestionTask.findUnique({
      where: { id: taskId },
      select: { attempts: true },
    });
    const attempts = task?.attempts ?? 1;
    const retry = failure.retryable && attempts < MAX_INGESTION_ATTEMPTS;

    await this.prisma.ingestionTask.update({
      where: { id: taskId },
      data: retry
        ? {
            status: IngestionTaskStatus.QUEUED,
            errorCode: failure.code,
            errorMessage: failure.message,
            startedAt: null,
          }
        : {
            status: IngestionTaskStatus.FAILED,
            errorCode: failure.code,
            errorMessage: failure.message,
            finishedAt: new Date(),
          },
    });

    if (retry) {
      this.logger.warn(`任务 ${taskId} 第 ${attempts} 次失败，已重新入队：${failure.code}`);
      return;
    }

    // 终态失败才标记文档失败并释放原文件，避免重试期间文件被删。
    await this.knowledge.abandonDocument(documentId).catch(() => undefined);
    this.logger.warn(`任务 ${taskId} 最终失败：${failure.code}`);
  }
}

interface FailureInfo {
  code: string;
  message: string;
  retryable: boolean;
}

function toFailure(error: unknown): FailureInfo {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message, retryable: error.retryable };
  }
  // 未知异常一律可重试，但错误信息不透传底层细节。
  return { code: 'KNOWLEDGE_INGEST_FAILED', message: '文档处理失败', retryable: true };
}

function readInterval(): number {
  const value = Number(process.env.INGESTION_POLL_INTERVAL_MS ?? 1000);
  if (!Number.isFinite(value) || value < 100) return 1000;
  return Math.trunc(value);
}
