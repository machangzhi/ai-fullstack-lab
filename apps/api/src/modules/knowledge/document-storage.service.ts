/**
 * 文件作用：上传文件的本地暂存（Week 7 Day 2）。
 *
 * 异步处理需要在上传请求结束后仍能读到文件，因此先把文件写到 UPLOAD_DIR，
 * 处理成功或彻底失败后删除。数据库只保存相对路径：
 * 开发机与服务器的绝对目录不同，相对路径才能随部署迁移。
 *
 * 安全约束：所有读取都解析到根目录内再校验前缀，防止路径穿越读到系统文件。
 */

import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, join, resolve, sep } from 'node:path';

const DEFAULT_UPLOAD_DIR = join(process.cwd(), 'uploads');

@Injectable()
export class DocumentStorageService {
  private readonly logger = new Logger(DocumentStorageService.name);
  private readonly root = resolve(process.env.UPLOAD_DIR || DEFAULT_UPLOAD_DIR);
  private ready: Promise<void> | null = null;

  /** 写入文件并返回相对路径。文件名完全由服务端生成，不使用用户输入。 */
  async save(buffer: Buffer, originalname: string): Promise<string> {
    await this.ensureRoot();

    const extension = extname(originalname).toLowerCase().slice(0, 10);
    const relativePath = `${randomUUID()}${extension}`;
    await writeFile(join(this.root, relativePath), buffer);
    return relativePath;
  }

  async read(relativePath: string): Promise<Buffer> {
    return readFile(this.resolveInsideRoot(relativePath));
  }

  /** 删除失败不抛错：文件清理是尽力而为，不能因此回滚已完成的任务。 */
  async remove(relativePath: string): Promise<void> {
    try {
      await rm(this.resolveInsideRoot(relativePath), { force: true });
    } catch (error) {
      this.logger.warn(`删除上传文件失败：${relativePath}`);
      void error;
    }
  }

  private async ensureRoot(): Promise<void> {
    this.ready ??= mkdir(this.root, { recursive: true }).then(() => undefined);
    await this.ready;
  }

  private resolveInsideRoot(relativePath: string): string {
    if (!relativePath || isAbsolute(relativePath)) {
      throw new Error('非法的存储路径');
    }

    const resolved = resolve(this.root, relativePath);
    if (resolved !== this.root && !resolved.startsWith(this.root + sep)) {
      throw new Error('非法的存储路径');
    }
    return resolved;
  }
}
