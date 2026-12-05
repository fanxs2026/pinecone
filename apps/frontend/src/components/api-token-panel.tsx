'use client';

import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiTokensApi, type ApiTokenCreated } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Copy, Check, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { showToast } from '@/components/simple-toast';

const SCOPE_OPTIONS = ['mcp:read', 'mcp:write', 'ci:write'] as const;

interface ApiTokenPanelProps {
  workspaceId: string;
}

export function ApiTokenPanel({ workspaceId }: ApiTokenPanelProps) {
  const t = useTranslations('apiTokens');
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [expiresInDays, setExpiresInDays] = useState('');
  const [scopes, setScopes] = useState<string[]>(['mcp:read', 'mcp:write']);
  const [created, setCreated] = useState<ApiTokenCreated | null>(null);
  const [copied, setCopied] = useState(false);

  const { data: tokens, isLoading } = useQuery({
    queryKey: ['api-tokens', workspaceId],
    queryFn: () => apiTokensApi.list(workspaceId).then((r) => r.data),
    enabled: !!workspaceId,
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['api-tokens', workspaceId] });

  const createMutation = useMutation({
    mutationFn: () =>
      apiTokensApi
        .create(workspaceId, {
          name: name.trim(),
          ...(expiresInDays.trim() ? { expiresInDays: Number(expiresInDays) } : {}),
          scopes,
        })
        .then((r) => r.data),
    onSuccess: (data) => {
      invalidate();
      setName('');
      setExpiresInDays('');
      setCreated(data);
      showToast(t('created'));
    },
    onError: (e: any) => {
      const msg = e?.response?.data?.message;
      showToast(Array.isArray(msg) ? msg[0] : msg || t('createFailed'));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => apiTokensApi.revoke(workspaceId, id),
    onSuccess: () => {
      invalidate();
      showToast(t('revokedToast'));
    },
    onError: () => showToast(t('createFailed')),
  });

  const toggleScope = (s: string) => {
    setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const copy = (text: string) => {
    navigator.clipboard?.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-sm font-medium">{t('title')}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{t('desc')}</p>
      </div>

      <div className="space-y-2 rounded-md border border-border/60 p-3">
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            placeholder={t('namePlaceholder')}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="flex-1"
          />
          <Input
            type="number"
            min={1}
            max={3650}
            placeholder={t('expiresPlaceholder')}
            value={expiresInDays}
            onChange={(e) => setExpiresInDays(e.target.value)}
            className="sm:w-40"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {SCOPE_OPTIONS.map((s) => (
            <label key={s} className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                checked={scopes.includes(s)}
                onChange={() => toggleScope(s)}
                className="h-3.5 w-3.5"
              />
              <code>{s}</code>
            </label>
          ))}
          <Button
            size="sm"
            className="ml-auto"
            disabled={!name.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            {createMutation.isPending ? (
              <Loader2 className="mr-1 h-4 w-4 animate-spin" />
            ) : (
              <Plus className="mr-1 h-4 w-4" />
            )}
            {t('create')}
          </Button>
        </div>
        <p className="text-[11px] text-muted-foreground">{t('scopeHint')}</p>
      </div>

      {created && (
        <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/60 p-3">
          <p className="text-xs font-medium text-amber-800">{t('onceWarning')}</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded bg-white px-2 py-1 font-mono text-xs">
              {created.token}
            </code>
            <Button size="sm" variant="outline" onClick={() => copy(created.token)}>
              {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
            </Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {t('mcpHint')} <code>{'/api/mcp'}</code>
          </p>
        </div>
      )}

      {isLoading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </div>
      ) : (tokens ?? []).length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">{t('empty')}</p>
      ) : (
        <div className="space-y-2">
          {(tokens ?? []).map((token) => (
            <div
              key={token.id}
              className="group flex items-center gap-2 rounded-md border border-border/60 px-3 py-2"
            >
              <KeyRound className="h-4 w-4 text-muted-foreground" />
              <span className="flex-1 truncate text-sm">{token.name}</span>
              <code className="text-[11px] text-muted-foreground">{token.prefix}…</code>
              <div className="hidden gap-1 sm:flex">
                {token.scopes.map((s) => (
                  <Badge key={s} variant="outline" className="text-[10px]">
                    {s}
                  </Badge>
                ))}
              </div>
              <span className="hidden text-[11px] text-muted-foreground md:inline">
                {token.lastUsedAt
                  ? t('lastUsed', { time: new Date(token.lastUsedAt).toLocaleDateString() })
                  : t('neverUsed')}
              </span>
              <button
                className="opacity-0 transition-opacity group-hover:opacity-100 hover:text-destructive"
                onClick={() => {
                  if (confirm(t('revokeConfirm'))) revokeMutation.mutate(token.id);
                }}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-[11px] text-muted-foreground">
        <p className="font-medium text-foreground">{t('mcpSetupTitle')}</p>
        <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[10px]">{`{
  "mcpServers": {
    "pinecone": {
      "type": "http",
      "url": "https://<your-host>/api/mcp",
      "headers": { "Authorization": "Bearer pc_tok_..." }
    }
  }
}`}</pre>
      </div>
    </div>
  );
}
