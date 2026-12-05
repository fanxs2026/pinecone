import { IsBoolean, IsIn, IsObject, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const PROVIDERS = ['GITHUB', 'GITLAB', 'GITEE'] as const;

export class CreateVcsConfigDto {
  @IsString()
  @MaxLength(300)
  @Matches(/^[\w.-]+\/[\w.-]+$/, { message: 'repoFullName must be "owner/repo"' })
  repoFullName!: string;

  @IsOptional()
  @IsIn(PROVIDERS)
  provider?: (typeof PROVIDERS)[number];

  /** 出站回写用（可空 = 只入站）；写入前 AES-256-GCM 加密 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  accessToken?: string;

  /** 可选状态映射：{ prMerged: 'DONE', prOpened: 'IN_PROGRESS' } */
  @IsOptional()
  @IsObject()
  statusMap?: Record<string, string>;
}

export class UpdateVcsConfigDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  accessToken?: string;

  @IsOptional()
  @IsBoolean()
  clearAccessToken?: boolean;

  @IsOptional()
  @IsObject()
  statusMap?: Record<string, string>;
}
