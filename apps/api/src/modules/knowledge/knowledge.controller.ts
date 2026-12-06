/**
 * 文件作用：知识库管理、文档上传与检索接口（Week 5 起，Week 7 Day 1 加入知识库维度）。
 *
 * 接口分组：
 * - /knowledge/bases                 知识库：创建、列表、详情、删除
 * - /knowledge/bases/:id/documents   文档：分页列表、删除
 * - /knowledge/documents             上传：multipart，必须带 knowledgeBaseId
 * - /knowledge/search、/knowledge/ask 检索与问答：可限定 knowledgeBaseId
 *
 * 所有入口都要求登录；涉及具体知识库时先校验归属，再进入业务逻辑，
 * 避免把「不属于当前用户」的资源暴露给后续服务。
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { extname } from 'node:path';
import { AppError } from '../../common/errors/app-error';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { JwtPayload } from '../auth/types/jwt-payload';
import { AskKnowledgeDto } from './dto/ask-knowledge.dto';
import { AddMemberDto } from './dto/add-member.dto';
import { CreateKnowledgeBaseDto } from './dto/create-knowledge-base.dto';
import { IngestDocumentDto } from './dto/ingest-document.dto';
import { ListDocumentsDto } from './dto/list-documents.dto';
import { SearchKnowledgeDto } from './dto/search-knowledge.dto';
import { KnowledgeAskService } from './knowledge-ask.service';
import { KnowledgeBaseService } from './knowledge-base.service';
import { KnowledgeMetricsService } from './knowledge-metrics.service';
import { KnowledgeService } from './knowledge.service';
import { IngestionQueueService } from './ingestion-queue.service';

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.docx', '.txt', '.md', '.markdown']);

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/x-markdown',
]);

@ApiTags('knowledge')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('knowledge')
export class KnowledgeController {
  constructor(
    private readonly service: KnowledgeService,
    private readonly askService: KnowledgeAskService,
    private readonly bases: KnowledgeBaseService,
    private readonly queue: IngestionQueueService,
    private readonly metrics: KnowledgeMetricsService,
  ) {}

  /* ------------------------------- 知识库 ------------------------------- */

  @Post('bases')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '创建知识库' })
  async createBase(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateKnowledgeBaseDto,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['create']>>> {
    return this.bases.create(user.sub, dto);
  }

  @Get('bases')
  @ApiOperation({ summary: '列出当前用户的知识库' })
  async listBases(
    @CurrentUser() user: JwtPayload,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['list']>>> {
    return this.bases.list(user.sub);
  }

  @Get('bases/:knowledgeBaseId')
  @ApiOperation({ summary: '查看知识库详情' })
  async getBase(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['get']>>> {
    return this.bases.get(user.sub, knowledgeBaseId);
  }

  @Delete('bases/:knowledgeBaseId')
  @ApiOperation({ summary: '删除知识库及其全部文档与切片（仅所有者）' })
  async removeBase(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['remove']>>> {
    return this.bases.remove(user.sub, knowledgeBaseId);
  }

  /* ------------------------------- 成员权限 ------------------------------- */

  @Get('bases/:knowledgeBaseId/members')
  @ApiOperation({ summary: '查看知识库成员与角色' })
  async listMembers(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['listMembers']>>> {
    return this.bases.listMembers(user.sub, knowledgeBaseId);
  }

  @Post('bases/:knowledgeBaseId/members')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: '添加成员并授予 VIEWER / EDITOR（仅所有者）' })
  async addMember(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
    @Body() dto: AddMemberDto,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['addMember']>>> {
    return this.bases.addMember(user.sub, knowledgeBaseId, dto);
  }

  @Delete('bases/:knowledgeBaseId/members/:memberUserId')
  @ApiOperation({ summary: '移除知识库成员（仅所有者）' })
  async removeMember(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
    @Param('memberUserId') memberUserId: string,
  ): Promise<{ memberUserId: string }> {
    return this.bases.removeMember(user.sub, knowledgeBaseId, memberUserId);
  }

  /* -------------------------------- 文档 -------------------------------- */

  @Get('bases/:knowledgeBaseId/documents')
  @ApiOperation({ summary: '分页列出知识库文档，支持状态与关键词过滤' })
  async listDocuments(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
    @Query() query: ListDocumentsDto,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['listDocuments']>>> {
    return this.bases.listDocuments(user.sub, knowledgeBaseId, query);
  }

  @Delete('bases/:knowledgeBaseId/documents/:documentId')
  @ApiOperation({ summary: '删除文档及其全部切片与任务' })
  async removeDocument(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
    @Param('documentId') documentId: string,
  ): Promise<Awaited<ReturnType<KnowledgeBaseService['removeDocument']>>> {
    return this.bases.removeDocument(user.sub, knowledgeBaseId, documentId);
  }

  /* -------------------------------- 上传 -------------------------------- */

  @Post('documents')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: '上传文档到指定知识库，立即返回任务，由后台完成解析与向量化' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'knowledgeBaseId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        knowledgeBaseId: { type: 'string', example: 'cm8kb123' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_FILE_SIZE, files: 1 },
      fileFilter: (_request, file, callback) => {
        const extension = extname(file.originalname).toLowerCase();
        if (
          !ALLOWED_EXTENSIONS.has(extension) ||
          !ALLOWED_MIME_TYPES.has(file.mimetype)
        ) {
          callback(
            new AppError(
              `不支持的文件类型：${extension || file.mimetype}`,
              'KNOWLEDGE_UNSUPPORTED_FORMAT',
              400,
            ),
            false,
          );
          return;
        }
        callback(null, true);
      },
    }),
  )
  async ingest(
    @CurrentUser() user: JwtPayload,
    @Body() body: IngestDocumentDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<{
    documentId: string;
    title: string;
    filename: string;
    status: 'PENDING';
    taskId: string;
    taskStatus: 'QUEUED';
  }> {
    if (!file) {
      throw new AppError('缺少文件字段 file', 'KNOWLEDGE_EMPTY_FILE', 400);
    }

    // 先校验写权限再落盘：避免为只读成员或他人知识库占用存储与解析资源。
    await this.bases.assertCanEdit(user.sub, body.knowledgeBaseId);

    const accepted = await this.service.createUpload({
      knowledgeBaseId: body.knowledgeBaseId,
      originalname: file.originalname,
      mimetype: file.mimetype,
      buffer: file.buffer,
      size: file.size,
    });
    const task = await this.queue.enqueue(accepted.documentId);

    return {
      ...accepted,
      taskId: task.taskId,
      taskStatus: 'QUEUED',
    };
  }

  @Get('bases/:knowledgeBaseId/documents/:documentId/status')
  @ApiOperation({ summary: '查询文档入库任务状态，供前端轮询' })
  async documentStatus(
    @CurrentUser() user: JwtPayload,
    @Param('knowledgeBaseId') knowledgeBaseId: string,
    @Param('documentId') documentId: string,
  ): Promise<Awaited<ReturnType<IngestionQueueService['getStatus']>>> {
    await this.bases.assertCanRead(user.sub, knowledgeBaseId);
    return this.queue.getStatus(documentId);
  }

  /* ------------------------------ 检索与问答 ------------------------------ */

  @Post('search')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '按问题检索知识库，返回 Top-K 片段与来源' })
  async search(
    @CurrentUser() user: JwtPayload,
    @Body() dto: SearchKnowledgeDto,
  ): Promise<Awaited<ReturnType<KnowledgeService['search']>>> {
    const knowledgeBaseIds = await this.resolveScope(user, dto.knowledgeBaseId);
    const startedAt = Date.now();

    try {
      const result = await this.service.search({ ...dto, knowledgeBaseIds });

      // 指标写入不阻塞响应：记录失败只影响观测，不应让检索失败。
      void this.metrics.record({
        userId: user.sub,
        knowledgeBaseId: dto.knowledgeBaseId ?? null,
        mode: 'SEARCH',
        retrievalQuery: result.query,
        hitCount: result.hits.length,
        topSimilarity: result.hits[0]?.similarity ?? null,
        embeddingMs: result.meta.embeddingMs,
        searchMs: result.meta.searchMs,
        totalMs: result.meta.totalMs,
        promptTokens: result.meta.usage.promptTokens,
        completionTokens: 0,
        totalTokens: result.meta.usage.totalTokens,
      });

      return result;
    } catch (error) {
      void this.metrics.record({
        userId: user.sub,
        knowledgeBaseId: dto.knowledgeBaseId ?? null,
        mode: 'SEARCH',
        retrievalQuery: dto.query,
        hitCount: 0,
        embeddingMs: 0,
        searchMs: 0,
        totalMs: Date.now() - startedAt,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        errorCode: error instanceof AppError ? error.code : 'KNOWLEDGE_SEARCH_FAILED',
      });
      throw error;
    }
  }

  @Post('ask')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '检索知识库并生成带来源引用的回答' })
  async ask(
    @CurrentUser() user: JwtPayload,
    @Body() dto: AskKnowledgeDto,
  ): Promise<Awaited<ReturnType<KnowledgeAskService['ask']>>> {
    const knowledgeBaseIds = await this.resolveScope(user, dto.knowledgeBaseId);
    const startedAt = Date.now();

    try {
      const result = await this.askService.ask({ ...dto, knowledgeBaseIds });

      const { usage, timing } = result.meta;
      void this.metrics.record({
        userId: user.sub,
        knowledgeBaseId: dto.knowledgeBaseId ?? null,
        mode: 'ASK',
        retrievalQuery: result.retrievalQuery,
        rewriteApplied: result.rewrite.applied,
        hitCount: result.debug.hitCount,
        topSimilarity: null,
        embeddingMs: timing.embeddingMs,
        searchMs: timing.searchMs,
        generationMs: timing.generationMs,
        totalMs: timing.totalMs,
        promptTokens:
          (usage.rewrite?.promptTokens ?? 0) +
          usage.embedding.promptTokens +
          (usage.generation?.promptTokens ?? 0),
        completionTokens: usage.generation?.completionTokens ?? 0,
        totalTokens:
          (usage.rewrite?.totalTokens ?? 0) +
          usage.embedding.totalTokens +
          (usage.generation?.totalTokens ?? 0),
        refused: result.refused,
      });

      return result;
    } catch (error) {
      void this.metrics.record({
        userId: user.sub,
        knowledgeBaseId: dto.knowledgeBaseId ?? null,
        mode: 'ASK',
        retrievalQuery: dto.query,
        hitCount: 0,
        embeddingMs: 0,
        searchMs: 0,
        generationMs: 0,
        totalMs: Date.now() - startedAt,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        errorCode: error instanceof AppError ? error.code : 'KNOWLEDGE_ASK_FAILED',
      });
      throw error;
    }
  }

  @Get('metrics')
  @ApiOperation({ summary: '查询当前用户的检索与问答指标（默认近 7 天）' })
  async metricsSummary(
    @CurrentUser() user: JwtPayload,
    @Query('days') days?: string,
  ): Promise<Awaited<ReturnType<KnowledgeMetricsService['summary']>>> {
    const parsed = days === undefined ? undefined : Number(days);
    return this.metrics.summary(user.sub, Number.isFinite(parsed) ? parsed : undefined);
  }

  /**
   * 检索范围始终由服务端计算：
   * - 指定知识库时先校验读权限；
   * - 未指定时取当前用户全部可访问知识库；
   * - 结果为空数组表示无权限，检索层会直接返回空结果，不回退到全库。
   */
  private async resolveScope(
    user: JwtPayload,
    knowledgeBaseId?: string,
  ): Promise<string[]> {
    if (knowledgeBaseId) {
      await this.bases.assertCanRead(user.sub, knowledgeBaseId);
      return [knowledgeBaseId];
    }
    return this.bases.listAccessibleBaseIds(user.sub);
  }
}
