/**
 * 文件作用：验证 RAG Retriever→Prompt→LLM→引用解析链路（Week 6 Day 3）。
 *
 * LangChain Runnable 真实执行，检索与模型边界使用 Mock；不访问 Embedding、
 * 数据库或模型供应商，因此可以稳定验证短路、参数传递和响应结构。
 */

require('reflect-metadata');

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { validate } = require('class-validator');
const { plainToInstance } = require('class-transformer');
const {
  KnowledgeAskService,
} = require('../dist/modules/knowledge/knowledge-ask.service.js');
const {
  QueryRewriteService,
} = require('../dist/modules/knowledge/query-rewrite.service.js');
const {
  AskKnowledgeDto,
} = require('../dist/modules/knowledge/dto/ask-knowledge.dto.js');
const { AppError } = require('../dist/common/errors/app-error.js');

function makeHit(overrides = {}) {
  return {
    chunkId: 'chunk-hotel',
    documentId: 'doc-travel',
    documentTitle: '差旅管理制度',
    filename: 'travel-policy.pdf',
    format: 'pdf',
    chunkIndex: 2,
    content: '一线城市住宿标准为每晚六百元，二线城市每晚四百元。',
    page: 2,
    pageEnd: 2,
    sectionPath: ['差旅管理制度', '住宿标准'],
    blockIndexes: [4],
    tokenCount: 30,
    similarity: 0.9,
    ...overrides,
  };
}

function createKnowledge(hits) {
  return {
    calls: [],
    async search(input) {
      this.calls.push(input);
      return {
        query: input.query,
        hits,
        meta: {
          embeddingModel: 'mock-embed',
          dimensions: 1536,
          embeddingMs: 8,
          searchMs: 5,
          totalMs: 13,
          usage: { promptTokens: 4, totalTokens: 4 },
        },
      };
    },
  };
}

function createAi(answer = '一线城市每晚六百元。[S1]') {
  return {
    calls: [],
    async completeMessages(messages, profileId) {
      this.calls.push({ messages, profileId });
      if (answer instanceof Error) throw answer;
      return {
        content: answer,
        model: 'deepseek-chat',
        profileId: profileId ?? 'default',
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
      };
    },
  };
}

function createRewrite(overrides = {}) {
  return {
    calls: [],
    async rewrite(query, profileId) {
      this.calls.push({ query, profileId });
      return {
        originalQuery: query,
        query,
        applied: false,
        status: 'unchanged',
        model: 'deepseek-chat',
        usage: { promptTokens: 20, completionTokens: 5, totalTokens: 25 },
        latencyMs: 3,
        ...overrides,
      };
    },
  };
}

describe('RAG 问答链路', () => {
  test('依次执行检索、Prompt、模型生成与引用解析', async () => {
    const knowledge = createKnowledge([makeHit()]);
    const ai = createAi();
    const service = new KnowledgeAskService(knowledge, ai, createRewrite());

    const result = await service.ask({
      query: '  一线城市住宿标准？ ',
      topK: 3,
      minSimilarity: 0.5,
      filters: { formats: ['pdf'] },
      profileId: 'default',
    });

    assert.equal(knowledge.calls.length, 1);
    assert.equal(knowledge.calls[0].query, '一线城市住宿标准？');
    assert.equal(knowledge.calls[0].topK, 3);
    assert.deepEqual(knowledge.calls[0].filters, { formats: ['pdf'] });

    assert.equal(ai.calls.length, 1);
    assert.equal(ai.calls[0].profileId, 'default');
    assert.deepEqual(ai.calls[0].messages.map((message) => message.role), ['system', 'user']);
    assert.match(ai.calls[0].messages[0].content, /只能依据/);
    assert.match(ai.calls[0].messages[1].content, /<source id="S1">/);

    assert.equal(result.answer, '一线城市每晚六百元。[S1]');
    assert.equal(result.refused, false);
    assert.equal(result.citations.length, 1);
    assert.match(result.citations[0].label, /《差旅管理制度》第 2 页/);
    assert.deepEqual(result.unknownSourceIds, []);
    assert.equal(result.debug.hitCount, 1);
    assert.equal(result.meta.model, 'deepseek-chat');
    assert.equal(result.meta.usage.generation.totalTokens, 120);
    assert.equal(result.meta.usage.embedding.totalTokens, 4);
    assert.ok(result.meta.timing.totalMs >= result.meta.timing.generationMs);
  });

  test('零命中直接拒答，不调用模型', async () => {
    const knowledge = createKnowledge([]);
    const ai = createAi();
    const service = new KnowledgeAskService(knowledge, ai, createRewrite());

    const result = await service.ask({ query: '资料里没有的问题' });

    assert.equal(ai.calls.length, 0);
    assert.equal(result.answer, '根据提供的资料，无法回答这个问题。');
    assert.equal(result.refused, true);
    assert.equal(result.meta.model, null);
    assert.equal(result.meta.usage.generation, null);
    assert.equal(result.meta.timing.generationMs, 0);
    assert.deepEqual(result.citations, []);
  });

  test('topK 同时限制进入 Prompt 的来源数，并记录被省略片段', async () => {
    const knowledge = createKnowledge([
      makeHit(),
      makeHit({ chunkId: 'chunk-other', content: '另一段不应进入上下文的内容。' }),
    ]);
    const ai = createAi();
    const service = new KnowledgeAskService(knowledge, ai, createRewrite());

    const result = await service.ask({ query: '住宿标准', topK: 1 });

    assert.match(ai.calls[0].messages[1].content, /<source id="S1">/);
    assert.doesNotMatch(ai.calls[0].messages[1].content, /chunk-other|另一段不应进入/);
    assert.deepEqual(result.debug.includedChunkIds, ['chunk-hotel']);
    assert.deepEqual(result.debug.omittedChunkIds, ['chunk-other']);
  });

  test('模型虚构的来源编号会进入 unknownSourceIds', async () => {
    const service = new KnowledgeAskService(
      createKnowledge([makeHit()]),
      createAi('这个结论没有有效来源。[S9]'),
      createRewrite(),
    );

    const result = await service.ask({ query: '住宿标准' });

    assert.deepEqual(result.citations, []);
    assert.deepEqual(result.unknownSourceIds, ['S9']);
  });

  test('模型错误保持 AiService 的稳定错误码，不包装成未知异常', async () => {
    const failure = new AppError('模型响应超时', 'AI_TIMEOUT', 504);
    const service = new KnowledgeAskService(
      createKnowledge([makeHit()]),
      createAi(failure),
      createRewrite(),
    );

    await assert.rejects(service.ask({ query: '住宿标准' }), (error) => {
      assert.equal(error.code, 'AI_TIMEOUT');
      assert.equal(error.status, 504);
      return true;
    });
  });
});

describe('查询改写链路', () => {
  test('默认关闭改写，原问题直接用于检索', async () => {
    const rewrite = createRewrite();
    const service = new KnowledgeAskService(createKnowledge([makeHit()]), createAi(), rewrite);

    const result = await service.ask({ query: '酒店多少钱？' });

    assert.equal(rewrite.calls.length, 0);
    assert.equal(result.retrievalQuery, '酒店多少钱？');
    assert.deepEqual(result.rewrite, { enabled: false, applied: false, status: 'disabled' });
    assert.equal(result.meta.usage.rewrite, null);
    assert.equal(result.meta.timing.rewriteMs, 0);
  });

  test('开启后用改写查询检索，但 Prompt 保留用户原问题', async () => {
    const knowledge = createKnowledge([makeHit()]);
    const ai = createAi();
    const rewrite = createRewrite({
      query: '出差 住宿标准 城市 金额',
      applied: true,
      status: 'applied',
    });
    const service = new KnowledgeAskService(knowledge, ai, rewrite);

    const result = await service.ask({
      query: '酒店一晚上多少钱？',
      rewriteQuery: true,
      profileId: 'default',
    });

    assert.equal(rewrite.calls.length, 1);
    assert.equal(rewrite.calls[0].profileId, 'default');
    assert.equal(knowledge.calls[0].query, '出差 住宿标准 城市 金额');
    assert.match(ai.calls[0].messages[1].content, /<question>\n酒店一晚上多少钱？\n<\/question>/);
    assert.equal(result.query, '酒店一晚上多少钱？');
    assert.equal(result.retrievalQuery, '出差 住宿标准 城市 金额');
    assert.deepEqual(result.rewrite, { enabled: true, applied: true, status: 'applied' });
    assert.equal(result.meta.usage.rewrite.totalTokens, 25);
    assert.equal(result.meta.timing.rewriteMs, 3);
  });
});

describe('查询改写器', () => {
  test('清理前缀、引号与换行，返回正式检索查询', async () => {
    const ai = createAi('检索查询：“出差 住宿标准\n 城市 金额”');
    const service = new QueryRewriteService(ai);

    const result = await service.rewrite('酒店多少钱？');

    assert.equal(result.query, '出差 住宿标准 城市 金额');
    assert.equal(result.applied, true);
    assert.equal(result.status, 'applied');
  });

  test('改写与原问题相同则不标记为已应用', async () => {
    const service = new QueryRewriteService(createAi('住宿标准'));

    const result = await service.rewrite('住宿标准');

    assert.equal(result.query, '住宿标准');
    assert.equal(result.applied, false);
    assert.equal(result.status, 'unchanged');
    assert.equal(result.usage.totalTokens, 120);
  });

  test('输出超长时回退原问题并标记 invalid-output', async () => {
    const service = new QueryRewriteService(createAi('x'.repeat(501)));

    const result = await service.rewrite('酒店多少钱？');

    assert.equal(result.query, '酒店多少钱？');
    assert.equal(result.applied, false);
    assert.equal(result.status, 'invalid-output');
  });

  test('模型异常不阻断检索，回退原问题并标记 error', async () => {
    const failure = new AppError('模型响应超时', 'AI_TIMEOUT', 504);
    const service = new QueryRewriteService(createAi(failure));

    const result = await service.rewrite('酒店多少钱？');

    assert.equal(result.query, '酒店多少钱？');
    assert.equal(result.applied, false);
    assert.equal(result.status, 'error');
    assert.equal(result.usage, null);
  });
});

describe('问答 DTO', () => {
  test('继承检索参数并接受公开模型档案 ID', async () => {
    const dto = plainToInstance(AskKnowledgeDto, {
      query: '住宿标准',
      topK: 5,
      minSimilarity: 0.4,
      filters: { formats: ['markdown'] },
      profileId: 'deepseek-chat',
      rewriteQuery: true,
    });

    assert.equal((await validate(dto)).length, 0);
  });

  test('拒绝空问题、越界 topK 与非法档案 ID', async () => {
    const inputs = [
      { query: '   ', profileId: 'default' },
      { query: '住宿', topK: 21 },
      { query: '住宿', profileId: 'DeepSeek' },
      { query: '住宿', profileId: 'bad id' },
      { query: '住宿', rewriteQuery: 'yes' },
    ];

    for (const input of inputs) {
      const errors = await validate(plainToInstance(AskKnowledgeDto, input));
      assert.ok(errors.length > 0, `应拒绝：${JSON.stringify(input)}`);
    }
  });
});
