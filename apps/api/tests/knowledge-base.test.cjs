/**
 * 文件作用：验证知识库 CRUD 与文档管理（Week 7 Day 1）。
 *
 * 使用 Fake Prisma 捕获查询条件，不连接数据库；
 * 重点验证归属过滤、级联删除前的归属校验、分页与错误映射。
 */

require('reflect-metadata');

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const {
  KnowledgeBaseService,
} = require('../dist/modules/knowledge/knowledge-base.service.js');

function makeBaseRow(overrides = {}) {
  return {
    id: 'kb-1',
    name: '规章制度库',
    description: '差旅与考勤',
    ownerId: 'user-1',
    members: [],
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-02T00:00:00Z'),
    _count: { documents: 3 },
    ...overrides,
  };
}

function createStorage() {
  return {
    removes: [],
    async remove(path) {
      this.removes.push(path);
    },
  };
}

function createFakePrisma(options = {}) {
  const state = {
    creates: [],
    baseDeletes: [],
    documentDeletes: [],
    memberCreates: [],
    memberDeletes: [],
    documentQuery: null,
    documentCountWhere: null,
  };

  return {
    state,
    knowledgeBase: {
      async create({ data }) {
        state.creates.push(data);
        return {
          id: 'kb-new',
          name: data.name,
          description: data.description ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
      },
      async findMany() {
        return options.bases ?? [];
      },
      async findFirst() {
        return options.base ?? null;
      },
      async delete({ where }) {
        state.baseDeletes.push(where);
        return { id: where.id };
      },
    },
    document: {
      async findMany(args) {
        state.documentQuery = args;
        return options.documents ?? [];
      },
      async count({ where }) {
        state.documentCountWhere = where;
        return options.documentTotal ?? 0;
      },
      async findFirst() {
        return options.documentRow ?? null;
      },
      async deleteMany({ where }) {
        state.documentDeletes.push(where);
        return { count: options.deletedCount ?? 1 };
      },
    },
    async $transaction(promises) {
      return Promise.all(promises);
    },
    knowledgeBaseMember: {
      async findMany() {
        return options.memberRows ?? [];
      },
      async create({ data }) {
        state.memberCreates.push(data);
        if (options.memberCreateError) throw options.memberCreateError;
        return { id: 'member-1', createdAt: new Date(), ...data };
      },
      async deleteMany({ where }) {
        state.memberDeletes.push(where);
        return { count: options.memberDeleteCount ?? 1 };
      },
    },
    user: {
      async findUnique() {
        return options.user ?? null;
      },
    },
  };
}

describe('知识库 CRUD', () => {
  test('创建知识库时写入 ownerId，并返回 0 篇文档', async () => {
    const prisma = createFakePrisma();
    const service = new KnowledgeBaseService(prisma, createStorage());

    const result = await service.create('user-1', {
      name: '  规章制度库  ',
      description: '  差旅与考勤  ',
    });

    assert.equal(prisma.state.creates.length, 1);
    assert.deepEqual(prisma.state.creates[0], {
      name: '规章制度库',
      description: '差旅与考勤',
      ownerId: 'user-1',
    });
    assert.equal(result.id, 'kb-new');
    assert.equal(result.name, '规章制度库');
    assert.equal(result.documentCount, 0);
  });

  test('同名知识库映射为 409，不泄露数据库细节', async () => {
    const prisma = createFakePrisma();
    prisma.knowledgeBase.create = async () => {
      const error = new Error('Unique constraint failed');
      error.code = 'P2002';
      throw error;
    };
    const service = new KnowledgeBaseService(prisma, createStorage());

    await assert.rejects(
      () => service.create('user-1', { name: '规章制度库' }),
      (error) =>
        error.code === 'KNOWLEDGE_BASE_EXISTS' &&
        error.status === 409 &&
        !error.message.includes('Unique constraint'),
    );
  });

  test('空名称与超长说明在写库前被拒绝', async () => {
    const prisma = createFakePrisma();
    const service = new KnowledgeBaseService(prisma, createStorage());

    await assert.rejects(
      () => service.create('user-1', { name: '   ' }),
      (error) => error.code === 'KNOWLEDGE_BASE_INVALID_INPUT' && error.status === 400,
    );
    await assert.rejects(
      () => service.create('user-1', { name: '库', description: 'x'.repeat(501) }),
      (error) => error.code === 'KNOWLEDGE_BASE_INVALID_INPUT' && error.status === 400,
    );
    assert.equal(prisma.state.creates.length, 0);
  });

  test('列表返回文档数量', async () => {
    const prisma = createFakePrisma({ bases: [makeBaseRow()] });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const result = await service.list('user-1');

    assert.equal(result.length, 1);
    assert.equal(result[0].documentCount, 3);
  });

  test('不属于自己的知识库统一按 404 处理', async () => {
    const prisma = createFakePrisma({ base: null });
    const service = new KnowledgeBaseService(prisma, createStorage());

    await assert.rejects(
      () => service.get('user-1', 'kb-other'),
      (error) => error.code === 'KNOWLEDGE_BASE_NOT_FOUND' && error.status === 404,
    );
    await assert.rejects(
      () => service.remove('user-1', 'kb-other'),
      (error) => error.code === 'KNOWLEDGE_BASE_NOT_FOUND' && error.status === 404,
    );
    assert.equal(prisma.state.baseDeletes.length, 0);
  });

  test('删除知识库由外键级联清理文档与切片', async () => {
    const prisma = createFakePrisma({ base: makeBaseRow() });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const result = await service.remove('user-1', 'kb-1');

    assert.deepEqual(result, { knowledgeBaseId: 'kb-1' });
    assert.deepEqual(prisma.state.baseDeletes, [{ id: 'kb-1' }]);
  });
});

describe('知识库文档管理', () => {
  test('按状态与关键词分页查询，并带切片数量', async () => {
    const prisma = createFakePrisma({
      base: makeBaseRow(),
      documents: [
        {
          id: 'doc-1',
          title: '差旅制度',
          filename: 'travel.md',
          format: 'markdown',
          status: 'READY',
          charCount: 1200,
          blockCount: 5,
          createdAt: new Date('2026-12-03T00:00:00Z'),
          updatedAt: new Date('2026-12-03T00:00:00Z'),
          _count: { chunks: 6 },
        },
      ],
      documentTotal: 21,
    });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const result = await service.listDocuments('user-1', 'kb-1', {
      page: 2,
      pageSize: 10,
      status: 'READY',
      q: '差旅',
    });

    const query = prisma.state.documentQuery;
    assert.equal(query.where.knowledgeBaseId, 'kb-1');
    assert.equal(query.where.status, 'READY');
    assert.deepEqual(query.where.OR, [
      { title: { contains: '差旅', mode: 'insensitive' } },
      { filename: { contains: '差旅', mode: 'insensitive' } },
    ]);
    assert.equal(query.skip, 10);
    assert.equal(query.take, 10);
    assert.equal(query.orderBy.createdAt, 'desc');

    assert.equal(result.total, 21);
    assert.equal(result.page, 2);
    assert.equal(result.totalPages, 3);
    assert.equal(result.items[0].chunkCount, 6);
  });

  test('每页条数被限制在 1~50', async () => {
    const prisma = createFakePrisma({ base: makeBaseRow() });
    const service = new KnowledgeBaseService(prisma, createStorage());

    await service.listDocuments('user-1', 'kb-1', { page: 0, pageSize: 999 });

    assert.equal(prisma.state.documentQuery.skip, 0);
    assert.equal(prisma.state.documentQuery.take, 50);
  });

  test('删除文档同时限定知识库，避免跨库误删', async () => {
    const prisma = createFakePrisma({ base: makeBaseRow() });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const result = await service.removeDocument('user-1', 'kb-1', 'doc-1');

    assert.deepEqual(result, { documentId: 'doc-1', knowledgeBaseId: 'kb-1' });
    assert.deepEqual(prisma.state.documentDeletes, [
      { id: 'doc-1', knowledgeBaseId: 'kb-1' },
    ]);
  });

  test('文档不存在或不属于该知识库时返回 404', async () => {
    const prisma = createFakePrisma({ base: makeBaseRow(), deletedCount: 0 });
    const service = new KnowledgeBaseService(prisma, createStorage());

    await assert.rejects(
      () => service.removeDocument('user-1', 'kb-1', 'doc-x'),
      (error) => error.code === 'KNOWLEDGE_DOCUMENT_NOT_FOUND' && error.status === 404,
    );
  });

  test('查询别人的知识库文档时先被归属校验拦下', async () => {
    const prisma = createFakePrisma({ base: null });
    const service = new KnowledgeBaseService(prisma, createStorage());

    await assert.rejects(
      () => service.listDocuments('user-1', 'kb-other'),
      (error) => error.code === 'KNOWLEDGE_BASE_NOT_FOUND' && error.status === 404,
    );
    assert.equal(prisma.state.documentQuery, null);
  });
});

describe('知识库权限与成员', () => {
  test('VIEWER 可以读取，但不能删除文档', async () => {
    const prisma = createFakePrisma({
      base: makeBaseRow({ ownerId: 'owner-1', members: [{ role: 'VIEWER' }] }),
    });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const base = await service.get('viewer-1', 'kb-1');
    assert.equal(base.role, 'VIEWER');

    await assert.rejects(
      () => service.removeDocument('viewer-1', 'kb-1', 'doc-1'),
      (error) => error.code === 'KNOWLEDGE_ACCESS_DENIED' && error.status === 403,
    );
    assert.equal(prisma.state.documentDeletes.length, 0);
  });

  test('EDITOR 可以删除文档，但不能删除知识库', async () => {
    const prisma = createFakePrisma({
      base: makeBaseRow({ ownerId: 'owner-1', members: [{ role: 'EDITOR' }] }),
    });
    const service = new KnowledgeBaseService(prisma, createStorage());

    assert.equal(await service.assertCanEdit('editor-1', 'kb-1'), 'EDITOR');
    await assert.rejects(
      () => service.remove('editor-1', 'kb-1'),
      (error) => error.code === 'KNOWLEDGE_ACCESS_DENIED' && error.status === 403,
    );
    assert.equal(prisma.state.baseDeletes.length, 0);
  });

  test('非成员访问返回 404，不泄露知识库是否存在', async () => {
    const prisma = createFakePrisma({ base: null });
    const service = new KnowledgeBaseService(prisma, createStorage());

    await assert.rejects(
      () => service.assertCanRead('outsider-1', 'kb-1'),
      (error) => error.code === 'KNOWLEDGE_BASE_NOT_FOUND' && error.status === 404,
    );
  });

  test('只有所有者可以添加与移除成员', async () => {
    const asEditor = createFakePrisma({
      base: makeBaseRow({ ownerId: 'owner-1', members: [{ role: 'EDITOR' }] }),
    });
    const editorService = new KnowledgeBaseService(asEditor, createStorage());

    await assert.rejects(
      () => editorService.addMember('editor-1', 'kb-1', { email: 'a@b.com', role: 'VIEWER' }),
      (error) => error.code === 'KNOWLEDGE_ACCESS_DENIED' && error.status === 403,
    );
    assert.equal(asEditor.state.memberCreates.length, 0);
  });

  test('按邮箱添加成员并写入角色', async () => {
    const prisma = createFakePrisma({
      base: makeBaseRow(),
      user: { id: 'user-2', email: 'alice@example.com', name: 'Alice' },
    });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const member = await service.addMember('user-1', 'kb-1', {
      email: 'Alice@Example.com',
      role: 'VIEWER',
    });

    assert.equal(member.userId, 'user-2');
    assert.equal(member.email, 'alice@example.com');
    assert.equal(member.role, 'VIEWER');
    assert.deepEqual(prisma.state.memberCreates, [
      { knowledgeBaseId: 'kb-1', userId: 'user-2', role: 'VIEWER' },
    ]);
  });

  test('不能把所有者加为成员，重复添加返回 409', async () => {
    const ownerTarget = createFakePrisma({
      base: makeBaseRow(),
      user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' },
    });
    const ownerService = new KnowledgeBaseService(ownerTarget, createStorage());
    await assert.rejects(
      () => ownerService.addMember('user-1', 'kb-1', { email: 'owner@example.com', role: 'EDITOR' }),
      (error) => error.code === 'KNOWLEDGE_MEMBER_INVALID' && error.status === 400,
    );

    const duplicate = new Error('Unique constraint failed');
    duplicate.code = 'P2002';
    const duplicated = createFakePrisma({
      base: makeBaseRow(),
      user: { id: 'user-2', email: 'alice@example.com', name: 'Alice' },
      memberCreateError: duplicate,
    });
    const duplicatedService = new KnowledgeBaseService(duplicated, createStorage());
    await assert.rejects(
      () => duplicatedService.addMember('user-1', 'kb-1', { email: 'alice@example.com', role: 'VIEWER' }),
      (error) => error.code === 'KNOWLEDGE_MEMBER_EXISTS' && error.status === 409,
    );
  });

  test('成员列表包含所有者本人', async () => {
    const prisma = createFakePrisma({
      base: makeBaseRow(),
      user: { id: 'user-1', email: 'owner@example.com', name: 'Owner' },
      memberRows: [
        {
          id: 'member-1',
          userId: 'user-2',
          role: 'EDITOR',
          createdAt: new Date('2026-12-02T00:00:00Z'),
          user: { id: 'user-2', email: 'alice@example.com', name: 'Alice' },
        },
      ],
    });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const members = await service.listMembers('viewer-1', 'kb-1');

    assert.equal(members.length, 2);
    assert.equal(members[0].role, 'OWNER');
    assert.equal(members[0].email, 'owner@example.com');
    assert.equal(members[1].role, 'EDITOR');
  });

  test('可访问知识库 ID 用于检索范围', async () => {
    const prisma = createFakePrisma({ bases: [{ id: 'kb-1' }, { id: 'kb-2' }] });
    const service = new KnowledgeBaseService(prisma, createStorage());

    const ids = await service.listAccessibleBaseIds('user-1');

    assert.deepEqual(ids, ['kb-1', 'kb-2']);
  });
});
