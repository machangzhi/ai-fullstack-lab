/**
 * 文件作用：创建知识库的请求体（Week 7 Day 1）。
 *
 * 名称是用户可见的唯一标识，长度限制既防止空名字，也防止超长文本破坏列表布局。
 * 描述可为空，只作为说明信息，不参与检索。
 */

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Length, Matches } from 'class-validator';

export class CreateKnowledgeBaseDto {
  @ApiProperty({ description: '知识库名称，同一用户下唯一', example: '规章制度库' })
  @IsString({ message: 'name 必须是字符串' })
  @Length(1, 64, { message: 'name 长度需在 1-64 个字符之间' })
  @Matches(/\S/, { message: 'name 不能只包含空白字符' })
  name!: string;

  @ApiPropertyOptional({
    description: '知识库说明，最多 500 个字符',
    example: '公司差旅、考勤与采购制度',
  })
  @IsOptional()
  @IsString({ message: 'description 必须是字符串' })
  @Length(0, 500, { message: 'description 最多 500 个字符' })
  description?: string;
}
