/**
 * 文件作用：上传文件的内容校验（Week 7 Day 5）。
 *
 * 只信任扩展名和 MIME 不够：把可执行文件改名为 .pdf 就能绕过。
 * 这里按格式检查文件头（魔数），并对纯文本做二进制探测：
 * - PDF 必须以 %PDF- 开头；
 * - DOCX 是 ZIP 容器，必须以 PK\x03\x04 开头；
 * - TXT / Markdown 没有固定魔数，但正文出现 NUL 字节说明是二进制文件。
 *
 * 注意：这是入口级防护，不是杀毒。真正的恶意文件仍需独立扫描服务。
 */

export type SupportedExtension = '.pdf' | '.docx' | '.txt' | '.md' | '.markdown';

export interface SignatureCheckResult {
  ok: boolean;
  reason?: string;
}

const BINARY_PROBE_BYTES = 4096;

export function verifyFileSignature(
  buffer: Buffer,
  extension: string,
): SignatureCheckResult {
  if (!buffer || buffer.length === 0) {
    return { ok: false, reason: '文件为空' };
  }

  switch (extension.toLowerCase()) {
    case '.pdf':
      return buffer.subarray(0, 5).toString('latin1') === '%PDF-'
        ? { ok: true }
        : { ok: false, reason: '文件内容不是有效的 PDF' };

    case '.docx':
      return isZip(buffer)
        ? { ok: true }
        : { ok: false, reason: '文件内容不是有效的 DOCX' };

    case '.txt':
    case '.md':
    case '.markdown':
      return containsNullByte(buffer)
        ? { ok: false, reason: '文本文件包含二进制内容' }
        : { ok: true };

    default:
      return { ok: false, reason: `不支持的文件类型：${extension}` };
  }
}

function isZip(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

function containsNullByte(buffer: Buffer): boolean {
  const probe = buffer.subarray(0, Math.min(buffer.length, BINARY_PROBE_BYTES));
  return probe.includes(0x00);
}
