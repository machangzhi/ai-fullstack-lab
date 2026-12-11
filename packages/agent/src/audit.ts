/**
 * 文件作用：工具执行审计日志（Week 8 Day 5）。
 *
 * 每次工具调用都留一条记录：谁（actor）、调了什么（tool）、传了什么（input）、
 * 是否经过审批、最终执行结果。只记录参数与结果，不记录密钥、堆栈等内部信息。
 */

import type { ToolPermission } from './types';

/** 审批结果：not_required 表示只读工具，无需确认 */
export type AuditApproval = 'approved' | 'rejected' | 'not_required' | 'missing' | 'error';

export type AuditStatus = 'executed' | 'rejected' | 'blocked' | 'failed';

export interface AuditEntry {
  id: number;
  timestamp: string;
  actor: string;
  tool: string;
  permission: ToolPermission;
  input: unknown;
  approval: AuditApproval;
  status: AuditStatus;
  error?: string;
  durationMs: number;
}

export class AuditLog {
  private readonly entries: AuditEntry[] = [];
  private nextId = 1;

  record(entry: Omit<AuditEntry, 'id' | 'timestamp'>): AuditEntry {
    const record: AuditEntry = {
      id: this.nextId,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.nextId += 1;
    this.entries.push(record);
    return record;
  }

  /** 返回副本，避免调用方改动审计记录。 */
  list(): readonly AuditEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries.length = 0;
  }
}
