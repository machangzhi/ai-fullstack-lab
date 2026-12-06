/**
 * 文件作用：RAG 问答请求 DTO（Week 6 Day 3）。
 *
 * 检索参数与 /knowledge/search 完全复用，额外允许选择已登记的公开模型档案；
 * 客户端不能提交模型地址、密钥或 system Prompt 原文。
 */

import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';
import { SearchKnowledgeDto } from './search-knowledge.dto';

export class AskKnowledgeDto extends SearchKnowledgeDto {
  @ApiPropertyOptional({
    description: '公开模型档案 ID；不传使用默认模型',
    example: 'default',
  })
  @IsOptional()
  @IsString({ message: 'profileId 必须是字符串' })
  @Matches(/^[a-z0-9][a-z0-9-]{0,31}$/, {
    message: 'profileId 只能包含小写字母、数字和连字符',
  })
  profileId?: string;

  @ApiPropertyOptional({
    description: '是否先用模型改写检索查询，默认 false；Prompt 仍保留原问题',
    example: false,
  })
  @IsOptional()
  @IsBoolean({ message: 'rewriteQuery 必须是布尔值' })
  rewriteQuery?: boolean;
}
