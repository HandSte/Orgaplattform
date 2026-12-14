'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase-browser';

type EssentiaNotification = {
  id: string;
  type: string;
  title: string;
  body: string | null;
  card_id: string | null;
  board_id: string | null;
  read_at: string | null;
  created_at: string;
};

export default function NotificationCenter({
  onOpenCard,
  onOpenBoard,
}: {
  onOpenCard: (id: string) => void;
  onOpenBoard?: (id: string) => void;
}) {
  const [items, setItems] = useState<EssentiaNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>('default');
  const unread = useMemo(() => items.filter((item) => !item.read_at).length, [items]);

  async function load() {
    if (!supabase) return;
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) return;
    const { data } = await supabase
      .from('notifications')
      .select('id,type,title,body,card_id,board_id,read_at,created_at')
      .order('created_at', { ascending: false })
      .limit(30);
    setItems((data ?? []) as EssentiaNotification[]);
  }

  function openTarget(item: EssentiaNotification) {
    if (item.card_id) {
      onOpenCard(item.card_id);
      return;
    }
    if (item.board_id && onOpenBoard) {
      onOpenBoard(item.board_id);
      return;
    }
    if (item.board_id) window.location.assign(`/boards?board=${encodeURIComponent(item.board_id)}`);
  }

  useEffect(() => {
    if (!('Notification' in window)) setPermission('unsupported');
    else setPermission(window.Notification.permission);

    void load();
    if (!supabase) return;
    const client = supabase;
    let channel: ReturnType<typeof client.channel> | undefined;
    let cancelled = false;

    client.auth.getSession().then(({ data: { session } }) => {
      if (cancelled || !session?.user) return;
      channel = client
        .channel(`notifications-${session.user.id}`)
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${session.user.id}` },
          (payload) => {
            const item = payload.new as EssentiaNotification;
            void load();
            if ('Notification' in window && window.Notification.permission === 'granted') {
              const notification = new window.Notification(item.title, {
                body: item.body ?? 'Es gibt eine neue Benachrichtigung in Essentia.',
                tag: `essentia-${item.id}`,
                icon: '/app-icon.svg',
              });
              notification.onclick = () => {
                window.focus();
                openTarget(item);
                notification.close();
              };
            }
          },
        )
        .subscribe();
    });

    return () => {
      cancelled = true;
      if (channel) void client.removeChannel(channel);
    };
  }, []);

  async function enableNotifications() {
    if (!('Notification' in window)) {
      setPermission('unsupported');
      return;
    }
    const result = await window.Notification.requestPermission();
    setPermission(result);
  }

  async function markRead(id: string) {
    if (!supabase) return;
    const { error } = await supabase.rpc('mark_notifications_read', { p_notification_ids: [id] });
    if (error) return;
    const readAt = new Date().toISOString();
    setItems((current) => current.map((item) => item.id === id ? { ...item, read_at: readAt } : item));
  }

  async function markAll() {
    if (!supabase || !unread) return;
    setLoading(true);
    const { error } = await supabase.rpc('mark_notifications_read');
    if (!error) setItems((current) => current.map((item) => ({ ...item, read_at: item.read_at ?? new Date().toISOString() })));
    setLoading(false);
  }

  return (
    <div className="notification-wrap">
      <button className="notification-button" aria-label="Benachrichtigungen" onClick={() => setOpen((value) => !value)}>
        🔔{unread > 0 && <span className="notification-badge">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="notification-panel">
          <div className="notification-head">
            <strong>Benachrichtigungen</strong>
            <button onClick={markAll} disabled={!unread || loading}>Alle gelesen</button>
          </div>
          {permission === 'default' && (
            <div className="notification-permission">
              <span>Auch außerhalb des geöffneten Essentia-Fensters informiert bleiben.</span>
              <button onClick={() => void enableNotifications()}>Benachrichtigungen aktivieren</button>
            </div>
          )}
          {permission === 'denied' && <div className="notification-permission">Benachrichtigungen sind in den Browser-Einstellungen blockiert.</div>}
          {permission === 'unsupported' && <div className="notification-permission">Dieses Programm unterstützt keine Systembenachrichtigungen.</div>}
          {!items.length ? (
            <div className="notification-empty">Keine Benachrichtigungen</div>
          ) : (
            <div className="notification-list">
              {items.map((item) => (
                <button
                  key={item.id}
                  className={`notification-item ${!item.read_at ? 'unread' : ''}`}
                  onClick={() => {
                    if (!item.read_at) void markRead(item.id);
                    openTarget(item);
                  }}
                >
                  <strong>{item.title}</strong>
                  {item.body && <span>{item.body}</span>}
                  <small>{new Date(item.created_at).toLocaleString('de-DE')}</small>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
