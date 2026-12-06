/**
 * 文件作用：上传文档时的表单字段（Week 7 Day 1）。
 *
 * 文件本身通过 multipart 的 file 字段传入，knowledgeBaseId 是同一表单里的文本字段。
 * 文档必须归属某个知识库，因此该字段必填。
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches } from 'class-validator';

export class IngestDocumentDto {
  @ApiProperty({ description: '文档归属的知识库 ID', example: 'cm8kb123' })
  @IsString({ message: 'knowledgeBaseId 必须是字符串' })
  @Length(1, 64, { message: 'knowledgeBaseId 长度需在 1-64 个字符之间' })
  @Matches(/\S/, { message: 'knowledgeBaseId 不能只包含空白字符' })
  knowledgeBaseId!: string;
}
