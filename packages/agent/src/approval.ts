/**
 * 文件作用：人工确认的类型契约（Week 8 Day 5）。
 *
 * 危险工具（permission: 'write'）在执行前必须经过审批：
 * - 审批函数由调用方注入，可以是终端确认、前端弹窗、企业 IM 卡片；
 * - 返回结构而不是布尔，便于把拒绝原因一起写进审计与模型上下文；
 * - 没有审批函数时默认拒绝（fail closed），而不是默认放行。
 */

import type { ToolPermission } from './types';

export interface ApprovalRequest {
  /** 发起操作的人；来自调用方身份，不能由模型决定 */
  actor: string;
  tool: string;
  description: string;
  permission: ToolPermission;
  /** 已完成 Schema 校验的参数，可直接展示给审批人 */
  input: unknown;
}

export interface ApprovalOutcome {
  approved: boolean;
  /** 拒绝原因，会写进审计并回填给模型 */
  reason?: string;
}

export type ApprovalHandler = (
  request: ApprovalRequest,
) => ApprovalOutcome | Promise<ApprovalOutcome>;
