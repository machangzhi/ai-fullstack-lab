<script setup lang="ts">
/**
 * 文件作用：知识库管理页（Week 7 Day 3）。
 *
 * 左侧管理知识库，右侧管理文档：
 * - 创建 / 选择 / 删除知识库；
 * - 上传文档后立即返回任务，页面轮询状态直到 READY 或 FAILED；
 * - 失败文档可查看任务错误码，而不是只显示一个红色标签。
 *
 * 轮询策略：只在存在 PENDING 文档时开启 2 秒轮询，页面卸载或切换知识库时清理，
 * 避免后台持续请求。
 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ApiClientError } from '@/api/client';
import {
  createKnowledgeBase,
  deleteKnowledgeBase,
  deleteKnowledgeDocument,
  getIngestionStatus,
  listKnowledgeBases,
  listKnowledgeDocuments,
  uploadKnowledgeDocument,
  type AccessRole,
  type DocumentStatus,
  type IngestionStatus,
  type KnowledgeBase,
  type KnowledgeDocument,
} from '@/api/knowledge';
const bases = ref<KnowledgeBase[]>([]);
const selectedBaseId = ref('');
const basesLoading = ref(false);

const newName = ref('');
const newDescription = ref('');
const creating = ref(false);

const documents = ref<KnowledgeDocument[]>([]);
const documentsLoading = ref(false);
const total = ref(0);
const page = ref(1);
const pageSize = 10;
const statusFilter = ref<'' | DocumentStatus>('');
const keyword = ref('');

const uploading = ref(false);
const errorMessage = ref('');
const errorCode = ref('');
const notice = ref('');

const statusByDocument = ref<Record<string, IngestionStatus>>({});
const fileInput = ref<HTMLInputElement | null>(null);

let pollTimer: ReturnType<typeof setInterval> | null = null;

const selectedBase = computed(
  () => bases.value.find((item) => item.id === selectedBaseId.value) ?? null,
);
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const hasPending = computed(() => documents.value.some((doc) => doc.status === 'PENDING'));
const canEdit = computed(
  () => selectedBase.value?.role === 'OWNER' || selectedBase.value?.role === 'EDITOR',
);
const canUpload = computed(() => Boolean(selectedBase.value) && canEdit.value && !uploading.value);

function setError(error: unknown): void {
  if (error instanceof ApiClientError) {
    errorMessage.value = error.message;
    errorCode.value = error.code;
  } else {
    errorMessage.value = error instanceof Error ? error.message : '请求失败，请稍后再试';
    errorCode.value = 'UNKNOWN_ERROR';
  }
}

function clearError(): void {
  errorMessage.value = '';
  errorCode.value = '';
}

async function loadBases(): Promise<void> {
  basesLoading.value = true;
  try {
    bases.value = await listKnowledgeBases();
    if (!selectedBaseId.value && bases.value.length) {
      selectedBaseId.value = bases.value[0].id;
    }
  } catch (error) {
    setError(error);
  } finally {
    basesLoading.value = false;
  }
}

async function onCreateBase(): Promise<void> {
  const name = newName.value.trim();
  if (!name) {
    errorMessage.value = '请输入知识库名称';
    errorCode.value = 'CLIENT_INVALID_INPUT';
    return;
  }

  creating.value = true;
  clearError();
  try {
    const created = await createKnowledgeBase({
      name,
      description: newDescription.value.trim() || undefined,
    });
    newName.value = '';
    newDescription.value = '';
    selectedBaseId.value = created.id;
    await loadBases();
    notice.value = `已创建「${created.name}」`;
  } catch (error) {
    setError(error);
  } finally {
    creating.value = false;
  }
}

async function onDeleteBase(base: KnowledgeBase): Promise<void> {
  const confirmed = window.confirm(
    `删除「${base.name}」会同时删除其中 ${base.documentCount} 篇文档与全部切片，确定继续？`,
  );
  if (!confirmed) return;

  clearError();
  try {
    await deleteKnowledgeBase(base.id);
    if (selectedBaseId.value === base.id) selectedBaseId.value = '';
    documents.value = [];
    total.value = 0;
    await loadBases();
    notice.value = `已删除「${base.name}」`;
  } catch (error) {
    setError(error);
  }
}

async function loadDocuments(): Promise<void> {
  if (!selectedBaseId.value) {
    documents.value = [];
    total.value = 0;
    return;
  }

  documentsLoading.value = true;
  try {
    const result = await listKnowledgeDocuments(selectedBaseId.value, {
      page: page.value,
      pageSize,
      status: statusFilter.value || undefined,
      q: keyword.value || undefined,
    });
    documents.value = result.items;
    total.value = result.total;
    if (page.value > result.totalPages && result.totalPages > 0) {
      page.value = result.totalPages;
      await loadDocuments();
      return;
    }
    schedulePolling();
  } catch (error) {
    setError(error);
  } finally {
    documentsLoading.value = false;
  }
}

function schedulePolling(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (!hasPending.value) return;

  pollTimer = setInterval(() => {
    void refreshStatuses();
  }, 2000);
}

/** 轮询只为更新状态：全部到达终态后停止，并刷新一次列表拿切片数。 */
async function refreshStatuses(): Promise<void> {
  if (!selectedBaseId.value) return;
  const pending = documents.value.filter((doc) => doc.status === 'PENDING');
  if (!pending.length) {
    schedulePolling();
    return;
  }

  let changed = false;
  await Promise.all(
    pending.map(async (doc) => {
      try {
        const status = await getIngestionStatus(selectedBaseId.value, doc.id);
        statusByDocument.value[doc.id] = status;
        if (status.documentStatus !== 'PENDING') changed = true;
      } catch {
        // 单条失败不打断其他文档；列表刷新时会纠正状态。
      }
    }),
  );

  if (changed) {
    await loadDocuments();
  }
}

async function onUpload(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || !selectedBase.value) return;

  uploading.value = true;
  clearError();
  notice.value = '';
  try {
    const accepted = await uploadKnowledgeDocument(selectedBase.value.id, file);
    notice.value = `「${accepted.filename}」已入队，处理完成后会自动刷新`;
    page.value = 1;
    await loadDocuments();
  } catch (error) {
    setError(error);
  } finally {
    uploading.value = false;
    input.value = '';
  }
}

async function onDeleteDocument(doc: KnowledgeDocument): Promise<void> {
  if (!selectedBase.value) return;
  if (!window.confirm(`删除文档「${doc.title}」及其全部切片？`)) return;

  clearError();
  try {
    await deleteKnowledgeDocument(selectedBase.value.id, doc.id);
    delete statusByDocument.value[doc.id];
    await Promise.all([loadDocuments(), loadBases()]);
  } catch (error) {
    setError(error);
  }
}

async function inspectDocument(doc: KnowledgeDocument): Promise<void> {
  if (!selectedBase.value) return;
  try {
    statusByDocument.value[doc.id] = await getIngestionStatus(
      selectedBase.value.id,
      doc.id,
    );
  } catch (error) {
    setError(error);
  }
}

function statusText(doc: KnowledgeDocument): string {
  const task = statusByDocument.value[doc.id]?.task;
  if (doc.status === 'READY') return '可检索';
  if (doc.status === 'FAILED') return '处理失败';
  if (task?.status === 'PROCESSING') return '处理中';
  return '排队中';
}

function statusClass(doc: KnowledgeDocument): string {
  if (doc.status === 'READY') return 'ok';
  if (doc.status === 'FAILED') return 'bad';
  return 'pending';
}

function roleText(role: AccessRole): string {
  if (role === 'OWNER') return '所有者';
  return role === 'EDITOR' ? '可编辑' : '只读';
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString('zh-CN', { hour12: false });
}

function formatSize(chars: number): string {
  if (chars >= 10000) return `${(chars / 10000).toFixed(1)} 万字`;
  return `${chars} 字`;
}

function changePage(next: number): void {
  if (next < 1 || next > totalPages.value) return;
  page.value = next;
  void loadDocuments();
}

watch(selectedBaseId, () => {
  page.value = 1;
  statusByDocument.value = {};
  notice.value = '';
  void loadDocuments();
});

watch(statusFilter, () => {
  page.value = 1;
  void loadDocuments();
});

onMounted(() => {
  void loadBases();
});

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
});
</script>

<template>
  <section class="kb-page">
    <header class="page-head">
      <div>
        <p class="eyebrow">Week 07 · 知识库产品化</p>
        <h1>知识库管理</h1>
        <p class="description">
          创建知识库、上传资料并观察入库状态。文档处理在后台完成，页面只负责轮询与展示。
        </p>
      </div>
      <span class="week-tag">Day 3</span>
    </header>

    <div v-if="errorMessage" class="error-panel" role="alert">
      <strong>{{ errorMessage }}</strong>
      <code>{{ errorCode }}</code>
      <p v-if="errorCode.includes('EMBEDDING')">
        服务端尚未配置 Embedding。文档会停留在排队/失败状态，配置密钥后重新上传即可。
      </p>
    </div>

    <div class="layout">
      <!-- 左：知识库 -->
      <aside class="panel bases-panel">
        <div class="panel-head">
          <h2>知识库</h2>
          <span class="count">{{ bases.length }}</span>
        </div>

        <form class="create-form" @submit.prevent="onCreateBase">
          <input
            v-model="newName"
            type="text"
            maxlength="64"
            placeholder="新知识库名称"
            :disabled="creating"
          >
          <input
            v-model="newDescription"
            type="text"
            maxlength="500"
            placeholder="说明（可选）"
            :disabled="creating"
          >
          <button class="button primary" type="submit" :disabled="creating || !newName.trim()">
            {{ creating ? '创建中…' : '创建' }}
          </button>
        </form>

        <p v-if="basesLoading" class="hint">加载中…</p>
        <p v-else-if="!bases.length" class="hint">还没有知识库，先创建一个。</p>

        <ul v-else class="base-list">
          <li
            v-for="base in bases"
            :key="base.id"
            class="base-item"
            :class="{ active: base.id === selectedBaseId }"
          >
            <button class="base-main" type="button" @click="selectedBaseId = base.id">
              <strong>{{ base.name }}</strong>
              <small>{{ base.documentCount }} 篇文档 · {{ roleText(base.role) }}</small>
            </button>
            <button
              v-if="base.role === 'OWNER'"
              class="icon-button"
              type="button"
              title="删除知识库"
              @click="onDeleteBase(base)"
            >
              ×
            </button>
          </li>
        </ul>
      </aside>

      <!-- 右：文档 -->
      <section class="panel docs-panel">
        <div class="panel-head">
          <div>
            <h2>{{ selectedBase?.name ?? '文档' }}</h2>
            <p v-if="selectedBase" class="base-desc">
              {{ roleText(selectedBase.role) }}
              <template v-if="selectedBase.description"> · {{ selectedBase.description }}</template>
            </p>
          </div>
          <span v-if="selectedBase" class="count">{{ total }} 篇</span>
        </div>

        <template v-if="selectedBase">
          <div class="toolbar">
            <input
              ref="fileInput"
              class="file-input"
              type="file"
              accept=".pdf,.docx,.txt,.md,.markdown"
              :disabled="!canUpload"
              @change="onUpload"
            >
            <button
              class="button primary"
              type="button"
              :disabled="!canUpload"
              @click="fileInput?.click()"
            >
              {{ uploading ? '上传中…' : '上传文档' }}
            </button>

            <select v-model="statusFilter" class="filter" :disabled="documentsLoading">
              <option value="">全部状态</option>
              <option value="PENDING">处理中</option>
              <option value="READY">可检索</option>
              <option value="FAILED">失败</option>
            </select>

            <input
              v-model.trim="keyword"
              class="filter search"
              type="search"
              placeholder="标题或文件名"
              @keyup.enter="page = 1; loadDocuments()"
            >
            <button class="button secondary" type="button" @click="loadDocuments">
              刷新
            </button>
          </div>

          <p v-if="notice" class="notice">{{ notice }}</p>
          <p v-if="!canEdit" class="notice readonly">
            你在这个知识库中是只读角色，上传与删除已隐藏。
          </p>

          <p v-if="documentsLoading && !documents.length" class="hint">加载中…</p>
          <p v-else-if="!documents.length" class="hint empty">
            还没有文档。支持 PDF、DOCX、TXT、Markdown，单文件不超过 10MB。
          </p>

          <ul v-else class="doc-list">
            <li v-for="doc in documents" :key="doc.id" class="doc-item">
              <div class="doc-main">
                <div class="doc-title">
                  <strong>{{ doc.title }}</strong>
                  <span class="status" :class="statusClass(doc)">{{ statusText(doc) }}</span>
                </div>
                <p class="doc-meta">
                  {{ doc.filename }} · {{ doc.format.toUpperCase() }} ·
                  {{ formatSize(doc.charCount) }} · {{ doc.chunkCount }} 切片 ·
                  {{ formatDate(doc.createdAt) }}
                </p>
                <p
                  v-if="doc.status === 'FAILED' && statusByDocument[doc.id]?.task?.errorMessage"
                  class="doc-error"
                >
                  {{ statusByDocument[doc.id].task?.errorCode }}：
                  {{ statusByDocument[doc.id].task?.errorMessage }}
                </p>
              </div>
              <div class="doc-actions">
                <button
                  v-if="doc.status === 'FAILED'"
                  class="link-button"
                  type="button"
                  @click="inspectDocument(doc)"
                >
                  查看原因
                </button>
                <button
                  v-if="canEdit"
                  class="link-button danger"
                  type="button"
                  @click="onDeleteDocument(doc)"
                >
                  删除
                </button>
              </div>
            </li>
          </ul>

          <div v-if="totalPages > 1" class="pager">
            <button
              class="button secondary"
              type="button"
              :disabled="page <= 1"
              @click="changePage(page - 1)"
            >
              上一页
            </button>
            <span>{{ page }} / {{ totalPages }}</span>
            <button
              class="button secondary"
              type="button"
              :disabled="page >= totalPages"
              @click="changePage(page + 1)"
            >
              下一页
            </button>
          </div>
        </template>

        <p v-else class="hint empty">选择或创建一个知识库后管理文档。</p>
      </section>
    </div>
  </section>
</template>

<style scoped>
.kb-page {
  display: grid;
  gap: 18px;
  max-width: 1120px;
  margin: 0 auto;
}

.page-head {
  display: flex;
  align-items: center;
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
p {
  margin-top: 0;
}

h1 {
  margin-bottom: 8px;
  font-size: 30px;
}

.description {
  margin-bottom: 0;
  color: var(--color-text-muted);
  line-height: 1.7;
}

.week-tag {
  flex: 0 0 auto;
  padding: 5px 10px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  color: var(--color-text-muted);
  background: var(--color-surface);
  font-size: 12px;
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

.layout {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}

.panel {
  padding: 18px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
  box-shadow: var(--shadow-card);
}

.panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.panel-head h2 {
  margin-bottom: 3px;
  font-size: 17px;
}

.base-desc {
  margin-bottom: 0;
  color: var(--color-text-muted);
  font-size: 12px;
}

.count {
  flex: 0 0 auto;
  padding: 3px 9px;
  border-radius: 999px;
  color: var(--color-text-muted);
  background: var(--color-surface-muted);
  font-size: 12px;
}

.create-form {
  display: grid;
  gap: 8px;
  margin-bottom: 14px;
}

.create-form input,
.filter {
  width: 100%;
  box-sizing: border-box;
  height: 38px;
  padding: 0 10px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-bg);
  color: var(--color-text);
  font: inherit;
  font-size: 13px;
}

.create-form input:focus,
.filter:focus {
  outline: 2px solid rgba(79, 70, 229, 0.18);
  border-color: var(--color-accent);
}

.base-list,
.doc-list {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.base-item {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
}

.base-item.active {
  border-color: var(--color-accent);
  background: var(--color-surface-muted);
}

.base-main {
  display: grid;
  flex: 1;
  gap: 3px;
  padding: 10px;
  border: 0;
  background: none;
  color: var(--color-text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.base-main small {
  color: var(--color-text-muted);
  font-size: 12px;
}

.icon-button {
  width: 28px;
  height: 28px;
  margin-right: 6px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: none;
  color: var(--color-text-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
}

.icon-button:hover {
  color: #a32222;
  border-color: #f6c9c9;
}

.toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
}

.toolbar .filter {
  width: auto;
  min-width: 120px;
}

.toolbar .search {
  flex: 1 1 160px;
}

.file-input {
  display: none;
}

.button {
  padding: 9px 14px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  font: inherit;
  font-size: 13px;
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

.notice {
  margin-bottom: 12px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  color: #0f7b4f;
  background: #eaf7f0;
  font-size: 13px;
}

.notice.readonly {
  color: #92400e;
  background: #fdf3e2;
}

.doc-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-surface-muted);
}

.doc-main {
  min-width: 0;
}

.doc-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.doc-title strong {
  overflow-wrap: anywhere;
}

.status {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
}

.status.ok {
  color: #0f7b4f;
  background: #e3f5eb;
}

.status.pending {
  color: #92400e;
  background: #fdf3e2;
}

.status.bad {
  color: #a32222;
  background: #fdecec;
}

.doc-meta {
  margin: 6px 0 0;
  color: var(--color-text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.doc-error {
  margin: 8px 0 0;
  color: #a32222;
  font-size: 12px;
  line-height: 1.6;
}

.doc-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 10px;
}

.link-button {
  padding: 0;
  border: 0;
  background: none;
  color: var(--color-accent);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.link-button.danger {
  color: #a32222;
}

.pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 14px;
  color: var(--color-text-muted);
  font-size: 13px;
}

.hint {
  margin-bottom: 0;
  padding: 14px;
  color: var(--color-text-muted);
  font-size: 13px;
  text-align: center;
  line-height: 1.7;
}

.empty {
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
}

@media (max-width: 860px) {
  .layout {
    grid-template-columns: 1fr;
  }

  .week-tag {
    display: none;
  }
}
</style>
