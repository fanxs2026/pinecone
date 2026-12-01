import { IsIn, IsUUID } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

/** 可手动关联的实体类型（TEST_CASE / IMPORT_JOB 不在产品语义内） */
export const RELATION_ENTITY_TYPES = ['IDEA', 'FEATURE', 'STORY', 'SUPPORT'] as const;
export type RelationEntityType = (typeof RELATION_ENTITY_TYPES)[number];

export class CreateRelationDto {
  @ApiProperty({ enum: RELATION_ENTITY_TYPES })
  @IsIn(RELATION_ENTITY_TYPES)
  sourceEntityType!: string;

  @ApiProperty({ description: '当前实体的 UUID' })
  @IsUUID()
  sourceEntityId!: string;

  @ApiProperty({ enum: RELATION_ENTITY_TYPES })
  @IsIn(RELATION_ENTITY_TYPES)
  targetEntityType!: string;

  @ApiProperty({ description: '被关联实体的 UUID' })
  @IsUUID()
  targetEntityId!: string;
}
