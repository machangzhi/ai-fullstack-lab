/**
 * 文件作用：生成并解析 RAG 引用（Week 6 Day 2）。
 *
 * 引用编号只在一次回答的上下文内有效：S1 是本次 Prompt 的第一条资料，
 * 不是数据库里的永久 ID。永久回溯使用 chunkId 与 documentId。
 */

import type { RagCitation, RagCitationResolution, RagPromptSource } from './types';

export function createRagCitation(source: RagPromptSource, id: string): RagCitation {
  const page = source.page ?? null;
  const pageEnd = source.pageEnd ?? null;
  const sectionPath = (source.sectionPath ?? []).map((item) => item.trim()).filter(Boolean);
  const documentTitle = source.documentTitle.trim() || source.filename;

  return {
    id,
    chunkId: source.chunkId,
    documentId: source.documentId,
    documentTitle,
    filename: source.filename,
    page,
    pageEnd,
    sectionPath,
    label: `[${id}] 《${documentTitle}》${formatLocation(source, page, pageEnd)}${
      sectionPath.length ? `（${sectionPath.join(' > ')}）` : ''
    }`,
  };
}

/**
 * 从回答中提取 [S1] 这类引用，按首次出现顺序去重并映射到完整来源。
 * 该函数只验证「编号是否存在」，不证明结论确实被资料支持；忠实度评估在 Day 5。
 */
export function resolveRagCitations(
  answer: string,
  availableCitations: RagCitation[],
): RagCitationResolution {
  const byId = new Map(availableCitations.map((citation) => [citation.id, citation]));
  const citations: RagCitation[] = [];
  const unknownSourceIds: string[] = [];
  const seen = new Set<string>();

  for (const match of answer.matchAll(/\[S(\d+)\]/g)) {
    const id = `S${Number(match[1])}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const citation = byId.get(id);
    if (citation) citations.push(citation);
    else unknownSourceIds.push(id);
  }

  return { citations, unknownSourceIds };
}

function formatLocation(
  source: RagPromptSource,
  page: number | null,
  pageEnd: number | null,
): string {
  if (page !== null) {
    return pageEnd !== null && pageEnd > page ? `第 ${page}-${pageEnd} 页` : `第 ${page} 页`;
  }
  if (Number.isInteger(source.chunkIndex)) {
    return `第 ${(source.chunkIndex ?? 0) + 1} 段`;
  }
  return '页码或段落未知';
}
