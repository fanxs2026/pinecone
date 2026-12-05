import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class QueryDto {
  @ApiProperty({
    description:
      '查询 DSL，如 `is:open assignee:me overdue:true type:story 登录`。支持字段：is/type/status/assignee/overdue/priority/severity/due/updated/limit/sort',
    example: 'is:open assignee:me overdue:true',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  dsl!: string;

  @ApiPropertyOptional({ description: '返回条数上限（1–100，默认 20）' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
