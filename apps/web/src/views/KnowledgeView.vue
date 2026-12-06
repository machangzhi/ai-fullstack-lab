<script setup lang="ts">
/**
 * 文件作用：RAG 检索调试与问答验收页（Week 6 Day 6）。
 *
 * 「仅检索」隔离观察 Top-K、阈值与过滤；「RAG 问答」观察完整链路。
 * 页面显式展示改写前后查询、引用、未知编号、上下文预算和各阶段耗时，
 * 让检索失败与生成失败可以被区分，而不是只看到一个最终回答。
 */

import { computed, ref } from 'vue';
import { ApiClientError } from '@/api/client';
import {
  askKnowledge,
  searchKnowledge,
  type KnowledgeAskResult,
  type KnowledgeFormat,
  type KnowledgeSearchHit,
  type KnowledgeSearchRequest,
  type KnowledgeSearchResult,
} from '@/api/knowledge';

type RunMode = 'search' | 'ask';

const query = ref('一线城市住宿标准是多少？');
const topK = ref(5);
const minSimilarity = ref(0.2);
const format = ref<'' | KnowledgeFormat>('');
const rewriteQuery = ref(false);

const loadingMode = ref<RunMode | null>(null);
const activeMode = ref<RunMode>('search');
const errorMessage = ref('');
const errorCode = ref('');
const searchResult = ref<KnowledgeSearchResult | null>(null);
const askResult = ref<KnowledgeAskResult | null>(null);

const rawResult = computed(() => activeMode.value === 'search' ? searchResult.value : askResult.value);
const hasResult = computed(() => Boolean(rawResult.value));

const rewriteStatusNames = {
  disabled: '未开启',
  applied: '已应用',
  unchanged: '改写相同',
  'invalid-output': '输出无效，已回退',
  error: '调用失败，已回退',
};

function makePayload(): KnowledgeSearchRequest {
  return {
    query: query.value.trim(),
    topK: topK.value,
    minSimilarity: minSimilarity.value,
    filters: format.value ? { formats: [format.value] } : undefined,
  };
}

async function run(mode: RunMode): Promise<void> {
  if (!query.value.trim()) {
    errorMessage.value = '请输入要检索的问题';
    errorCode.value = 'CLIENT_INVALID_INPUT';
    return;
  }

  loadingMode.value = mode;
  activeMode.value = mode;
  errorMessage.value = '';
  errorCode.value = '';
  searchResult.value = null;
  askResult.value = null;

  try {
    if (mode === 'search') {
      searchResult.value = await searchKnowledge(makePayload());
    } else {
      askResult.value = await askKnowledge({
        ...makePayload(),
        rewriteQuery: rewriteQuery.value,
      });
    }
  } catch (error) {
    if (error instanceof ApiClientError) {
      errorMessage.value = error.message;
      errorCode.value = error.code;
    } else {
      errorMessage.value = error instanceof Error ? error.message : '请求失败，请稍后再试';
      errorCode.value = 'UNKNOWN_ERROR';
    }
  } finally {
    loadingMode.value = null;
  }
}

function similarityText(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function sourceLocation(hit: KnowledgeSearchHit): string {
  const section = hit.sectionPath.length ? hit.sectionPath.join(' / ') : hit.filename;
  const location = hit.page === null ? `切片 ${hit.chunkIndex + 1}` : `第 ${hit.page} 页`;
  return `${section} · ${location}`;
}

function rewriteStatusText(status: KnowledgeAskResult['rewrite']['status']): string {
  return rewriteStatusNames[status];
}
</script>

<template>
  <section class="knowledge-page">
    <header class="page-head">
      <div>
        <p class="eyebrow">
          Week 06 · RAG 检索质量与问答
        </p>
        <h1>检索调试台</h1>
        <p class="description">
          分别检查检索命中与完整问答链路，定位问题出在查询改写、Top-K、引用还是模型生成。
        </p>
      </div>
      <span class="week-tag">Day 6 验收</span>
    </header>

    <form
      class="query-panel"
      @submit.prevent="run('ask')"
    >
      <label class="field query-field">
        <span>问题</span>
        <textarea
          v-model="query"
          rows="3"
          maxlength="500"
          placeholder="输入知识库问题，例如：一线城市住宿标准是多少？"
        />
      </label>

      <div class="controls">
        <label class="field compact">
          <span>Top-K</span>
          <input
            v-model.number="topK"
            type="number"
            min="1"
            max="20"
            required
          >
        </label>
        <label class="field compact">
          <span>相似度阈值</span>
          <input
            v-model.number="minSimilarity"
            type="number"
            min="0"
            max="1"
            step="0.05"
            required
          >
        </label>
        <label class="field compact">
          <span>文档格式</span>
          <select v-model="format">
            <option value="">全部格式</option>
            <option value="pdf">PDF</option>
            <option value="markdown">Markdown</option>
            <option value="txt">TXT</option>
          </select>
        </label>
        <label class="switch-field">
          <input
            v-model="rewriteQuery"
            type="checkbox"
          >
          <span>
            <strong>查询改写</strong>
            <small>仅 RAG 问答时生效</small>
          </span>
        </label>
      </div>

      <div class="actions">
        <button
          class="button secondary"
          type="button"
          :disabled="loadingMode !== null"
          @click="run('search')"
        >
          {{ loadingMode === 'search' ? '检索中…' : '仅检索' }}
        </button>
        <button
          class="button primary"
          type="submit"
          :disabled="loadingMode !== null"
        >
          {{ loadingMode === 'ask' ? '生成中…' : 'RAG 问答' }}
        </button>
      </div>
    </form>

    <div
      v-if="errorMessage"
      class="error-panel"
      role="alert"
    >
      <strong>{{ errorMessage }}</strong>
      <code>{{ errorCode }}</code>
      <p v-if="errorCode.includes('EMBEDDING')">
        服务端尚未配置或无法使用 Embedding。请先检查 EMBEDDING_API_KEY、Base URL、模型名和 1536 维配置。
      </p>
    </div>

    <section
      v-if="searchResult"
      class="result-section"
    >
      <header class="result-head">
        <div>
          <h2>检索结果</h2>
          <p>{{ searchResult.hits.length }} 条命中 · {{ searchResult.meta.embeddingModel }}</p>
        </div>
        <span class="metric">{{ searchResult.meta.totalMs }} ms</span>
      </header>

      <p
        v-if="searchResult.hits.length === 0"
        class="empty"
      >
        当前阈值和过滤条件下没有命中。可降低阈值、增大 Top-K 或检查查询改写。
      </p>

      <div
        v-else
        class="hit-list"
      >
        <article
          v-for="(hit, index) in searchResult.hits"
          :key="hit.chunkId"
          class="hit-card"
        >
          <header>
            <span class="rank">#{{ index + 1 }}</span>
            <div class="hit-title">
              <strong>{{ hit.documentTitle }}</strong>
              <small>{{ sourceLocation(hit) }}</small>
            </div>
            <span class="score">{{ similarityText(hit.similarity) }}</span>
          </header>
          <p class="chunk-content">
            {{ hit.content }}
          </p>
          <footer>
            <code>{{ hit.chunkId }}</code>
            <span>{{ hit.tokenCount }} tokens · {{ hit.format }}</span>
          </footer>
        </article>
      </div>
    </section>

    <template v-if="askResult">
      <section
        class="answer-section"
        :class="{ refused: askResult.refused }"
      >
        <header class="result-head">
          <div>
            <h2>RAG 回答</h2>
            <p>{{ askResult.meta.model ?? '未调用生成模型' }}</p>
          </div>
          <span class="answer-status">{{ askResult.refused ? '已拒答' : '已生成' }}</span>
        </header>
        <p class="answer-text">
          {{ askResult.answer }}
        </p>

        <div
          v-if="askResult.citations.length"
          class="citations"
        >
          <h3>引用来源</h3>
          <ul>
            <li
              v-for="citation in askResult.citations"
              :key="citation.id"
            >
              {{ citation.label }}
              <code>{{ citation.chunkId }}</code>
            </li>
          </ul>
        </div>
        <p
          v-if="askResult.unknownSourceIds.length"
          class="warning"
        >
          模型输出了不存在的引用编号：{{ askResult.unknownSourceIds.join('、') }}
        </p>
      </section>

      <section class="debug-section">
        <header class="result-head">
          <div>
            <h2>链路调试</h2>
            <p>改写、上下文预算与各阶段耗时</p>
          </div>
          <span class="metric">{{ askResult.meta.timing.totalMs }} ms</span>
        </header>

        <dl class="debug-grid">
          <div class="wide">
            <dt>用户原问题</dt>
            <dd>{{ askResult.query }}</dd>
          </div>
          <div class="wide">
            <dt>实际检索查询</dt>
            <dd>{{ askResult.retrievalQuery }}</dd>
          </div>
          <div>
            <dt>改写状态</dt>
            <dd>{{ rewriteStatusText(askResult.rewrite.status) }}</dd>
          </div>
          <div>
            <dt>检索命中</dt>
            <dd>{{ askResult.debug.hitCount }} 条</dd>
          </div>
          <div>
            <dt>进入 Prompt</dt>
            <dd>{{ askResult.debug.includedChunkIds.length }} 条</dd>
          </div>
          <div>
            <dt>预算省略</dt>
            <dd>{{ askResult.debug.omittedChunkIds.length }} 条</dd>
          </div>
          <div>
            <dt>上下文估算</dt>
            <dd>{{ askResult.debug.estimatedContextTokens }} tokens</dd>
          </div>
          <div>
            <dt>改写 / 检索 / 生成</dt>
            <dd>
              {{ askResult.meta.timing.rewriteMs }} /
              {{ askResult.meta.timing.embeddingMs + askResult.meta.timing.searchMs }} /
              {{ askResult.meta.timing.generationMs }} ms
            </dd>
          </div>
        </dl>

        <div
          v-if="askResult.debug.omittedChunkIds.length"
          class="omitted"
        >
          <span>被省略片段：</span>
          <code
            v-for="id in askResult.debug.omittedChunkIds"
            :key="id"
          >{{ id }}</code>
        </div>
      </section>
    </template>

    <details
      v-if="hasResult"
      class="raw-details"
    >
      <summary>查看原始调试数据</summary>
      <pre>{{ JSON.stringify(rawResult, null, 2) }}</pre>
    </details>

    <p
      v-else-if="!loadingMode && !errorMessage"
      class="initial-hint"
    >
      建议先点「仅检索」确认相关片段能进入 Top-K，再点「RAG 问答」检查引用与回答。
    </p>
  </section>
</template>

<style scoped>
.knowledge-page {
  display: grid;
  gap: 18px;
  max-width: 1080px;
  margin: 0 auto;
}

.page-head,
.result-head,
.hit-card header,
.hit-card footer,
.actions,
.controls {
  display: flex;
  align-items: center;
}

.page-head {
  justify-content: space-between;
  gap: 20px;
}

.eyebrow {
  margin: 0 0 6px;
  color: var(--color-accent);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.08em;
}

h1,
h2,
h3,
p {
  margin-top: 0;
}

h1 {
  margin-bottom: 8px;
  font-size: 30px;
}

.description,
.result-head p {
  margin-bottom: 0;
  color: var(--color-text-muted);
  line-height: 1.7;
}

.week-tag,
.metric,
.answer-status {
  flex: 0 0 auto;
  padding: 5px 10px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text-muted);
  background: var(--color-surface);
  font-size: 12px;
}

.query-panel,
.result-section,
.answer-section,
.debug-section {
  padding: 20px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}

.field {
  display: grid;
  gap: 7px;
  color: var(--color-text-muted);
  font-size: 13px;
}

.query-field textarea,
.field input,
.field select {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
}

.query-field textarea {
  resize: vertical;
  min-height: 78px;
  padding: 12px;
  line-height: 1.6;
}

.field input,
.field select {
  height: 40px;
  padding: 0 10px;
}

.query-field textarea:focus,
.field input:focus,
.field select:focus {
  outline: 2px solid rgba(79, 70, 229, 0.18);
  border-color: var(--color-accent);
}

.controls {
  flex-wrap: wrap;
  gap: 14px;
  margin-top: 16px;
}

.compact {
  min-width: 140px;
  flex: 1 1 140px;
}

.switch-field {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 170px;
  cursor: pointer;
}

.switch-field input {
  width: 17px;
  height: 17px;
  accent-color: var(--color-accent);
}

.switch-field span {
  display: grid;
  gap: 2px;
}

.switch-field small {
  color: var(--color-text-muted);
}

.actions {
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}

.button {
  min-width: 112px;
  padding: 10px 16px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.button.primary {
  color: white;
  background: var(--color-accent);
}

.button.secondary {
  color: var(--color-accent);
  border-color: var(--color-border);
  background: var(--color-surface-muted);
}

.error-panel {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 14px 16px;
  border: 1px solid #f6c9c9;
  border-radius: var(--radius-md);
  color: #a32222;
  background: #fdecec;
}

.error-panel p {
  width: 100%;
  margin-bottom: 0;
  font-size: 13px;
}

.result-head {
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 16px;
}

.result-head h2 {
  margin-bottom: 3px;
  font-size: 17px;
}

.result-head p {
  font-size: 12px;
}

.hit-list {
  display: grid;
  gap: 12px;
}

.hit-card {
  padding: 15px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}

.hit-card header {
  gap: 11px;
}

.rank {
  color: var(--color-accent);
  font-weight: 700;
}

.hit-title {
  display: grid;
  flex: 1;
  gap: 3px;
}

.hit-title small,
.hit-card footer {
  color: var(--color-text-muted);
  font-size: 12px;
}

.score {
  color: #0f7b4f;
  font-weight: 700;
}

.chunk-content {
  margin: 12px 0;
  line-height: 1.75;
  white-space: pre-wrap;
}

.hit-card footer {
  justify-content: space-between;
  gap: 12px;
}

.empty,
.initial-hint {
  margin-bottom: 0;
  padding: 16px;
  color: var(--color-text-muted);
  text-align: center;
  line-height: 1.7;
}

.answer-section {
  border-left: 4px solid #0f7b4f;
}

.answer-section.refused {
  border-left-color: #b45309;
}

.answer-text {
  margin-bottom: 16px;
  font-size: 16px;
  line-height: 1.85;
  white-space: pre-wrap;
}

.citations {
  padding-top: 12px;
  border-top: 1px solid var(--color-border);
}

.citations h3 {
  margin-bottom: 8px;
  font-size: 14px;
}

.citations li {
  margin: 7px 0;
  color: var(--color-text-muted);
  line-height: 1.6;
}

.citations code,
.omitted code {
  margin-left: 6px;
  font-size: 11px;
}

.warning {
  margin-bottom: 0;
  color: #92400e;
}

.debug-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
  margin: 0;
}

.debug-grid div {
  min-width: 0;
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}

.debug-grid .wide {
  grid-column: span 3;
}

.debug-grid dt {
  margin-bottom: 5px;
  color: var(--color-text-muted);
  font-size: 12px;
}

.debug-grid dd {
  margin: 0;
  overflow-wrap: anywhere;
  line-height: 1.55;
}

.omitted {
  margin-top: 12px;
  color: var(--color-text-muted);
  font-size: 12px;
}

.raw-details {
  padding: 14px 16px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

.raw-details summary {
  cursor: pointer;
  color: var(--color-text-muted);
}

.raw-details pre {
  max-height: 460px;
  overflow: auto;
  padding: 14px;
  border-radius: var(--radius-md);
  background: #0f172a;
  color: #e2e8f0;
  font-size: 12px;
  line-height: 1.6;
}

@media (max-width: 720px) {
  .page-head {
    align-items: flex-start;
  }

  .week-tag {
    display: none;
  }

  .debug-grid {
    grid-template-columns: 1fr;
  }

  .debug-grid .wide {
    grid-column: span 1;
  }

  .hit-card footer {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
