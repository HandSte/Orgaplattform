'use client';

import { useEffect, useMemo, useState } from 'react';
import WorkspaceModulePage from '@/components/WorkspaceModulePage';
import { supabase } from '@/lib/supabase-browser';
import type { Card } from '@/lib/types';

type ListRow = { id: string; name: string; board_id: string };
type Row = Card & { listName: string; boardId: string; boardName: string };

export default function TasksPage() {
  const [rows, setRows] = useState<Row[]>([]); const [userId, setUserId] = useState<string | null>(null); const [query, setQuery] = useState(''); const [filter, setFilter] = useState<'all' | 'mine' | 'overdue' | 'today' | 'high'>('all'); const [loading, setLoading] = useState(true); const [notice, setNotice] = useState('');
  const cacheKey = (id: string) => `essentia.offline.${id}.tasks`;
  async function load() {
    if (!supabase) return;
    setLoading(true);
    setNotice('');
    const { data: session } = await supabase.auth.getSession();
    const user = session.session?.user;
    setUserId(user?.id ?? null);
    if (!user) { setRows([]); setLoading(false); return; }
    const cachedRows = () => {
      try { return JSON.parse(window.localStorage.getItem(cacheKey(user.id)) || '[]') as Row[]; }
      catch { return []; }
    };
    if (!navigator.onLine) {
      setRows(cachedRows());
      setNotice('Offline-Modus: Es werden zuletzt synchronisierte Aufgaben angezeigt.');
      setLoading(false);
      return;
    }
    const { data: boards, error: boardError } = await supabase.from('boards').select('id,name');
    if (boardError) {
      setRows(cachedRows());
      setNotice(cachedRows().length ? 'Verbindung fehlgeschlagen. Letzter gespeicherter Aufgabenstand wird angezeigt.' : boardError.message);
      setLoading(false);
      return;
    }
    const boardMap = new Map((boards ?? []).map((b: { id: string; name: string }) => [b.id, b.name]));
    const boardIds = [...boardMap.keys()];
    if (!boardIds.length) {
      setRows([]);
      try { window.localStorage.setItem(cacheKey(user.id), '[]'); } catch {}
      setLoading(false);
      return;
    }
    const { data: lists, error: listError } = await supabase.from('lists').select('id,name,board_id').in('board_id', boardIds);
    if (listError) {
      setRows(cachedRows());
      setNotice(cachedRows().length ? 'Verbindung fehlgeschlagen. Letzter gespeicherter Aufgabenstand wird angezeigt.' : listError.message);
      setLoading(false);
      return;
    }
    const listMap = new Map((lists ?? []).map((l: ListRow) => [l.id, l]));
    const listIds = [...listMap.keys()];
    if (!listIds.length) {
      setRows([]);
      try { window.localStorage.setItem(cacheKey(user.id), '[]'); } catch {}
      setLoading(false);
      return;
    }
    const { data: cards, error: cardError } = await supabase.from('cards').select('*').in('list_id', listIds).order('due_at', { ascending: true, nullsFirst: false });
    if (cardError) {
      setRows(cachedRows());
      setNotice(cachedRows().length ? 'Verbindung fehlgeschlagen. Letzter gespeicherter Aufgabenstand wird angezeigt.' : cardError.message);
      setLoading(false);
      return;
    }
    const nextRows = ((cards ?? []) as Card[]).map(card => {
      const list = listMap.get(card.list_id)!;
      return { ...card, listName: list.name, boardId: list.board_id, boardName: boardMap.get(list.board_id) ?? 'Board' };
    });
    setRows(nextRows);
    try { window.localStorage.setItem(cacheKey(user.id), JSON.stringify(nextRows)); } catch {}
    setLoading(false);
  }
  useEffect(() => { const q = new URLSearchParams(window.location.search).get('search'); if (q) setQuery(q); void load(); }, []);
  const visible = useMemo(() => { const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()); const end = new Date(start); end.setDate(end.getDate() + 1); const q = query.trim().toLowerCase(); return rows.filter(card => { if (q && !`${card.title} ${card.description ?? ''} ${card.boardName} ${card.listName}`.toLowerCase().includes(q)) return false; if (filter === 'mine' && card.assignee_id !== userId) return false; if (filter === 'high' && card.priority !== 'high' && card.priority !== 'urgent') return false; if (filter === 'overdue') return !!card.due_at && new Date(card.due_at) < now; if (filter === 'today') return !!card.due_at && new Date(card.due_at) >= start && new Date(card.due_at) < end; return true; }); }, [rows, query, filter, userId]);
  return <WorkspaceModulePage title="Aufgaben" eyebrow="Arbeitsbereich" active="Aufgaben" description="Alle Aufgaben zentral durchsuchen, filtern und nach Fälligkeit oder Priorität bearbeiten"><section className="module-grid"><article className="module-card module-card-wide"><div className="module-toolbar"><div><strong>{visible.length}</strong><span className="muted"> Aufgaben</span></div><input className="module-search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Aufgaben durchsuchen …"/><select value={filter} onChange={e => setFilter(e.target.value as typeof filter)}><option value="all">Alle</option><option value="mine">Meine Aufgaben</option><option value="today">Heute fällig</option><option value="overdue">Überfällig</option><option value="high">Hohe Priorität</option></select><button className="ghost" onClick={() => void load()}>Aktualisieren</button></div>{notice && <div className="notice">{notice}<button onClick={() => setNotice('')}>×</button></div>}{loading ? <p className="muted">Aufgaben werden geladen …</p> : visible.length === 0 ? <div className="empty-state"><h3>Keine passenden Aufgaben</h3><p>Ändere den Filter oder öffne ein Board, um neue Aufgaben anzulegen.</p><a className="primary button-link" href="/">Boards öffnen</a></div> : <div className="task-list">{visible.map(card => <a className="task-row" key={card.id} href={`/?board=${card.boardId}`}><div><strong>{card.title}</strong><span>{card.boardName} · {card.listName}</span></div><div className="task-meta"><span>{card.priority === 'urgent' ? 'Dringend' : card.priority === 'high' ? 'Hoch' : card.priority === 'low' ? 'Niedrig' : 'Normal'}</span><span>{card.due_at ? new Date(card.due_at).toLocaleDateString('de-DE') : 'Kein Termin'}</span></div></a>)}</div>}</article></section></WorkspaceModulePage>;
}
