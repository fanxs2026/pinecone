import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';

export interface CreatedApiToken {
  /** 明文 token——仅此一次返回，数据库只存哈希 */
  token: string;
  id: string;
  name: string;
  prefix: string;
  expiresAt: Date | null;
}

const TOKEN_PREFIX = 'pc_tok_';

/**
 * API Token 管理（2026-12-05 从 EE 下沉社区版）。
 *
 * 下沉原因：MCP Server 需要 token 认证，社区版原先只有 ApiTokenGuard（校验）
 * 没有创建入口，功能等于不可用。
 *
 * 仅存 SHA-256；明文只在创建时返回一次。scope 约定见 `docs`：
 * - `mcp`        全权限
 * - `mcp:read`   只读工具
 * - `mcp:write`  写工具（隐含读）
 * - `ci:write`   既有 CI 门禁
 */
@Injectable()
export class ApiTokensService {
  constructor(private readonly prisma: PrismaService) {}

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  async create(params: {
    workspaceId: string;
    name: string;
    createdById: string;
    expiresInDays?: number;
    scopes?: string[];
  }): Promise<CreatedApiToken> {
    const { workspaceId, name, createdById, expiresInDays, scopes } = params;
    if (!name || !name.trim()) {
      throw new BadRequestException('Token name is required');
    }

    const raw = TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const record = await this.prisma.apiToken.create({
      data: {
        workspaceId,
        name: name.trim(),
        prefix: raw.slice(0, 16),
        tokenHash: this.hashToken(raw),
        scopes: scopes ?? [],
        expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 86_400_000) : null,
        createdById,
      },
    });

    return {
      token: raw,
      id: record.id,
      name: record.name,
      prefix: record.prefix,
      expiresAt: record.expiresAt,
    };
  }

  async list(workspaceId: string): Promise<any[]> {
    return this.prisma.apiToken.findMany({
      where: { workspaceId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        prefix: true,
        scopes: true,
        lastUsedAt: true,
        expiresAt: true,
        createdAt: true,
      },
    });
  }

  /** 吊销（软删除：保留记录，revokedAt 置位后守卫拒绝） */
  async revoke(workspaceId: string, tokenId: string): Promise<void> {
    const record = await this.prisma.apiToken.findFirst({ where: { id: tokenId, workspaceId } });
    if (!record) throw new NotFoundException('API token not found');
    await this.prisma.apiToken.update({
      where: { id: tokenId },
      data: { revokedAt: new Date() },
    });
  }
}
