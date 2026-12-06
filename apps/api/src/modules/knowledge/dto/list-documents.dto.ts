/**
 * 文件作用：知识库文档列表的查询参数（Week 7 Day 1）。
 *
 * 分页走数据库 skip/take，状态与关键词都是可选过滤：
 * - status 用于定位处理失败的文档；
 * - q 同时匹配标题和文件名，避免前端记住两套搜索参数。
 */

import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
} from 'class-validator';

export const DOCUMENT_STATUSES = ['PENDING', 'READY', 'FAILED'] as const;

export class ListDocumentsDto {
  @ApiPropertyOptional({ description: '页码，从 1 开始，默认 1', example: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'page 必须是整数' })
  @Min(1, { message: 'page 最小为 1' })
  page?: number;

  @ApiPropertyOptional({ description: '每页条数，1~50，默认 20', example: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'pageSize 必须是整数' })
  @Min(1, { message: 'pageSize 最小为 1' })
  @Max(50, { message: 'pageSize 最大为 50' })
  pageSize?: number;

  @ApiPropertyOptional({
    description: '按处理状态过滤',
    enum: DOCUMENT_STATUSES,
  })
  @IsOptional()
  @IsIn([...DOCUMENT_STATUSES], { message: 'status 只支持 PENDING / READY / FAILED' })
  status?: (typeof DOCUMENT_STATUSES)[number];

  @ApiPropertyOptional({ description: '按标题或文件名模糊搜索', example: '差旅' })
  @IsOptional()
  @IsString({ message: 'q 必须是字符串' })
  @Length(1, 100, { message: 'q 长度需在 1-100 之间' })
  @Matches(/\S/, { message: 'q 不能只包含空白字符' })
  q?: string;
}
