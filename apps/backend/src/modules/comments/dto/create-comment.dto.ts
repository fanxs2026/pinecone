import { IsEnum, IsUUID, IsString, MinLength, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { EntityType } from '../../../generated/enums';

export class CreateCommentDto {
  @ApiProperty({ enum: EntityType })
  @IsEnum(EntityType)
  entityType!: EntityType;

  @ApiProperty()
  @IsUUID()
  entityId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  // 富文本评论可内嵌截图（base64），1 万字符连一张压缩图都放不下（2026-11-30 修复：
  // 之前贴图提交必 400 "content must be shorter than or equal to 10000 characters"）。
  // 前端把图片压到 ≤1600px/JPEG 0.82，单图 base64 约 15-25 万字符，这里留到 200 万。
  // DB 侧 comments.content 是 TEXT（无上限），真实约束由 body limit（10mb）兜底。
  @MaxLength(2000000)
  content!: string;
}
