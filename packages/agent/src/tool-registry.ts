/**
 * 文件作用：ToolRegistry —— 工具的注册、校验与执行（Week 8 Day 3 / Day 5）。
 *
 * 工具是模型唯一能触碰业务的通道，注册表负责把这几个问题一次性收口：
 * - 注册：名字合法、不重名、Schema 必须存在；
 * - 校验：用 Zod 解析入参，校验失败绝不进入业务逻辑；
 * - 超时：单次调用限时，超时主动 abort，避免一个慢工具挂住整轮；
 * - 调用上限：同一工具有最大执行次数，防止反复试错烧成本；
 * - 审批：write 工具执行前必须人工确认，没有审批函数时默认拒绝；
 * - 审计：谁、在什么时候、用什么参数、是否获批、结果如何，全部留痕；
 * - 错误隔离：任何失败都转成结构化结果返回，不把异常抛给上层循环。
 */

import { z } from 'zod';
import type { ZodType } from 'zod';
import type { ApprovalHandler, ApprovalOutcome } from './approval';
import type { AuditApproval } from './audit';
import { AuditLog } from './audit';
import { AgentError, ToolError } from './errors';
import { formatIssues } from './tools/input';
import type { AgentTool, AgentToolDescriptor, ToolPermission } from './types';

export type ToolExecutionErrorCode =
  | 'TOOL_INVALID_INPUT'
  | 'TOOL_NOT_FOUND'
  | 'TOOL_NOT_REGISTERED'
  | 'TOOL_TIMEOUT'
  | 'TOOL_CALL_LIMIT'
  | 'TOOL_APPROVAL_REQUIRED'
  | 'TOOL_NOT_APPROVED'
  | 'TOOL_APPROVAL_ERROR'
  | 'TOOL_EXECUTION_ERROR';

/** 执行期错误：与工具内部抛的 ToolError 区分，多出注册表自己产生的错误码。 */
export class ToolExecutionError extends Error {
  readonly code: ToolExecutionErrorCode;
  /** Zod 校验失败时的明细，逐条对应「哪个字段、什么问题」 */
  readonly issues?: readonly string[];

  constructor(code: ToolExecutionErrorCode, message: string, issues?: readonly string[]) {
    super(message);
    this.name = 'ToolExecutionError';
    this.code = code;
    this.issues = issues;
  }
}

export interface ToolExecutionContext {
  tool: string;
  /** 超时后会被 abort，慢工具应监听它以尽早释放资源 */
  signal: AbortSignal;
  /** 本次是该工具的第几次真实执行，从 1 开始 */
  callCount: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** 缺省按 read 处理；write 工具在 Day 5 会被审批流拦截 */
  permission?: ToolPermission;
  inputSchema: ZodType;
  /** 单次执行超时，毫秒；缺省用注册表默认值 */
  timeoutMs?: number;
  /** 同一工具最大执行次数；缺省用注册表默认值 */
  maxCalls?: number;
  run: (input: unknown, context: ToolExecutionContext) => unknown | Promise<unknown>;
}

export interface ToolExecutionResult {
  tool: string;
  ok: boolean;
  output?: unknown;
  error?: ToolExecutionError;
  durationMs: number;
  /** 截至目前该工具真实执行过的次数；参数校验失败或超限时不会递增 */
  callCount: number;
}

export interface ToolExecutionOptions {
  /** 操作者身份，写入审计；缺省使用注册表的 defaultActor */
  actor?: string;
  /** 覆盖注册表默认审批函数，便于按请求注入不同的确认渠道 */
  approvalHandler?: ApprovalHandler;
}

export interface ToolRegistryOptions {
  /** 默认 3000ms */
  defaultTimeoutMs?: number;
  /** 默认 5 次 */
  defaultMaxCalls?: number;
  /** 写工具的默认审批函数；缺省时写操作一律拒绝（fail closed） */
  approvalHandler?: ApprovalHandler;
  /** 共享审计日志；不传则内部新建，通过 registry.audit 读取 */
  auditLog?: AuditLog;
  /** 执行者身份，缺省 'system' */
  defaultActor?: string;
}

const DEFAULT_TIMEOUT_MS = 3000;
const DEFAULT_MAX_CALLS = 5;
/** 模型侧函数名：字母开头，只含字母数字下划线，最长 64 */
const TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;

/** 内部信号：用于区分「工具超时」与「工具自己抛错」 */
class TimeoutSignal extends Error {}

/** 把 Zod Schema 转成 JSON Schema，供 Day 4 的模型原生 Tool Calling 使用。 */
function toJsonSchema(schema: ZodType): Record<string, unknown> | undefined {
  try {
    return z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  } catch {
    // 某些自定义 Schema 无法表达成 JSON Schema；描述仍可用，不阻断注册
    return undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();
  private readonly callCounts = new Map<string, number>();
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxCalls: number;
  private readonly approvalHandler?: ApprovalHandler;
  private readonly defaultActor: string;
  /** 执行审计：每次工具调用留一条记录 */
  readonly audit: AuditLog;

  constructor(options: ToolRegistryOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultMaxCalls = options.defaultMaxCalls ?? DEFAULT_MAX_CALLS;
    this.approvalHandler = options.approvalHandler;
    this.defaultActor = options.defaultActor ?? 'system';
    this.audit = options.auditLog ?? new AuditLog();

    if (!Number.isInteger(this.defaultTimeoutMs) || this.defaultTimeoutMs < 1) {
      throw new AgentError('defaultTimeoutMs 必须是不小于 1 的整数', 'AGENT_INVALID_OPTIONS');
    }
    if (!Number.isInteger(this.defaultMaxCalls) || this.defaultMaxCalls < 1) {
      throw new AgentError('defaultMaxCalls 必须是不小于 1 的整数', 'AGENT_INVALID_OPTIONS');
    }
  }

  register(definition: ToolDefinition): this {
    if (!definition || typeof definition !== 'object') {
      throw new AgentError('工具定义必须是对象', 'AGENT_INVALID_TOOL');
    }
    if (typeof definition.name !== 'string' || !TOOL_NAME_PATTERN.test(definition.name)) {
      throw new AgentError(
        `工具名不合法：${String(definition.name)}，需以字母开头且只含字母、数字、下划线`,
        'AGENT_INVALID_TOOL',
      );
    }
    if (typeof definition.description !== 'string' || definition.description.trim() === '') {
      throw new AgentError(`工具 ${definition.name} 缺少描述`, 'AGENT_INVALID_TOOL');
    }
    if (typeof definition.run !== 'function') {
      throw new AgentError(`工具 ${definition.name} 缺少 run 函数`, 'AGENT_INVALID_TOOL');
    }
    if (!definition.inputSchema || typeof definition.inputSchema.safeParse !== 'function') {
      throw new AgentError(`工具 ${definition.name} 缺少 Zod inputSchema`, 'AGENT_INVALID_TOOL');
    }
    if (this.tools.has(definition.name)) {
      throw new AgentError(`工具名重复：${definition.name}`, 'AGENT_DUPLICATE_TOOL');
    }

    this.tools.set(definition.name, definition);
    return this;
  }

  registerAll(definitions: readonly ToolDefinition[]): this {
    for (const definition of definitions) {
      this.register(definition);
    }
    return this;
  }

  /** 清空调用计数：一次新任务开始前调用，便于注册表跨任务复用。 */
  resetCallCounts(): void {
    this.callCounts.clear();
  }

  /** 发给模型的工具描述：含权限与由 Schema 推导的 JSON Schema。 */
  descriptors(): AgentToolDescriptor[] {
    return [...this.tools.values()].map((definition) => ({
      name: definition.name,
      description: definition.description,
      permission: definition.permission ?? 'read',
      inputSchema: toJsonSchema(definition.inputSchema),
    }));
  }

  /**
   * 执行工具。永不抛异常：成功、参数错误、超时、超限、未获批、工具异常
   * 都转成结构化结果，由调用方决定是回填给模型还是报警。
   */
  async execute(
    name: string,
    input: unknown,
    options: ToolExecutionOptions = {},
  ): Promise<ToolExecutionResult> {
    const startedAt = Date.now();
    const actor = options.actor ?? this.defaultActor;
    const definition = this.tools.get(name);
    if (!definition) {
      return {
        tool: name,
        ok: false,
        error: new ToolExecutionError('TOOL_NOT_REGISTERED', `未注册的工具：${name}`),
        durationMs: Date.now() - startedAt,
        callCount: 0,
      };
    }

    const parsed = definition.inputSchema.safeParse(input);
    if (!parsed.success) {
      const issues = formatIssues(parsed.error);
      return {
        tool: name,
        ok: false,
        error: new ToolExecutionError(
          'TOOL_INVALID_INPUT',
          `参数校验失败：${issues.join('；')}`,
          issues,
        ),
        durationMs: Date.now() - startedAt,
        callCount: this.callCounts.get(name) ?? 0,
      };
    }

    const permission = definition.permission ?? 'read';
    const maxCalls = definition.maxCalls ?? this.defaultMaxCalls;
    const used = this.callCounts.get(name) ?? 0;
    if (used >= maxCalls) {
      return {
        tool: name,
        ok: false,
        error: new ToolExecutionError(
          'TOOL_CALL_LIMIT',
          `工具 ${name} 已达最大调用次数 ${maxCalls}`,
        ),
        durationMs: Date.now() - startedAt,
        callCount: used,
      };
    }

    // 写操作先审批：拒绝路径不执行、不消耗调用次数，但必须留审计。
    let approval: AuditApproval = 'not_required';
    if (permission === 'write') {
      const handler = options.approvalHandler ?? this.approvalHandler;
      if (!handler) {
        const error = new ToolExecutionError(
          'TOOL_APPROVAL_REQUIRED',
          `工具 ${name} 是写操作，必须经过人工确认（未提供审批处理函数）`,
        );
        this.audit.record({
          actor,
          tool: name,
          permission,
          input: parsed.data,
          approval: 'missing',
          status: 'blocked',
          error: error.message,
          durationMs: Date.now() - startedAt,
        });
        return { tool: name, ok: false, error, durationMs: Date.now() - startedAt, callCount: used };
      }

      let outcome: ApprovalOutcome | undefined;
      try {
        outcome = await handler({
          actor,
          tool: name,
          description: definition.description,
          permission,
          input: parsed.data,
        });
      } catch (error) {
        // 审批通道本身故障时同样拒绝执行，不能因为「确认不了」就默认放行。
        const failure = new ToolExecutionError(
          'TOOL_APPROVAL_ERROR',
          `审批处理失败：${errorMessage(error)}`,
        );
        this.audit.record({
          actor,
          tool: name,
          permission,
          input: parsed.data,
          approval: 'error',
          status: 'blocked',
          error: failure.message,
          durationMs: Date.now() - startedAt,
        });
        return {
          tool: name,
          ok: false,
          error: failure,
          durationMs: Date.now() - startedAt,
          callCount: used,
        };
      }

      if (!outcome?.approved) {
        const reason = outcome?.reason?.trim();
        const message = reason
          ? `操作未获批准：${reason}`
          : `操作未获批准：${name} 需要人工确认`;
        const failure = new ToolExecutionError('TOOL_NOT_APPROVED', message);
        this.audit.record({
          actor,
          tool: name,
          permission,
          input: parsed.data,
          approval: 'rejected',
          status: 'rejected',
          error: message,
          durationMs: Date.now() - startedAt,
        });
        return {
          tool: name,
          ok: false,
          error: failure,
          durationMs: Date.now() - startedAt,
          callCount: used,
        };
      }
      approval = 'approved';
    }

    const callCount = used + 1;
    this.callCounts.set(name, callCount);

    const timeoutMs = definition.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();

    try {
      const output = await this.runWithTimeout(
        definition,
        parsed.data,
        { tool: name, signal: controller.signal, callCount },
        timeoutMs,
        controller,
      );
      this.audit.record({
        actor,
        tool: name,
        permission,
        input: parsed.data,
        approval,
        status: 'executed',
        durationMs: Date.now() - startedAt,
      });
      return { tool: name, ok: true, output, durationMs: Date.now() - startedAt, callCount };
    } catch (error) {
      const failure =
        error instanceof TimeoutSignal
          ? new ToolExecutionError('TOOL_TIMEOUT', `工具 ${name} 执行超时（${timeoutMs}ms）`)
          : error instanceof ToolError
            ? new ToolExecutionError(error.code, error.message)
            : new ToolExecutionError('TOOL_EXECUTION_ERROR', errorMessage(error));
      this.audit.record({
        actor,
        tool: name,
        permission,
        input: parsed.data,
        approval,
        status: 'failed',
        error: failure.message,
        durationMs: Date.now() - startedAt,
      });
      return { tool: name, ok: false, error: failure, durationMs: Date.now() - startedAt, callCount };
    }
  }

  /** 把注册表包装成 AgentTool[]，直接挂进 runAgentLoop。 */
  toAgentTools(options: ToolExecutionOptions = {}): AgentTool[] {
    return [...this.tools.values()].map((definition) => ({
      name: definition.name,
      description: definition.description,
      permission: definition.permission ?? 'read',
      inputSchema: toJsonSchema(definition.inputSchema),
      run: async (input: unknown) => {
        const result = await this.execute(definition.name, input, options);
        // 循环需要「抛错」才能记录 tool_error；结构化错误在这里转成异常。
        if (!result.ok && result.error) throw result.error;
        return result.output;
      },
    }));
  }

  private async runWithTimeout(
    definition: ToolDefinition,
    input: unknown,
    context: ToolExecutionContext,
    timeoutMs: number,
    controller: AbortController,
  ): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        Promise.resolve().then(() => definition.run(input, context)),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new TimeoutSignal('timeout'));
          }, timeoutMs);
        }),
      ]);
    } finally {
      // 成功路径也必须清理定时器，否则进程会被挂起的 setTimeout 拖住
      if (timer) clearTimeout(timer);
    }
  }
}
