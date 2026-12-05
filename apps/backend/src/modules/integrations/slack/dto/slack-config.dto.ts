import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class SaveSlackConfigDto {
  /** Slack 团队 ID（形如 T01234567），全局唯一 */
  @IsString()
  @MaxLength(100)
  teamId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  teamName?: string;

  /** Bot Token（xoxb-...）；首次必填，更新时留空 = 保留已存 */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  botToken?: string;

  /** Signing Secret；留空 = 使用服务端 env SLACK_SIGNING_SECRET */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  signingSecret?: string;

  @IsOptional()
  @IsBoolean()
  clearSigningSecret?: boolean;

  /** 出站默认频道（如 C01234567）；不填则只做入站 */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  defaultChannelId?: string;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}
