/**
 * 文件作用：知识库查询指标记录与汇总（Week 7 Day 5）。
 *
 * 两条原则：
 * 1. 记录失败不能影响主流程：record 内部吞掉异常，只打 warn 日志；
 * 2. 不记录回答正文、切片内容与密钥，只存指标与截断后的检索语句。
 *
 * 汇总直接交给数据库聚合，避免把大量明细拉回 Node 再计算。
 */

import { Injectable, Logger } from '@nestjs/common';
import { KnowledgeQueryMode } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';

export interface RecordQueryInput {
  userId: string;
  knowledgeBaseId?: string | null;
  mode: 'SEARCH' | 'ASK';
  retrievalQuery: string;
  rewriteApplied?: boolean;
  hitCount: number;
  topSimilarity?: number | null;
  embeddingMs: number;
  searchMs: number;
  generationMs?: number;
  totalMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  refused?: boolean;
  errorCode?: string | null;
}

export interface QueryMetricsSummary {
  windowDays: number;
  totalQueries: number;
  searchQueries: number;
  askQueries: number;
  refusedQueries: number;
  avgTotalMs: number;
  maxTotalMs: number;
  avgHitCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
}

const MAX_QUERY_LENGTH = 500;
const DEFAULT_WINDOW_DAYS = 7;
const MAX_WINDOW_DAYS = 90;

@Injectable()
export class KnowledgeMetricsService {
  private readonly logger = new Logger(KnowledgeMetricsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** 失败只记日志，不抛错：观测数据缺失不应让用户的检索请求失败。 */
  async record(input: RecordQueryInput): Promise<void> {
    try {
      await this.prisma.knowledgeQueryLog.create({
        data: {
          userId: input.userId,
          knowledgeBaseId: input.knowledgeBaseId ?? null,
          mode:
            input.mode === 'ASK'
              ? KnowledgeQueryMode.ASK
              : KnowledgeQueryMode.SEARCH,
          retrievalQuery: truncate(input.retrievalQuery),
          rewriteApplied: input.rewriteApplied ?? false,
          hitCount: input.hitCount,
          topSimilarity: input.topSimilarity ?? null,
          embeddingMs: Math.max(0, Math.trunc(input.embeddingMs)),
          searchMs: Math.max(0, Math.trunc(input.searchMs)),
          generationMs: Math.max(0, Math.trunc(input.generationMs ?? 0)),
          totalMs: Math.max(0, Math.trunc(input.totalMs)),
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
          totalTokens: input.totalTokens,
          refused: input.refused ?? false,
          errorCode: input.errorCode ?? null,
        },
      });
    } catch (error) {
      this.logger.warn(
        `写入知识库查询指标失败：${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  async summary(userId: string, days?: number): Promise<QueryMetricsSummary> {
    const windowDays = normalizeDays(days);
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    const where = { userId, createdAt: { gte: since } };

    try {
      const [aggregate, grouped, refusedQueries] = await Promise.all([
        this.prisma.knowledgeQueryLog.aggregate({
          where,
          _count: { _all: true },
          _avg: { totalMs: true, hitCount: true },
          _max: { totalMs: true },
          _sum: {
            promptTokens: true,
            completionTokens: true,
            totalTokens: true,
          },
        }),
        this.prisma.knowledgeQueryLog.groupBy({
          by: ['mode'],
          where,
          _count: { _all: true },
        }),
        this.prisma.knowledgeQueryLog.count({ where: { ...where, refused: true } }),
      ]);

      const countByMode = (mode: KnowledgeQueryMode): number =>
        grouped.find((row) => row.mode === mode)?._count._all ?? 0;

      return {
        windowDays,
        totalQueries: aggregate._count._all,
        searchQueries: countByMode(KnowledgeQueryMode.SEARCH),
        askQueries: countByMode(KnowledgeQueryMode.ASK),
        refusedQueries,
        avgTotalMs: round(aggregate._avg.totalMs ?? 0),
        maxTotalMs: aggregate._max.totalMs ?? 0,
        avgHitCount: round(aggregate._avg.hitCount ?? 0),
        totalPromptTokens: aggregate._sum.promptTokens ?? 0,
        totalCompletionTokens: aggregate._sum.completionTokens ?? 0,
        totalTokens: aggregate._sum.totalTokens ?? 0,
      };
    } catch {
      throw new AppError(
        '知识库指标暂时不可用',
        'KNOWLEDGE_METRICS_UNAVAILABLE',
        503,
      );
    }
  }
}

function truncate(value: string): string {
  const normalized = value?.trim() ?? '';
  return normalized.length > MAX_QUERY_LENGTH
    ? normalized.slice(0, MAX_QUERY_LENGTH)
    : normalized;
}

function normalizeDays(days?: number): number {
  if (!Number.isFinite(days)) return DEFAULT_WINDOW_DAYS;
  return Math.min(MAX_WINDOW_DAYS, Math.max(1, Math.trunc(days as number)));
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
