'use client';

import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { slackApi } from '@/lib/api-client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Loader2, Slack, Unlink, Save } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { showToast } from '@/components/simple-toast';

interface SlackConfigPanelProps {
  workspaceId: string;
}

export function SlackConfigPanel({ workspaceId }: SlackConfigPanelProps) {
  const t = useTranslations('slackConfig');
  const queryClient = useQueryClient();

  const [teamId, setTeamId] = useState('');
  const [teamName, setTeamName] = useState('');
  const [botToken, setBotToken] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [channelId, setChannelId] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [clearSecret, setClearSecret] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['slack-config', workspaceId],
    queryFn: () => slackApi.config(workspaceId).then((r) => r.data),
    enabled: !!workspaceId,
  });

  useEffect(() => {
    if (!data) return;
    setTeamId(data.teamId ?? '');
    setTeamName(data.teamName ?? '');
    setChannelId(data.defaultChannelId ?? '');
    setEnabled(data.enabled);
  }, [data]);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ['slack-config', workspaceId] });

  const saveMutation = useMutation({
    mutationFn: () =>
      slackApi
        .save(workspaceId, {
          teamId: teamId.trim(),
          teamName: teamName.trim() || undefined,
          ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
          ...(signingSecret.trim() ? { signingSecret: signingSecret.trim() } : {}),
          ...(clearSecret ? { clearSigningSecret: true } : {}),
          defaultChannelId: channelId.trim(),
          enabled,
        })
        .then((r) => r.data),
    onSuccess: () => {
      invalidate();
      setBotToken('');
      setSigningSecret('');
      setClearSecret(false);
      showToast(t('saved'));
    },
    onError: (e: any) => {
      const msg = e?.response?.data?.message;
      showToast(Array.isArray(msg) ? msg[0] : msg || t('saveFailed'));
    },
  });

  const removeMutation = useMutation({
    mutationFn: () => slackApi.remove(workspaceId),
    onSuccess: () => {
      invalidate();
      setTeamId('');
      setTeamName('');
      setChannelId('');
      setBotToken('');
      setSigningSecret('');
      showToast(t('removed'));
    },
    onError: () => showToast(t('saveFailed')),
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-6">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-start gap-2">
        <Slack className="mt-0.5 h-4 w-4 text-muted-foreground" />
        <div className="flex-1">
          <h3 className="text-sm font-medium">{t('title')}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{t('desc')}</p>
        </div>
        <Badge variant="outline" className="text-[10px]">
          {data?.configured ? (data.enabled ? t('bound') : t('disabled')) : t('unbound')}
        </Badge>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">{t('teamId')}</span>
          <Input
            value={teamId}
            onChange={(e) => setTeamId(e.target.value)}
            placeholder="T01234567"
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">{t('teamName')}</span>
          <Input
            value={teamName}
            onChange={(e) => setTeamName(e.target.value)}
            placeholder={t('teamNamePlaceholder')}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">{t('botToken')}</span>
          <Input
            type="password"
            autoComplete="off"
            value={botToken}
            onChange={(e) => setBotToken(e.target.value)}
            placeholder={data?.hasBotToken ? t('tokenKeep') : 'xoxb-...'}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">{t('signingSecret')}</span>
          <Input
            type="password"
            autoComplete="off"
            value={signingSecret}
            onChange={(e) => setSigningSecret(e.target.value)}
            placeholder={data?.hasSigningSecret ? t('tokenKeep') : t('signingSecretHint')}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">{t('channelId')}</span>
          <Input
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            placeholder="C01234567"
          />
        </label>
        <label className="flex items-center gap-2 pt-5 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4"
          />
          {t('enable')}
        </label>
      </div>

      {data?.hasSigningSecret && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={clearSecret}
            onChange={(e) => setClearSecret(e.target.checked)}
            className="h-3.5 w-3.5"
          />
          {t('clearSigningSecret')}
        </label>
      )}

      <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-[11px] text-muted-foreground">
        <p className="font-medium text-foreground">{t('setupTitle')}</p>
        <p className="mt-1">{t('setupEvents')} <code>/api/integrations/slack/events</code></p>
        <p>{t('setupCommands')} <code>/api/integrations/slack/commands</code></p>
        <p className="mt-1">{t('setupScope')}</p>
      </div>

      <div className="flex items-center gap-2">
        <Button
          disabled={!teamId.trim() || saveMutation.isPending || (!data?.hasBotToken && !botToken.trim())}
          onClick={() => saveMutation.mutate()}
        >
          {saveMutation.isPending ? (
            <Loader2 className="mr-1 h-4 w-4 animate-spin" />
          ) : (
            <Save className="mr-1 h-4 w-4" />
          )}
          {t('save')}
        </Button>
        {data?.configured && (
          <Button
            variant="outline"
            disabled={removeMutation.isPending}
            onClick={() => {
              if (confirm(t('removeConfirm'))) removeMutation.mutate();
            }}
          >
            <Unlink className="mr-1 h-4 w-4" />
            {t('remove')}
          </Button>
        )}
      </div>
    </div>
  );
}
