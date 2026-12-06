/**
 * 文件作用：验证知识库查询指标的记录与汇总（Week 7 Day 5）。
 *
 * 关注三件事：
 * 1. 记录前会截断检索语句、修正负数耗时；
 * 2. 指标写库失败不能影响主流程；
 * 3. 汇总窗口被限制在 1~90 天，聚合结果正确取整。
 */

require('reflect-metadata');

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  KnowledgeMetricsService,
} = require('../dist/modules/knowledge/knowledge-metrics.service.js');

function createFakePrisma(options = {}) {
  const state = { created: [], where: null };

  return {
    state,
    knowledgeQueryLog: {
      async create({ data }) {
        state.created.push(data);
        if (options.createError) throw options.createError;
        return { id: 'log-1', ...data };
      },
      async aggregate({ where }) {
        state.where = where;
        if (options.aggregateError) throw options.aggregateError;
        return {
          _count: { _all: 4 },
          _avg: { totalMs: 120.456, hitCount: 2.5 },
          _max: { totalMs: 300 },
          _sum: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
        };
      },
      async groupBy() {
        return [
          { mode: 'SEARCH', _count: { _all: 3 } },
          { mode: 'ASK', _count: { _all: 1 } },
        ];
      },
      async count() {
        return 1;
      },
    },
  };
}

describe('指标记录', () => {
  test('检索语句截断到 500 字符，负数耗时归零', async () => {
    const prisma = createFakePrisma();
    const service = new KnowledgeMetricsService(prisma);

    await service.record({
      userId: 'user-1',
      knowledgeBaseId: 'kb-1',
      mode: 'ASK',
      retrievalQuery: `  ${'x'.repeat(600)}  `,
      rewriteApplied: true,
      hitCount: 3,
      topSimilarity: 0.88,
      embeddingMs: -5,
      searchMs: 12.9,
      generationMs: 800,
      totalMs: 900,
      promptTokens: 50,
      completionTokens: 20,
      totalTokens: 70,
      refused: true,
    });

    const saved = prisma.state.created[0];
    assert.equal(saved.retrievalQuery.length, 500);
    assert.equal(saved.mode, 'ASK');
    assert.equal(saved.embeddingMs, 0);
    assert.equal(saved.searchMs, 12);
    assert.equal(saved.rewriteApplied, true);
    assert.equal(saved.refused, true);
    assert.equal(saved.knowledgeBaseId, 'kb-1');
  });

  test('写库失败被吞掉，不影响检索主流程', async () => {
    const prisma = createFakePrisma({ createError: new Error('db down') });
    const service = new KnowledgeMetricsService(prisma);

    await assert.doesNotReject(() =>
      service.record({
        userId: 'user-1',
        mode: 'SEARCH',
        retrievalQuery: '住宿标准',
        hitCount: 1,
        embeddingMs: 10,
        searchMs: 5,
        totalMs: 15,
        promptTokens: 2,
        completionTokens: 0,
        totalTokens: 2,
      }),
    );
  });
});

describe('指标汇总', () => {
  test('默认 7 天，返回总量、均值与 Token 汇总', async () => {
    const prisma = createFakePrisma();
    const service = new KnowledgeMetricsService(prisma);

    const summary = await service.summary('user-1');

    assert.equal(summary.windowDays, 7);
    assert.equal(summary.totalQueries, 4);
    assert.equal(summary.searchQueries, 3);
    assert.equal(summary.askQueries, 1);
    assert.equal(summary.refusedQueries, 1);
    assert.equal(summary.avgTotalMs, 120.46);
    assert.equal(summary.maxTotalMs, 300);
    assert.equal(summary.avgHitCount, 2.5);
    assert.equal(summary.totalTokens, 140);
    assert.equal(prisma.state.where.userId, 'user-1');
    assert.ok(prisma.state.where.createdAt.gte instanceof Date);
  });

  test('窗口被限制在 1~90 天', async () => {
    const prisma = createFakePrisma();
    const service = new KnowledgeMetricsService(prisma);

    assert.equal((await service.summary('user-1', 0)).windowDays, 1);
    assert.equal((await service.summary('user-1', 999)).windowDays, 90);
    assert.equal((await service.summary('user-1', Number.NaN)).windowDays, 7);
  });

  test('聚合失败返回稳定的 503 错误码', async () => {
    const prisma = createFakePrisma({ aggregateError: new Error('timeout') });
    const service = new KnowledgeMetricsService(prisma);

    await assert.rejects(
      () => service.summary('user-1'),
      (error) =>
        error.code === 'KNOWLEDGE_METRICS_UNAVAILABLE' &&
        error.status === 503 &&
        !error.message.includes('timeout'),
    );
  });
});
