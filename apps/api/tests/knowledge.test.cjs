/**
 * 文件作用：验证上传接收与后台处理编排（Week 7 Day 2）。
 *
 * 上传部分只落盘与建 PENDING 文档；处理部分才解析、切片、向量化。
 * 全部使用 Mock Embedding / 存储 / 向量库，不访问网络、数据库与磁盘。
 */

require('reflect-metadata');

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const { EmbeddingError } = require('@ai-lab/rag');
const { KnowledgeService } = require('../dist/modules/knowledge/knowledge.service.js');
const {
  SearchKnowledgeDto,
} = require('../dist/modules/knowledge/dto/search-knowledge.dto.js');
const {
  VECTOR_DIMENSION,
} = require('../dist/modules/knowledge/vector-store.types.js');
const {
  VectorStoreError,
} = require('../dist/modules/knowledge/vector-store.errors.js');

const MARKDOWN = `# 差旅制度

## 住宿标准

一线城市住宿标准为每晚六百元，二线城市为每晚四百元，其他城市为三百元。
${'出差住宿需要提供酒店发票，发票抬头必须与公司名称一致。'.repeat(20)}

## 报销流程

出差结束后五个工作日内提交报销单，并附上出差申请编号和所有发票原件。
${'报销金额超过五千元需要财务经理审批，电子发票需上传 PDF 原件。'.repeat(20)}
`;

function makeFile(overrides = {}) {
  return {
    knowledgeBaseId: 'kb-1',
    originalname: 'travel.md',
    mimetype: 'text/markdown',
    buffer: Buffer.from(MARKDOWN),
    size: Buffer.byteLength(MARKDOWN),
    ...overrides,
  };
}

function makeEmbeddingResult(texts, dimension = VECTOR_DIMENSION) {
  return {
    items: texts.map((text, index) => ({
      index,
      text,
      vector: Array.from({ length: dimension }, (_value, position) =>
        position === index ? 1 : 0,
      ),
      tokenCount: 1,
    })),
    model: 'mock-embed',
    dimensions: dimension,
    batches: [],
    usage: { promptTokens: texts.length * 2, totalTokens: texts.length * 2 },
    latencyMs: 1,
  };
}

function createGateway(options = {}) {
  return {
    calls: [],
    async embed(texts) {
      this.calls.push(texts);
      if (options.error) throw options.error;
      return makeEmbeddingResult(texts, options.dimension ?? VECTOR_DIMENSION);
    },
  };
}

const PROCESSING_DOCUMENT = {
  id: 'doc-1',
  knowledgeBaseId: 'kb-1',
  filename: 'travel.md',
  mimeType: 'text/markdown',
  format: 'markdown',
  status: 'PENDING',
  storagePath: 'saved/file.md',
};

function createStore(options = {}) {
  return {
    pendingCalls: [],
    replaceCalls: [],
    searchCalls: [],
    failed: [],
    async createPendingDocument(input) {
      this.pendingCalls.push(input);
      if (options.createError) throw options.createError;
      return { documentId: 'doc-1' };
    },
    async getDocumentForProcessing(id) {
      if (options.document === null) return null;
      return options.document ?? { ...PROCESSING_DOCUMENT, id };
    },
    async replaceChunks(input) {
      this.replaceCalls.push(input);
      if (options.storeError) throw options.storeError;
      return { documentId: input.documentId, chunkCount: input.chunks.length };
    },
    async markDocumentFailed(id) {
      this.failed.push(id);
    },
    async searchSimilar(input) {
      this.searchCalls.push(input);
      if (options.searchError) throw options.searchError;
      return options.hits ?? [];
    },
  };
}

function createStorage(options = {}) {
  return {
    saves: [],
    reads: [],
    removes: [],
    async save(buffer, filename) {
      this.saves.push({ size: buffer.length, filename });
      if (options.saveError) throw options.saveError;
      return 'saved/file.md';
    },
    async read(path) {
      this.reads.push(path);
      if (options.readError) throw options.readError;
      return Buffer.from(MARKDOWN);
    },
    async remove(path) {
      this.removes.push(path);
    },
  };
}

function makeService(options = {}) {
  const store = options.store ?? createStore(options.storeOptions);
  const gateway = options.gateway ?? createGateway(options.gatewayOptions);
  const storage = options.storage ?? createStorage(options.storageOptions);
  return { store, gateway, storage, service: new KnowledgeService(store, gateway, storage) };
}

describe('上传接收', () => {
  test('落盘后创建 PENDING 文档，不解析也不调用 Embedding', async () => {
    const { store, gateway, storage, service } = makeService();

    const result = await service.createUpload(makeFile());

    assert.deepEqual(result, {
      documentId: 'doc-1',
      title: 'travel',
      filename: 'travel.md',
      status: 'PENDING',
    });
    assert.equal(storage.saves.length, 1);
    assert.equal(storage.saves[0].size, Buffer.byteLength(MARKDOWN));
    assert.equal(store.pendingCalls.length, 1);
    assert.equal(store.pendingCalls[0].knowledgeBaseId, 'kb-1');
    assert.equal(store.pendingCalls[0].format, 'markdown');
    assert.equal(store.pendingCalls[0].storagePath, 'saved/file.md');
    assert.equal(gateway.calls.length, 0);
    assert.equal(store.replaceCalls.length, 0);
  });

  test('空文件与缺少知识库在上传阶段被拒绝', async () => {
    const { service, storage } = makeService();

    await assert.rejects(
      () => service.createUpload(makeFile({ buffer: Buffer.alloc(0), size: 0 })),
      (error) => error.code === 'KNOWLEDGE_EMPTY_FILE' && error.status === 400,
    );
    await assert.rejects(
      () => service.createUpload(makeFile({ knowledgeBaseId: '  ' })),
      (error) => error.code === 'KNOWLEDGE_INVALID_INPUT' && error.status === 400,
    );
    assert.equal(storage.saves.length, 0);
  });

  test('文件头与扩展名不匹配时拒绝上传', async () => {
    const { service, storage } = makeService();

    await assert.rejects(
      () =>
        service.createUpload(
          makeFile({
            originalname: 'fake.pdf',
            mimetype: 'application/pdf',
            buffer: Buffer.from('# 但内容其实是 Markdown'),
          }),
        ),
      (error) => error.code === 'KNOWLEDGE_INVALID_FILE' && error.status === 400,
    );

    await assert.rejects(
      () =>
        service.createUpload(
          makeFile({
            originalname: 'binary.txt',
            buffer: Buffer.from([0x41, 0x00, 0x42]),
          }),
        ),
      (error) => error.code === 'KNOWLEDGE_INVALID_FILE' && error.status === 400,
    );

    assert.equal(storage.saves.length, 0);
  });

  test('建文档失败时删除已落盘文件，避免产生无主文件', async () => {
    const { service, storage } = makeService({
      storeOptions: { createError: new VectorStoreError('DB_ERROR', 'insert failed') },
    });

    await assert.rejects(
      () => service.createUpload(makeFile()),
      (error) => error.code === 'KNOWLEDGE_STORE_UNAVAILABLE' && error.status === 503,
    );
    assert.deepEqual(storage.removes, ['saved/file.md']);
  });
});

describe('后台处理文档', () => {
  test('解析 Markdown、切片、向量化并整体替换切片', async () => {
    const { store, gateway, storage, service } = makeService();

    const result = await service.processDocument('doc-1');

    assert.equal(result.documentId, 'doc-1');
    assert.equal(result.title, '差旅制度');
    assert.equal(result.format, 'markdown');
    assert.ok(result.chunkCount >= 2);
    assert.equal(result.chunkStrategy, 'markdown');
    assert.equal(result.embeddingModel, 'mock-embed');
    assert.equal(result.dimensions, VECTOR_DIMENSION);
    assert.equal(result.usage.totalTokens, result.chunkCount * 2);
    assert.ok(result.metrics.totalMs >= 0);

    assert.equal(store.replaceCalls.length, 1);
    const replaced = store.replaceCalls[0];
    assert.equal(replaced.documentId, 'doc-1');
    assert.equal(replaced.title, '差旅制度');
    assert.equal(replaced.chunks.length, result.chunkCount);
    assert.equal(replaced.chunks[0].embedding.length, VECTOR_DIMENSION);
    assert.ok(Array.isArray(replaced.chunks[0].sectionPath));

    assert.equal(gateway.calls.length, 1);
    assert.equal(storage.reads[0], 'saved/file.md');
    assert.deepEqual(storage.removes, ['saved/file.md']);
  });

  test('文档不存在与缺少原文件分别返回 404 / 400', async () => {
    const missing = makeService({ storeOptions: { document: null } });
    await assert.rejects(
      () => missing.service.processDocument('doc-x'),
      (error) => error.code === 'KNOWLEDGE_DOCUMENT_NOT_FOUND' && error.status === 404,
    );

    const noFile = makeService({
      storeOptions: { document: { ...PROCESSING_DOCUMENT, storagePath: null } },
    });
    await assert.rejects(
      () => noFile.service.processDocument('doc-1'),
      (error) => error.code === 'KNOWLEDGE_FILE_MISSING' && error.status === 400,
    );
  });

  test('原文件读取失败映射为 400，便于任务直接终止而不重试', async () => {
    const { service } = makeService({ storageOptions: { readError: new Error('ENOENT') } });

    await assert.rejects(
      () => service.processDocument('doc-1'),
      (error) => error.code === 'KNOWLEDGE_FILE_MISSING' && error.status === 400,
    );
  });

  test('Embedding 未配置返回 503，且不写库、不删除原文件', async () => {
    const { store, storage, service } = makeService({
      gatewayOptions: { error: new EmbeddingError('INVALID_CONFIG', '缺少 EMBEDDING_API_KEY') },
    });

    await assert.rejects(
      () => service.processDocument('doc-1'),
      (error) =>
        error.code === 'KNOWLEDGE_EMBEDDING_UNAVAILABLE' &&
        error.status === 503 &&
        !error.message.includes('EMBEDDING_API_KEY='),
    );
    assert.equal(store.replaceCalls.length, 0);
    assert.deepEqual(storage.removes, []);
  });

  test('Embedding 失败与维度不一致分别映射为 502 / 503', async () => {
    const failed = makeService({
      gatewayOptions: { error: new EmbeddingError('HTTP_ERROR', 'HTTP 500') },
    });
    await assert.rejects(
      () => failed.service.processDocument('doc-1'),
      (error) => error.code === 'KNOWLEDGE_EMBEDDING_FAILED' && error.status === 502,
    );

    const mismatched = makeService({ gatewayOptions: { dimension: 3 } });
    await assert.rejects(
      () => mismatched.service.processDocument('doc-1'),
      (error) => error.code === 'KNOWLEDGE_VECTOR_MISMATCH' && error.status === 503,
    );
    assert.equal(mismatched.store.replaceCalls.length, 0);
  });

  test('向量库异常映射为 503，且保留原文件供重试', async () => {
    const { storage, service } = makeService({
      storeOptions: { storeError: new VectorStoreError('DB_ERROR', 'connection lost') },
    });

    await assert.rejects(
      () => service.processDocument('doc-1'),
      (error) =>
        error.code === 'KNOWLEDGE_STORE_UNAVAILABLE' &&
        error.status === 503 &&
        !error.message.includes('connection lost'),
    );
    assert.equal(storage.removes.length, 0);
  });

  test('不支持的文件扩展在解析阶段返回 400', async () => {
    const { service } = makeService({
      storeOptions: {
        document: {
          ...PROCESSING_DOCUMENT,
          filename: 'malware.exe',
          mimeType: 'application/octet-stream',
        },
      },
    });

    await assert.rejects(
      () => service.processDocument('doc-1'),
      (error) => error.code === 'KNOWLEDGE_UNSUPPORTED_FORMAT' && error.status === 400,
    );
  });
});

describe('知识库检索', () => {
  const hit = {
    chunkId: 'chunk-1',
    documentId: 'doc-1',
    documentTitle: '差旅制度',
    filename: 'travel.md',
    format: 'markdown',
    chunkIndex: 0,
    content: '一线城市住宿标准为每晚六百元。',
    page: null,
    pageEnd: null,
    sectionPath: ['差旅制度', '住宿标准'],
    blockIndexes: [0],
    tokenCount: 18,
    similarity: 0.91,
  };

  test('问题向量化后按参数检索，并返回耗时与用量', async () => {
    const { store, gateway, service } = makeService({
      storeOptions: { hits: [hit] },
    });

    const result = await service.search({
      query: '  住宿标准是多少？  ',
      topK: 3,
      documentId: 'doc-1',
      knowledgeBaseId: 'kb-1',
      knowledgeBaseIds: ['kb-1', 'kb-2'],
      minSimilarity: 0.5,
      filters: {
        formats: ['markdown'],
        titleContains: '差旅',
        sectionPathPrefix: ['差旅制度', '住宿标准'],
        metadata: { source: 'test' },
      },
    });

    assert.equal(result.query, '住宿标准是多少？');
    assert.deepEqual(result.hits, [hit]);
    assert.equal(result.meta.embeddingModel, 'mock-embed');
    assert.equal(result.meta.dimensions, VECTOR_DIMENSION);
    assert.equal(result.meta.usage.promptTokens, 2);
    assert.ok(result.meta.totalMs >= 0);

    assert.equal(gateway.calls.length, 1);
    assert.deepEqual(gateway.calls[0], ['住宿标准是多少？']);
    assert.equal(store.searchCalls.length, 1);
    assert.equal(store.searchCalls[0].embedding.length, VECTOR_DIMENSION);
    assert.equal(store.searchCalls[0].topK, 3);
    assert.equal(store.searchCalls[0].documentId, 'doc-1');
    assert.equal(store.searchCalls[0].knowledgeBaseId, 'kb-1');
    assert.deepEqual(store.searchCalls[0].knowledgeBaseIds, ['kb-1', 'kb-2']);
    assert.equal(store.searchCalls[0].minSimilarity, 0.5);
    assert.deepEqual(store.searchCalls[0].filters, {
      formats: ['markdown'],
      titleContains: '差旅',
      sectionPathPrefix: ['差旅制度', '住宿标准'],
      metadata: { source: 'test' },
    });
  });

  test('可访问范围为空时不调用 Embedding，直接返回空结果', async () => {
    const { gateway, service } = makeService();

    const result = await service.search({ query: '住宿标准', knowledgeBaseIds: [] });

    assert.deepEqual(result.hits, []);
    assert.equal(result.meta.embeddingModel, 'none');
    assert.equal(result.meta.totalMs, 0);
    assert.equal(gateway.calls.length, 0);
  });

  test('空问题与维度不一致直接失败', async () => {
    const normal = makeService();
    await assert.rejects(
      () => normal.service.search({ query: '   ' }),
      (error) => error.code === 'KNOWLEDGE_INVALID_INPUT' && error.status === 400,
    );

    const mismatched = makeService({ gatewayOptions: { dimension: 3 } });
    await assert.rejects(
      () => mismatched.service.search({ query: '住宿' }),
      (error) => error.code === 'KNOWLEDGE_VECTOR_MISMATCH' && error.status === 503,
    );
  });
});

describe('检索 DTO', () => {
  test('合法参数通过，越界参数被拒绝', async () => {
    const valid = plainToInstance(SearchKnowledgeDto, {
      query: '住宿标准',
      topK: 5,
      minSimilarity: 0.3,
      knowledgeBaseId: 'kb-1',
    });
    assert.equal((await validate(valid)).length, 0);

    const invalidInputs = [
      { query: '' },
      { query: '住宿', topK: 0 },
      { query: '住宿', topK: 21 },
      { query: '住宿', minSimilarity: 1.2 },
      { query: '住宿', knowledgeBaseId: '   ' },
    ];
    for (const input of invalidInputs) {
      const errors = await validate(plainToInstance(SearchKnowledgeDto, input));
      assert.ok(errors.length > 0, `应拒绝：${JSON.stringify(input)}`);
    }
  });

  test('嵌套过滤条件合法时通过，非法时被拒绝', async () => {
    const valid = plainToInstance(SearchKnowledgeDto, {
      query: '住宿',
      filters: { formats: ['markdown'], metadata: { source: 'pdf-info' } },
    });
    assert.equal((await validate(valid)).length, 0);

    const invalid = plainToInstance(SearchKnowledgeDto, {
      query: '住宿',
      filters: { formats: ['exe'] },
    });
    assert.ok((await validate(invalid)).length > 0);
  });
});
