/**
 * 文件作用：添加知识库成员的请求体（Week 7 Day 4）。
 *
 * 只允许 VIEWER / EDITOR；OWNER 由知识库归属决定，不能通过接口授予。
 */

import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsIn, IsString, Length } from 'class-validator';

export const MEMBER_ROLES = ['VIEWER', 'EDITOR'] as const;

export class AddMemberDto {
  @ApiProperty({ description: '成员邮箱，必须是已注册用户', example: 'alice@example.com' })
  @IsEmail({}, { message: 'email 格式不正确' })
  @Length(3, 254, { message: 'email 长度不合法' })
  email!: string;

  @ApiProperty({ description: '成员角色', enum: MEMBER_ROLES, example: 'VIEWER' })
  @IsString({ message: 'role 必须是字符串' })
  @IsIn([...MEMBER_ROLES], { message: 'role 只支持 VIEWER / EDITOR' })
  role!: (typeof MEMBER_ROLES)[number];
}
