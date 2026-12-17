'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '@/lib/supabase-browser';
import '@/app/todo-checklist.css';

type ChecklistItem = {
  id: string;
  title: string;
  completed: boolean;
  position: number;
};

type PendingChecklistAction = { operation: 'create' | 'update' | 'delete'; id: string; card_id: string; title?: string; completed?: boolean; position?: number; created_by?: string; updated_at?: string };
const checklistCacheKey = (userId: string, cardId: string) => `essentia.offline.${userId}.checklist.${cardId}`;
const checklistQueueKey = (userId: string) => `essentia.offline.${userId}.pending-checklist`;
function readLocal<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } }
function writeLocal(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }
type Props = {
  cardId: string;
  canEdit: boolean;
};

export default function BoardCardChecklist({ cardId, canEdit }: Props) {
  const [items, setItems] = useState<ChecklistItem[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const client = supabase;
    if (!client || !cardId) return;
    if (!navigator.onLine) {
      const { data: session } = await client.auth.getSession();
      const userId = session.session?.user?.id;
      setItems(userId ? readLocal<ChecklistItem[]>(checklistCacheKey(userId, cardId), []) : []);
      return;
    }
    const { data } = await client
      .from('card_checklist_items')
      .select('id,title,completed,position')
      .eq('card_id', cardId)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true });
    const rows = (data ?? []) as ChecklistItem[];
    setItems(rows);
    const { data: session } = await client.auth.getSession();
    if (session.session?.user?.id) writeLocal(checklistCacheKey(session.session.user.id, cardId), rows);
  }

  useEffect(() => {
    void load();
    const client = supabase;
    if (!client || !cardId) return;
    const channel = client
      .channel(`board-card-checklist-${cardId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'card_checklist_items', filter: `card_id=eq.${cardId}` }, () => void load())
      .subscribe();
    const handleOnline = () => {
      void (async () => {
        const { data: session } = await client.auth.getSession();
        const userId = session.session?.user?.id;
        if (!userId) return;
        const key = checklistQueueKey(userId);
        const queue = readLocal<PendingChecklistAction[]>(key, []);
        const remaining: PendingChecklistAction[] = [];
        for (let index = 0; index < queue.length; index++) {
          const action = queue[index];
          if (action.operation === 'create') {
            const { error } = await client.from('card_checklist_items').upsert({ id: action.id, card_id: action.card_id, title: action.title, completed: action.completed, position: action.position, created_by: action.created_by }, { onConflict: 'id' });
            if (error) { remaining.push(...queue.slice(index)); break; }
          } else if (action.operation === 'update') {
            const { error } = await client.from('card_checklist_items').update({ completed: action.completed, updated_at: action.updated_at }).eq('id', action.id);
            if (error) { remaining.push(...queue.slice(index)); break; }
          } else {
            const { error } = await client.from('card_checklist_items').delete().eq('id', action.id);
            if (error) { remaining.push(...queue.slice(index)); break; }
          }
        }
        writeLocal(key, remaining);
        if (!remaining.length) void load();
      })();
    };
    window.addEventListener('online', handleOnline);
    if (navigator.onLine) handleOnline();
    return () => {
      window.removeEventListener('online', handleOnline);
      void client.removeChannel(channel);
    };
  }, [cardId]);

  const completed = useMemo(() => items.filter((item) => item.completed).length, [items]);
  const progress = items.length ? Math.round((completed / items.length) * 100) : 0;

  async function addItem() {
    const client = supabase;
    const title = draft.trim();
    if (!client || !canEdit || !title || busy) return;
    setBusy(true);
    const { data: session } = await client.auth.getSession();
    const user = session.session?.user;
    if (!user) {
      setBusy(false);
      return;
    }
    const position = items.length ? Math.max(...items.map((item) => Number(item.position) || 0)) + 1 : 0;
    const id = crypto.randomUUID();
    if (!navigator.onLine) {
      const item = { id, title, completed: false, position };
      const next = [...items, item];
      setItems(next);
      writeLocal(checklistCacheKey(user.id, cardId), next);
      const queue = readLocal<PendingChecklistAction[]>(checklistQueueKey(user.id), []);
      queue.push({ operation: 'create', id, card_id: cardId, title, completed: false, position, created_by: user.id });
      writeLocal(checklistQueueKey(user.id), queue);
      setDraft('');
      setBusy(false);
      return;
    }
    const { data, error } = await client
      .from('card_checklist_items')
      .insert({ id, card_id: cardId, title, completed: false, position, created_by: user.id })
      .select('id,title,completed,position')
      .single();
    if (!error && data) {
      const next = [...items, data as ChecklistItem];
      setItems((current) => current.some((item) => item.id === data.id) ? current : next);
      writeLocal(checklistCacheKey(user.id, cardId), next);
      setDraft('');
    }
    setBusy(false);
  }

  async function toggleItem(item: ChecklistItem) {
    const client = supabase;
    if (!client || !canEdit) return;
    const next = !item.completed;
    setItems((current) => current.map((value) => value.id === item.id ? { ...value, completed: next } : value));
    const { data: session } = await client.auth.getSession();
    const userId = session.session?.user?.id;
    const updatedAt = new Date().toISOString();
    if (!navigator.onLine && userId) {
      const nextItems = items.map((value) => value.id === item.id ? { ...value, completed: next } : value);
      writeLocal(checklistCacheKey(userId, cardId), nextItems);
      const queue = readLocal<PendingChecklistAction[]>(checklistQueueKey(userId), []);
      queue.push({ operation: 'update', id: item.id, card_id: cardId, completed: next, updated_at: updatedAt });
      writeLocal(checklistQueueKey(userId), queue);
      return;
    }
    const { error } = await client.from('card_checklist_items').update({ completed: next, updated_at: updatedAt }).eq('id', item.id);
    if (error) void load();
    else if (userId) writeLocal(checklistCacheKey(userId, cardId), items.map((value) => value.id === item.id ? { ...value, completed: next } : value));
  }

  async function deleteItem(item: ChecklistItem) {
    const client = supabase;
    if (!client || !canEdit) return;
    setItems((current) => current.filter((value) => value.id !== item.id));
    const { data: session } = await client.auth.getSession();
    const userId = session.session?.user?.id;
    if (!navigator.onLine && userId) {
      const nextItems = items.filter((value) => value.id !== item.id);
      writeLocal(checklistCacheKey(userId, cardId), nextItems);
      const queue = readLocal<PendingChecklistAction[]>(checklistQueueKey(userId), []);
      queue.push({ operation: 'delete', id: item.id, card_id: cardId });
      writeLocal(checklistQueueKey(userId), queue);
      return;
    }
    const { error } = await client.from('card_checklist_items').delete().eq('id', item.id);
    if (error) void load();
    else if (userId) writeLocal(checklistCacheKey(userId, cardId), items.filter((value) => value.id !== item.id));
  }

  return (
    <div className="board-card-checklist" onClick={(event) => event.stopPropagation()}>
      <div className="board-card-checklist-head">
        <strong>Checkliste</strong>
        <span>{completed}/{items.length}</span>
      </div>
      {items.length > 0 && (
        <div className="board-card-checklist-progress" aria-label={`${progress} Prozent erledigt`}>
          <span style={{ width: `${progress}%` }} />
        </div>
      )}
      <div className="board-card-checklist-items">
        {items.map((item) => (
          <div className={`board-card-checklist-item ${item.completed ? 'completed' : ''}`} key={item.id}>
            <button
              type="button"
              className="board-card-check"
              onClick={() => void toggleItem(item)}
              disabled={!canEdit}
              aria-label={item.completed ? 'Punkt als offen markieren' : 'Punkt abhaken'}
            >{item.completed ? '✓' : ''}</button>
            <span>{item.title}</span>
            {canEdit && <button type="button" className="board-card-check-delete" onClick={() => void deleteItem(item)} aria-label={`„${item.title}“ löschen`}>×</button>}
          </div>
        ))}
      </div>
      {canEdit && (
        <div className="board-card-checklist-add">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void addItem(); } }}
            placeholder="To-do hinzufügen …"
            aria-label="Neues To-do"
          />
          <button type="button" onClick={() => void addItem()} disabled={busy || !draft.trim()} aria-label="To-do hinzufügen">＋</button>
        </div>
      )}
      {!items.length && !canEdit && <span className="board-card-checklist-empty">Keine Punkte.</span>}
    </div>
  );
}
