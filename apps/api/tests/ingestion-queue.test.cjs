/**
 * 文件作用：验证入库队列的抢占、状态机、重试与幂等（Week 7 Day 2）。
 *
 * 不启动定时器（测试里禁用 worker），直接调用 processNext，
 * 用 Fake Prisma 与 Fake KnowledgeService 观察状态流转。
 */

require('reflect-metadata');

process.env.INGESTION_WORKER_ENABLED = 'false';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { AppError } = require('../dist/common/errors/app-error.js');
const {
  IngestionQueueService,
  MAX_INGESTION_ATTEMPTS,
} = require('../dist/modules/knowledge/ingestion-queue.service.js');

function createFakePrisma(options = {}) {
  const state = { created: [], claims: [], taskUpdates: [] };
  let latestTask = { attempts: options.attempts ?? 1 };

  return {
    state,
    ingestionTask: {
      async create({ data }) {
        state.created.push(data);
        return { id: 'task-1' };
      },
      async findFirst({ where }) {
        if (where && where.status === 'QUEUED') {
          return options.candidate === null ? null : (options.candidate ?? {
            id: 'task-1',
            documentId: 'doc-1',
            status: 'QUEUED',
            createdAt: new Date(),
          });
        }
        return options.latestTask === null ? null : {
          id: 'task-1',
          documentId: 'doc-1',
          status: 'SUCCEEDED',
          attempts: 1,
          errorCode: null,
          errorMessage: null,
          startedAt: new Date(),
          finishedAt: new Date(),
          createdAt: new Date(),
          ...options.latestTask,
        };
      },
      async updateMany({ where, data }) {
        state.claims.push({ where, data });
        return { count: options.claimCount ?? 1 };
      },
      async update({ where, data }) {
        state.taskUpdates.push({ where, data });
        latestTask = { ...latestTask, ...data };
        return { id: where.id, ...latestTask };
      },
      async findUnique() {
        return { attempts: options.attempts ?? 1 };
      },
    },
    document: {
      async findUnique() {
        if (options.document === null) return null;
        return { id: 'doc-1', status: options.documentStatus ?? 'PENDING' };
      },
    },
  };
}

function createKnowledge(options = {}) {
  return {
    processed: [],
    abandoned: [],
    async getDocumentState() {
      if (options.missing) return null;
      return { status: options.status ?? 'PENDING' };
    },
    async processDocument(documentId) {
      this.processed.push(documentId);
      if (options.error) throw options.error;
      return { documentId, chunkCount: 2 };
    },
    async abandonDocument(documentId) {
      this.abandoned.push(documentId);
    },
  };
}

function makeService(options = {}) {
  const prisma = createFakePrisma(options);
  const knowledge = createKnowledge(options);
  return {
    prisma,
    knowledge,
    service: new IngestionQueueService(prisma, knowledge),
  };
}

describe('任务抢占与成功', () => {
  test('抢占 QUEUED 任务后处理文档并标记 SUCCEEDED', async () => {
    const { prisma, knowledge, service } = makeService();

    const handled = await service.processNext();

    assert.equal(handled, true);
    assert.equal(prisma.state.claims.length, 1);
    assert.equal(prisma.state.claims[0].where.status, 'QUEUED');
    assert.equal(prisma.state.claims[0].data.status, 'PROCESSING');
    assert.deepEqual(prisma.state.claims[0].data.attempts, { increment: 1 });

    assert.deepEqual(knowledge.processed, ['doc-1']);
    const final = prisma.state.taskUpdates.at(-1);
    assert.equal(final.data.status, 'SUCCEEDED');
    assert.equal(final.data.errorCode, null);
    assert.ok(final.data.finishedAt instanceof Date);
  });

  test('没有待办任务时直接返回，不抢占用 update', async () => {
    const { prisma, knowledge, service } = makeService({ candidate: null });

    const handled = await service.processNext();

    assert.equal(handled, false);
    assert.equal(prisma.state.claims.length, 0);
    assert.equal(knowledge.processed.length, 0);
  });

  test('任务被其他 worker 抢走时不重复处理', async () => {
    const { prisma, knowledge, service } = makeService({ claimCount: 0 });

    const handled = await service.processNext();

    assert.equal(handled, false);
    assert.equal(prisma.state.claims.length, 1);
    assert.equal(knowledge.processed.length, 0);
  });

  test('已 READY 的文档幂等重放：不重复调用模型，直接成功', async () => {
    const { knowledge, prisma, service } = makeService({ status: 'READY' });

    await service.processNext();

    assert.equal(knowledge.processed.length, 0);
    assert.equal(prisma.state.taskUpdates.at(-1).data.status, 'SUCCEEDED');
  });
});

describe('失败与重试', () => {
  test('可重试错误在未达上限时回到 QUEUED，并保留错误码', async () => {
    const { prisma, knowledge, service } = makeService({
      attempts: 1,
      error: new AppError('Embedding 服务调用失败', 'KNOWLEDGE_EMBEDDING_FAILED', 502),
    });

    await service.processNext();

    const retry = prisma.state.taskUpdates.at(-1);
    assert.equal(retry.data.status, 'QUEUED');
    assert.equal(retry.data.errorCode, 'KNOWLEDGE_EMBEDDING_FAILED');
    assert.equal(retry.data.finishedAt, undefined);
    assert.equal(knowledge.abandoned.length, 0);
  });

  test('达到重试上限后终止，并标记文档失败', async () => {
    const { prisma, knowledge, service } = makeService({
      attempts: MAX_INGESTION_ATTEMPTS,
      error: new AppError('向量库暂时不可用', 'KNOWLEDGE_STORE_UNAVAILABLE', 503),
    });

    await service.processNext();

    const final = prisma.state.taskUpdates.at(-1);
    assert.equal(final.data.status, 'FAILED');
    assert.deepEqual(knowledge.abandoned, ['doc-1']);
  });

  test('4xx 客户端错误不重试，直接终止', async () => {
    const { prisma, knowledge, service } = makeService({
      attempts: 1,
      error: new AppError('文档解析失败', 'KNOWLEDGE_PARSE_FAILED', 422),
    });

    await service.processNext();

    const final = prisma.state.taskUpdates.at(-1);
    assert.equal(final.data.status, 'FAILED');
    assert.equal(final.data.errorCode, 'KNOWLEDGE_PARSE_FAILED');
    assert.deepEqual(knowledge.abandoned, ['doc-1']);
  });

  test('文档已删除时任务终止', async () => {
    const { prisma, knowledge, service } = makeService({ missing: true });

    await service.processNext();

    const final = prisma.state.taskUpdates.at(-1);
    assert.equal(final.data.status, 'FAILED');
    assert.equal(final.data.errorCode, 'KNOWLEDGE_DOCUMENT_NOT_FOUND');
    assert.equal(knowledge.processed.length, 0);
  });
});

describe('任务状态查询', () => {
  test('返回文档状态与最近一次任务', async () => {
    const { service } = makeService({
      latestTask: { status: 'PROCESSING', attempts: 2, errorCode: null },
    });

    const status = await service.getStatus('doc-1');

    assert.equal(status.documentId, 'doc-1');
    assert.equal(status.documentStatus, 'PENDING');
    assert.equal(status.task.status, 'PROCESSING');
    assert.equal(status.task.attempts, 2);
  });

  test('文档不存在时返回 404', async () => {
    const { service } = makeService({ document: null });

    await assert.rejects(
      () => service.getStatus('doc-x'),
      (error) => error.code === 'KNOWLEDGE_DOCUMENT_NOT_FOUND' && error.status === 404,
    );
  });

  test('入队只创建 QUEUED 任务', async () => {
    const { prisma, service } = makeService();

    const result = await service.enqueue('doc-1');

    assert.deepEqual(result, { taskId: 'task-1' });
    assert.deepEqual(prisma.state.created, [{ documentId: 'doc-1', status: 'QUEUED' }]);
  });
});
