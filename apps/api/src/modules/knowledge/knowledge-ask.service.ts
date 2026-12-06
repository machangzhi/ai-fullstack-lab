/**
 * 文件作用：RAG 问答链路（Week 6 Day 3，Day 4 增加可开关查询改写）。
 *
 * LangChain.js 在这里负责 Runnable 组合，不替换项目已有组件：
 *   可选 Query Rewrite
 *   → Retriever(KnowledgeService.search)
 *   → Prompt(buildRagPrompt)
 *   → LLM(AiService.completeMessages)
 *   → 引用解析与响应组装。
 *
 * 改写查询只用于 Embedding 与检索；Prompt 始终保留用户原问题，避免回答偏题。
 */

import { RunnableLambda, type Runnable } from '@langchain/core/runnables';
import {
  buildRagPrompt,
  resolveRagCitations,
  type RagCitation,
  type RagPromptResult,
} from '@ai-lab/rag';
import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error';
import { AiService } from '../ai/ai.service';
import type {
  ChatTokenUsage,
  ChatTransportResult,
} from '../ai/openai-chat.transport';
// 注意：KnowledgeService 必须是值导入。写成 import type 会被编译器擦除，
// 导致装饰器元数据里只剩 Function，Nest 无法解析构造参数。
import { KnowledgeService } from './knowledge.service';
import type {
  SearchKnowledgeInput,
  SearchKnowledgeResult,
} from './knowledge.service';
import {
  QueryRewriteService,
  type QueryRewriteResult,
  type QueryRewriteStatus,
} from './query-rewrite.service';

export interface KnowledgeAskInput extends SearchKnowledgeInput {
  /** 公开模型档案 ID；不传使用默认模型。 */
  profileId?: string;
  /** 是否先调用模型改写检索查询，默认 false。 */
  rewriteQuery?: boolean;
}

export interface KnowledgeAskResult {
  /** 用户原问题。 */
  query: string;
  /** 实际用于 Embedding 与检索的查询，可能经过改写。 */
  retrievalQuery: string;
  answer: string;
  refused: boolean;
  rewrite: {
    enabled: boolean;
    applied: boolean;
    status: 'disabled' | QueryRewriteStatus;
  };
  citations: RagCitation[];
  /** 模型输出了本次上下文里不存在的来源编号。 */
  unknownSourceIds: string[];
  debug: {
    hitCount: number;
    includedChunkIds: string[];
    omittedChunkIds: string[];
    estimatedContextTokens: number;
  };
  meta: {
    embeddingModel: string;
    model: string | null;
    profileId: string | null;
    usage: {
      rewrite: ChatTokenUsage | null;
      embedding: SearchKnowledgeResult['meta']['usage'];
      generation: ChatTokenUsage | null;
    };
    timing: {
      rewriteMs: number;
      embeddingMs: number;
      searchMs: number;
      generationMs: number;
      totalMs: number;
    };
  };
}

interface PreparationState {
  input: KnowledgeAskInput;
  originalQuery: string;
  retrievalQuery: string;
  rewrite: QueryRewriteResult | null;
  startedAt: number;
}

interface RetrievalState extends PreparationState {
  search: SearchKnowledgeResult;
}

interface PromptState extends RetrievalState {
  prompt: RagPromptResult;
}

interface GenerationState extends PromptState {
  generation: ChatTransportResult | null;
  generationMs: number;
}

@Injectable()
export class KnowledgeAskService {
  private readonly chain: Runnable<KnowledgeAskInput, KnowledgeAskResult>;

  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly ai: AiService,
    private readonly queryRewrite: QueryRewriteService,
  ) {
    const prepare = RunnableLambda.from(async (input: KnowledgeAskInput) => this.prepare(input));
    const retrieve = RunnableLambda.from(async (state: PreparationState) => this.retrieve(state));
    const prompt = RunnableLambda.from(async (state: RetrievalState) => this.toPrompt(state));
    const generate = RunnableLambda.from(async (state: PromptState) => this.generate(state));
    const respond = RunnableLambda.from(async (state: GenerationState) => this.toResult(state));
    this.chain = prepare.pipe(retrieve).pipe(prompt).pipe(generate).pipe(respond);
  }

  async ask(input: KnowledgeAskInput): Promise<KnowledgeAskResult> {
    return this.chain.invoke(input);
  }

  private async prepare(input: KnowledgeAskInput): Promise<PreparationState> {
    const startedAt = Date.now();
    const originalQuery = input.query?.trim();
    if (!originalQuery) {
      throw new AppError('query 不能为空', 'KNOWLEDGE_INVALID_INPUT', 400);
    }
    if (originalQuery.length > 500) {
      throw new AppError('query 不能超过 500 个字符', 'KNOWLEDGE_INVALID_INPUT', 400);
    }

    const normalized = { ...input, query: originalQuery };
    if (!input.rewriteQuery) {
      return {
        input: normalized,
        originalQuery,
        retrievalQuery: originalQuery,
        rewrite: null,
        startedAt,
      };
    }

    const rewrite = await this.queryRewrite.rewrite(originalQuery, input.profileId);
    return {
      input: normalized,
      originalQuery,
      retrievalQuery: rewrite.query,
      rewrite,
      startedAt,
    };
  }

  private async retrieve(state: PreparationState): Promise<RetrievalState> {
    const search = await this.knowledge.search({
      ...state.input,
      query: state.retrievalQuery,
    });
    return { ...state, search };
  }

  private async toPrompt(state: RetrievalState): Promise<PromptState> {
    const prompt = buildRagPrompt(state.originalQuery, state.search.hits, {
      // topK 同时限制召回数和进入 Prompt 的最大来源数，避免两个参数语义分叉。
      maxSources: state.input.topK ?? 5,
    });
    return { ...state, prompt };
  }

  private async generate(state: PromptState): Promise<GenerationState> {
    if (!state.prompt.hasContext) {
      return { ...state, generation: null, generationMs: 0 };
    }

    const startedAt = Date.now();
    const generation = await this.ai.completeMessages(
      state.prompt.messages,
      state.input.profileId,
    );
    return { ...state, generation, generationMs: Date.now() - startedAt };
  }

  private async toResult(state: GenerationState): Promise<KnowledgeAskResult> {
    const answer = state.generation?.content ?? state.prompt.refusalAnswer;
    const resolved = resolveRagCitations(answer, state.prompt.citations);

    return {
      query: state.originalQuery,
      retrievalQuery: state.retrievalQuery,
      answer,
      refused: answer === state.prompt.refusalAnswer,
      rewrite: {
        enabled: state.input.rewriteQuery ?? false,
        applied: state.rewrite?.applied ?? false,
        status: state.rewrite?.status ?? 'disabled',
      },
      citations: resolved.citations,
      unknownSourceIds: resolved.unknownSourceIds,
      debug: {
        hitCount: state.search.hits.length,
        includedChunkIds: state.prompt.includedChunkIds,
        omittedChunkIds: state.prompt.omittedChunkIds,
        estimatedContextTokens: state.prompt.estimatedContextTokens,
      },
      meta: {
        embeddingModel: state.search.meta.embeddingModel,
        model: state.generation?.model ?? null,
        profileId: state.generation?.profileId ?? null,
        usage: {
          rewrite: state.rewrite?.usage ?? null,
          embedding: state.search.meta.usage,
          generation: state.generation?.usage ?? null,
        },
        timing: {
          rewriteMs: state.rewrite?.latencyMs ?? 0,
          embeddingMs: state.search.meta.embeddingMs,
          searchMs: state.search.meta.searchMs,
          generationMs: state.generationMs,
          totalMs: Date.now() - state.startedAt,
        },
      },
    };
  }
}
