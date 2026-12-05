import { IsArray, IsInt, IsOptional, IsString, Max, ArrayMaxSize, MaxLength, Min } from 'class-validator';

export class CreateApiTokenDto {
  @IsString()
  @MaxLength(100)
  name!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  expiresInDays?: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  scopes?: string[];
}
