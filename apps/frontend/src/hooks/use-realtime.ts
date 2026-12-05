'use client';

import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';
import { useAuthStore } from '@/stores/auth-store';
import { realtimeUrl } from '@/lib/runtime-config';

// 运行期解析（见 lib/runtime-config.ts）：不能放在模块顶层求值，
// 否则 client component 在 SSR 阶段就被求值成 '/ws' 并缓存下来。

interface RealtimeHandlers {
  onActivity?: (data: any) => void;
  onStoryUpdated?: (data: any) => void;
  onIdeaUpdated?: (data: any) => void;
  onNotification?: (data: any) => void;
}

export function useRealtime(workspaceId: string | null, handlers?: RealtimeHandlers) {
  const socketRef = useRef<Socket | null>(null);
  const accessToken = useAuthStore((s) => s.accessToken);
  // handlers 每次渲染都是新对象字面量，若纳入 socket effect 依赖会导致「每渲染一次就重连」。
  // 用 ref 承接最新回调，effect 内只读 ref：既满足 exhaustive-deps，又不触发重连。
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  useEffect(() => {
    // P2-②：不再要求内存态 accessToken——M-01 后 token 在 httpOnly cookie（pinecone-access），
    // 刷新页面后内存 token 为空，但 cookie 由浏览器在 WebSocket 握手时自动携带；
    // 内存有 token 时仍显式传递（兼容 & 更快），没有则完全依赖 cookie。
    if (!isAuthenticated) return;

    const socket = io(realtimeUrl(), {
      ...(accessToken ? { auth: { token: accessToken } } : {}),
      transports: ['websocket'],
    });

    socket.on('connect', () => {
      if (workspaceId) {
        socket.emit('join:workspace', workspaceId);
      }
    });

    socket.on('activity', (data) => handlersRef.current?.onActivity?.(data));
    socket.on('story:updated', (data) => handlersRef.current?.onStoryUpdated?.(data));
    socket.on('idea:updated', (data) => handlersRef.current?.onIdeaUpdated?.(data));
    socket.on('notification:new', (data) => handlersRef.current?.onNotification?.(data));

    socketRef.current = socket;

    return () => {
      if (workspaceId) {
        socket.emit('leave:workspace', workspaceId);
      }
      socket.disconnect();
      socketRef.current = null;
    };
  }, [isAuthenticated, accessToken, workspaceId]);

  return socketRef;
}
