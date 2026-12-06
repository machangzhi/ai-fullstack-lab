/**
 * 文件作用：知识库 CRUD、成员授权与文档管理（Week 7 Day 1，Day 4 加入 ACL）。
 *
 * 角色模型：
 *   OWNER  = knowledge_bases.ownerId，隐式表达，不落成员表；
 *   EDITOR = 成员，可上传/删除文档；
 *   VIEWER = 成员，只能查看与检索。
 *
 * 访问控制原则：
 * - 完全无权限（不是 owner 也不是成员）→ 404，不泄露资源是否存在；
 * - 有读权限但缺少写/管理权限 → 403，此时对方已经知道资源存在；
 * - 所有检索入口都必须先解析出可访问知识库 ID 列表，不能依赖调用方自觉传参。
 *
 * 删除行为：
 * - 删除知识库 → 外键级联删除文档、切片、任务与成员；
 * - 删除文档 → 级联删除切片与任务，并清理暂存文件。
 */

import { Injectable } from '@nestjs/common';
import { KnowledgeBaseRole, Prisma } from '@prisma/client';
import { AppError } from '../../common/errors/app-error';
import { PrismaService } from '../../prisma/prisma.service';
import { DocumentStorageService } from './document-storage.service';

export interface CreateKnowledgeBaseInput {
  name: string;
  description?: string;
}

export interface ListDocumentsQuery {
  page?: number;
  pageSize?: number;
  status?: 'PENDING' | 'READY' | 'FAILED';
  q?: string;
}

export interface AddMemberInput {
  email: string;
  role: 'VIEWER' | 'EDITOR';
}

export type AccessRole = 'OWNER' | 'VIEWER' | 'EDITOR';

export interface KnowledgeBaseSummary {
  id: string;
  name: string;
  description: string | null;
  documentCount: number;
  /** 当前用户在该知识库中的角色，前端据此隐藏不可用操作。 */
  role: AccessRole;
  createdAt: Date;
  updatedAt: Date;
}

export interface KnowledgeBaseMemberSummary {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: AccessRole;
  createdAt: Date;
}

export interface KnowledgeDocumentSummary {
  id: string;
  title: string;
  filename: string;
  format: string;
  status: 'PENDING' | 'READY' | 'FAILED';
  charCount: number;
  blockCount: number;
  chunkCount: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PaginatedDocuments {
  items: KnowledgeDocumentSummary[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

const ACCESS_INCLUDE = {
  _count: { select: { documents: true } },
  members: { select: { role: true } },
} satisfies Prisma.KnowledgeBaseInclude;

@Injectable()
export class KnowledgeBaseService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorageService,
  ) {}

  async create(
    ownerId: string,
    input: CreateKnowledgeBaseInput,
  ): Promise<KnowledgeBaseSummary> {
    const name = input.name?.trim();
    if (!name) {
      throw new AppError('知识库名称不能为空', 'KNOWLEDGE_BASE_INVALID_INPUT', 400);
    }
    if (name.length > 64) {
      throw new AppError('知识库名称不能超过 64 个字符', 'KNOWLEDGE_BASE_INVALID_INPUT', 400);
    }

    const description = input.description?.trim() || null;
    if (description && description.length > 500) {
      throw new AppError('知识库说明不能超过 500 个字符', 'KNOWLEDGE_BASE_INVALID_INPUT', 400);
    }

    try {
      const created = await this.prisma.knowledgeBase.create({
        data: { name, description, ownerId },
      });
      return toSummary(created, 0, 'OWNER');
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new AppError('同名知识库已存在', 'KNOWLEDGE_BASE_EXISTS', 409);
      }
      throw unavailable();
    }
  }

  /** 列表同时包含自有知识库与被授权的知识库，并标注当前角色。 */
  async list(userId: string): Promise<KnowledgeBaseSummary[]> {
    try {
      const rows = await this.prisma.knowledgeBase.findMany({
        where: {
          OR: [{ ownerId: userId }, { members: { some: { userId } } }],
        },
        orderBy: { updatedAt: 'desc' },
        include: {
          _count: { select: { documents: true } },
          members: { where: { userId }, select: { role: true } },
        },
      });
      return rows.map((row) =>
        toSummary(row, row._count.documents, roleOf(row, userId)),
      );
    } catch {
      throw unavailable();
    }
  }

  async get(userId: string, knowledgeBaseId: string): Promise<KnowledgeBaseSummary> {
    const { row, role } = await this.findAccessible(userId, knowledgeBaseId);
    return toSummary(row, row._count.documents, role);
  }

  async remove(userId: string, knowledgeBaseId: string): Promise<{ knowledgeBaseId: string }> {
    const { row } = await this.requireRole(userId, knowledgeBaseId, ['OWNER']);

    let storagePaths: string[];
    try {
      // 先收集待清理的原文件；数据库删除后这些路径就查不到了。
      const documents = await this.prisma.document.findMany({
        where: { knowledgeBaseId: row.id },
        select: { storagePath: true },
      });
      storagePaths = collectStoragePaths(documents);

      // 外键 onDelete: Cascade 会一并清理文档、切片、任务与成员。
      await this.prisma.knowledgeBase.delete({ where: { id: knowledgeBaseId } });
    } catch {
      throw unavailable();
    }

    await this.removeFiles(storagePaths);
    return { knowledgeBaseId };
  }

  /**
   * 检索入口使用：把所有「当前用户可读」的知识库 ID 交给向量查询。
   * 返回空数组表示无任何可访问知识库，调用方应直接返回空结果而不是全库检索。
   */
  async listAccessibleBaseIds(userId: string): Promise<string[]> {
    try {
      const rows = await this.prisma.knowledgeBase.findMany({
        where: {
          OR: [{ ownerId: userId }, { members: { some: { userId } } }],
        },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    } catch {
      throw unavailable();
    }
  }

  async assertCanRead(userId: string, knowledgeBaseId: string): Promise<AccessRole> {
    const { role } = await this.requireRole(userId, knowledgeBaseId, [
      'OWNER',
      'EDITOR',
      'VIEWER',
    ]);
    return role;
  }

  async assertCanEdit(userId: string, knowledgeBaseId: string): Promise<AccessRole> {
    const { role } = await this.requireRole(userId, knowledgeBaseId, ['OWNER', 'EDITOR']);
    return role;
  }

  async assertCanManage(userId: string, knowledgeBaseId: string): Promise<AccessRole> {
    const { role } = await this.requireRole(userId, knowledgeBaseId, ['OWNER']);
    return role;
  }

  async listDocuments(
    userId: string,
    knowledgeBaseId: string,
    query: ListDocumentsQuery = {},
  ): Promise<PaginatedDocuments> {
    await this.assertCanRead(userId, knowledgeBaseId);

    const page = Math.max(1, Math.trunc(query.page ?? 1));
    const pageSize = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, Math.trunc(query.pageSize ?? DEFAULT_PAGE_SIZE)),
    );
    const keyword = query.q?.trim();

    const where: Prisma.DocumentWhereInput = {
      knowledgeBaseId,
      ...(query.status ? { status: query.status } : {}),
      ...(keyword
        ? {
            OR: [
              { title: { contains: keyword, mode: 'insensitive' } },
              { filename: { contains: keyword, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    try {
      const [rows, total] = await this.prisma.$transaction([
        this.prisma.document.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
          include: { _count: { select: { chunks: true } } },
        }),
        this.prisma.document.count({ where }),
      ]);

      return {
        items: rows.map((row) => ({
          id: row.id,
          title: row.title,
          filename: row.filename,
          format: row.format,
          status: row.status,
          charCount: row.charCount,
          blockCount: row.blockCount,
          chunkCount: row._count.chunks,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        })),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      };
    } catch {
      throw unavailable();
    }
  }

  async removeDocument(
    userId: string,
    knowledgeBaseId: string,
    documentId: string,
  ): Promise<{ documentId: string; knowledgeBaseId: string }> {
    await this.assertCanEdit(userId, knowledgeBaseId);

    let storagePath: string | null;
    try {
      const existing = await this.prisma.document.findFirst({
        where: { id: documentId, knowledgeBaseId },
        select: { storagePath: true },
      });
      storagePath = existing?.storagePath ?? null;

      // 用 deleteMany 同时带 knowledgeBaseId，避免删到别的知识库里的同名 ID。
      const result = await this.prisma.document.deleteMany({
        where: { id: documentId, knowledgeBaseId },
      });
      if (result.count === 0) {
        throw new AppError('文档不存在', 'KNOWLEDGE_DOCUMENT_NOT_FOUND', 404);
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }

    if (storagePath) await this.removeFiles([storagePath]);
    return { documentId, knowledgeBaseId };
  }

  /* ------------------------------- 成员管理 ------------------------------- */

  async listMembers(
    userId: string,
    knowledgeBaseId: string,
  ): Promise<KnowledgeBaseMemberSummary[]> {
    const { row } = await this.requireRole(userId, knowledgeBaseId, [
      'OWNER',
      'EDITOR',
      'VIEWER',
    ]);

    try {
      const [owner, members] = await Promise.all([
        this.prisma.user.findUnique({
          where: { id: row.ownerId },
          select: { id: true, email: true, name: true },
        }),
        this.prisma.knowledgeBaseMember.findMany({
          where: { knowledgeBaseId },
          orderBy: { createdAt: 'asc' },
          include: { user: { select: { id: true, email: true, name: true } } },
        }),
      ]);

      const result: KnowledgeBaseMemberSummary[] = members.map((member) => ({
        id: member.id,
        userId: member.userId,
        email: member.user.email,
        name: member.user.name,
        role: member.role,
        createdAt: member.createdAt,
      }));

      if (owner) {
        result.unshift({
          id: `owner-${owner.id}`,
          userId: owner.id,
          email: owner.email,
          name: owner.name,
          role: 'OWNER',
          createdAt: row.createdAt,
        });
      }

      return result;
    } catch {
      throw unavailable();
    }
  }

  async addMember(
    userId: string,
    knowledgeBaseId: string,
    input: AddMemberInput,
  ): Promise<KnowledgeBaseMemberSummary> {
    const { row } = await this.requireRole(userId, knowledgeBaseId, ['OWNER']);

    const email = input.email?.trim().toLowerCase();
    if (!email) {
      throw new AppError('成员邮箱不能为空', 'KNOWLEDGE_MEMBER_INVALID', 400);
    }
    if (!['VIEWER', 'EDITOR'].includes(input.role)) {
      throw new AppError('角色只支持 VIEWER / EDITOR', 'KNOWLEDGE_MEMBER_INVALID', 400);
    }

    try {
      const target = await this.prisma.user.findUnique({
        where: { email },
        select: { id: true, email: true, name: true },
      });
      if (!target) {
        throw new AppError('用户不存在', 'KNOWLEDGE_MEMBER_USER_NOT_FOUND', 404);
      }
      if (target.id === row.ownerId) {
        throw new AppError(
          '所有者无需添加为成员',
          'KNOWLEDGE_MEMBER_INVALID',
          400,
        );
      }

      const member = await this.prisma.knowledgeBaseMember.create({
        data: {
          knowledgeBaseId,
          userId: target.id,
          role: input.role as KnowledgeBaseRole,
        },
      });

      return {
        id: member.id,
        userId: target.id,
        email: target.email,
        name: target.name,
        role: member.role,
        createdAt: member.createdAt,
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isUniqueViolation(error)) {
        throw new AppError('该用户已是知识库成员', 'KNOWLEDGE_MEMBER_EXISTS', 409);
      }
      throw unavailable();
    }
  }

  async removeMember(
    userId: string,
    knowledgeBaseId: string,
    memberUserId: string,
  ): Promise<{ memberUserId: string }> {
    await this.requireRole(userId, knowledgeBaseId, ['OWNER']);

    try {
      const result = await this.prisma.knowledgeBaseMember.deleteMany({
        where: { knowledgeBaseId, userId: memberUserId },
      });
      if (result.count === 0) {
        throw new AppError('成员不存在', 'KNOWLEDGE_MEMBER_NOT_FOUND', 404);
      }
      return { memberUserId };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
  }

  /* -------------------------------- 内部 -------------------------------- */

  private async requireRole(
    userId: string,
    knowledgeBaseId: string,
    allowed: AccessRole[],
  ): Promise<{ row: AccessibleRow; role: AccessRole }> {
    const accessible = await this.findAccessible(userId, knowledgeBaseId);
    if (!allowed.includes(accessible.role)) {
      throw new AppError('没有该知识库的操作权限', 'KNOWLEDGE_ACCESS_DENIED', 403);
    }
    return accessible;
  }

  private async findAccessible(
    userId: string,
    knowledgeBaseId: string,
  ): Promise<{ row: AccessibleRow; role: AccessRole }> {
    if (typeof knowledgeBaseId !== 'string' || !knowledgeBaseId.trim()) {
      throw new AppError('knowledgeBaseId 不能为空', 'KNOWLEDGE_BASE_INVALID_INPUT', 400);
    }

    try {
      const row = await this.prisma.knowledgeBase.findFirst({
        where: {
          id: knowledgeBaseId,
          OR: [{ ownerId: userId }, { members: { some: { userId } } }],
        },
        include: ACCESS_INCLUDE,
      });
      if (!row) {
        throw new AppError('知识库不存在', 'KNOWLEDGE_BASE_NOT_FOUND', 404);
      }
      return { row, role: roleOf(row, userId) };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
  }

  private async removeFiles(paths: string[]): Promise<void> {
    for (const storagePath of paths) {
      await this.storage.remove(storagePath);
    }
  }
}

interface AccessibleRow {
  id: string;
  ownerId: string;
  name: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { documents: number };
  members: { role: KnowledgeBaseRole }[];
}

function roleOf(row: { ownerId: string; members: { role: KnowledgeBaseRole }[] }, userId: string): AccessRole {
  if (row.ownerId === userId) return 'OWNER';
  return row.members[0]?.role ?? 'VIEWER';
}

function collectStoragePaths(rows: { storagePath: string | null }[]): string[] {
  return rows
    .map((row) => row.storagePath)
    .filter((value): value is string => Boolean(value));
}

function toSummary(
  row: {
    id: string;
    name: string;
    description: string | null;
    createdAt: Date;
    updatedAt: Date;
  },
  documentCount: number,
  role: AccessRole,
): KnowledgeBaseSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    documentCount,
    role,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Prisma 唯一索引冲突：P2002。 */
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

/** 数据库异常统一映射为 503，不把连接串或 SQL 细节抛给前端。 */
function unavailable(): AppError {
  return new AppError('知识库服务暂时不可用', 'KNOWLEDGE_BASE_UNAVAILABLE', 503);
}
