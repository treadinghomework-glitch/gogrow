import { useEffect, useRef, useState } from 'react';

export class ApiClient {
  private userId: string;

  constructor(userId: string) {
    this.userId = userId;
  }

  setUserId(userId: string) {
    this.userId = userId;
  }

  async request<T>(path: string, options?: RequestInit): Promise<T> {
    const res = await fetch(`/api${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-user-id': this.userId,
        ...(options?.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
    }
    return data as T;
  }
}

export function usePulseGridSocket(
  userId: string,
  simulatedOffline: boolean,
  onEvent: (eventName: string, payload: Record<string, unknown>) => void
) {
  const [wsConnected, setWsConnected] = useState(false);
  const wsRef = useRef<WebSocket | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (simulatedOffline || !userId) {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
      setWsConnected(false);
      return;
    }

    let cancelled = false;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectDelay = 2000;

    const connect = () => {
      if (cancelled) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws?userId=${encodeURIComponent(userId)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!cancelled) {
          reconnectDelay = 2000;
          setWsConnected(true);
        }
      };

      ws.onmessage = (msg) => {
        try {
          const parsed = JSON.parse(msg.data) as { event: string; data: Record<string, unknown> };
          onEventRef.current(parsed.event, parsed.data || {});
        } catch {
          // ignore malformed ws frame
        }
      };

      ws.onclose = () => {
        if (!cancelled) {
          setWsConnected(false);
          reconnectTimer = setTimeout(connect, reconnectDelay);
          reconnectDelay = Math.min(reconnectDelay * 2, 15000);
        }
      };

      ws.onerror = () => {
        // Close triggers clean backoff reconnect
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [userId, simulatedOffline]);

  return { wsConnected };
}
