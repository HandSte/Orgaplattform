'use client';

import { useEffect, useMemo, useState } from 'react';
import WorkspaceModulePage from '@/components/WorkspaceModulePage';
import { supabase } from '@/lib/supabase-browser';
import type { Board, CalendarEvent } from '@/lib/types';

type BoardEvent = {
  id: string;
  boardId: string;
  title: string;
  date: string;
  kind: 'board';
};
type PendingCalendarAction =
  | { operation: 'create'; id: string; user_id: string; payload: Omit<CalendarEvent, 'id' | 'created_at' | 'updated_at'> }
  | { operation: 'update'; id: string; user_id: string; base_updated_at?: string; payload: Partial<Pick<CalendarEvent, 'title' | 'description' | 'starts_at' | 'ends_at' | 'all_day' | 'board_id' | 'updated_at'>> }
  | { operation: 'delete'; id: string; user_id: string };
type CalendarSyncConflict = { id: string; local: Partial<Pick<CalendarEvent, 'title' | 'description' | 'starts_at' | 'ends_at' | 'all_day' | 'board_id'>>; server: CalendarEvent | null };
type CalendarItem =
  | BoardEvent
  | (CalendarEvent & { kind: 'manual'; boardName: string | null })
  | { id: string; title: string; date: string; boardId: string; kind: 'event'; boardName: string };

function localDateValue(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function localDateTimeValue(date: Date) {
  return `${localDateValue(date)}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
function toLocalDateTime(value: string | null) {
  return value ? localDateTimeValue(new Date(value)) : '';
}

export default function CalendarPage() {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [boards, setBoards] = useState<Board[]>([]);
  const [userId, setUserId] = useState<string | null>(null);
  const [manualEvents, setManualEvents] = useState<Array<CalendarEvent & { kind: 'manual'; boardName: string | null }>>([]);
  const [dueEvents, setDueEvents] = useState<Array<{ id: string; title: string; due_at: string; boardId: string; boardName: string; kind: 'task' }>>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CalendarEvent | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(localDateValue(new Date()));
  const [endDate, setEndDate] = useState('');
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
  const [allDay, setAllDay] = useState(false);
  const [boardId, setBoardId] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncConflict, setSyncConflict] = useState<CalendarSyncConflict | null>(null);

  const cacheKey = (id: string) => `essentia.offline.${id}.calendar`;
  const queueKey = (id: string) => `essentia.offline.${id}.pending-calendar`;
  function readQueue(id: string): PendingCalendarAction[] {
    try { return JSON.parse(window.localStorage.getItem(queueKey(id)) || '[]') as PendingCalendarAction[]; } catch { return []; }
  }
  function writeQueue(id: string, queue: PendingCalendarAction[]) {
    try { window.localStorage.setItem(queueKey(id), JSON.stringify(queue)); return true; } catch { return false; }
  }
  function cacheCalendar(nextManual: Array<CalendarEvent & { kind: 'manual'; boardName: string | null }>, nextBoards = boards, nextDue = dueEvents) {
    if (!userId) return;
    try { window.localStorage.setItem(cacheKey(userId), JSON.stringify({ boards: nextBoards, manualEvents: nextManual, dueEvents: nextDue })); } catch {}
  }
  async function syncPendingCalendar(currentUserId: string) {
    if (!supabase || !navigator.onLine) return;
    const queue = readQueue(currentUserId);
    const remaining: PendingCalendarAction[] = [];
    for (let index = 0; index < queue.length; index++) {
      const action = queue[index];
      if (action.user_id !== currentUserId) continue;
      let error: { message: string } | null = null;
      if (action.operation === 'create') {
        const { data: existing, error: lookupError } = await supabase.from('calendar_events').select('id').eq('id', action.id).maybeSingle();
        if (lookupError) error = lookupError;
        else if (!existing) {
          const { error: insertError } = await supabase.from('calendar_events').insert({ id: action.id, ...action.payload });
          error = insertError;
        }
      } else if (action.operation === 'update') {
        const { data: current, error: lookupError } = await supabase.from('calendar_events').select('*').eq('id', action.id).maybeSingle();
        if (lookupError) error = lookupError;
        else if (!current || (action.base_updated_at && current.updated_at !== action.base_updated_at)) {
          remaining.push(...queue.slice(index));
          setSyncConflict({ id: action.id, local: action.payload, server: current as CalendarEvent | null });
          setNotice(!current
            ? 'Ein offline bearbeiteter Kalendertermin wurde zwischenzeitlich auf dem Server gelöscht. Die Änderung bleibt lokal erhalten.'
            : 'Änderungskonflikt im Kalender: Bitte entscheide, welche Version gelten soll.');
          break;
        } else {
          const { error: updateError } = await supabase.from('calendar_events').update(action.payload).eq('id', action.id);
          error = updateError;
        }
      } else {
        const { error: deleteError } = await supabase.from('calendar_events').delete().eq('id', action.id);
        error = deleteError;
      }
      if (error) { remaining.push(...queue.slice(index)); break; }
    }
    writeQueue(currentUserId, remaining);
    if (remaining.length) setNotice('Einige Kalenderänderungen warten noch auf Synchronisierung.');
  }
  async function resolveCalendarConflict(choice: 'server' | 'local') {
    if (!userId || !syncConflict) return;
    const queue = readQueue(userId);
    if (choice === 'server') {
      writeQueue(userId, queue.filter(item => !(item.operation === 'update' && item.id === syncConflict.id)));
      setSyncConflict(null);
      setNotice('Die Server-Version wurde übernommen.');
      await load();
      return;
    }
    if (!syncConflict.server) {
      setNotice('Der Termin wurde auf dem Server gelöscht. Die lokale Änderung kann hier nicht automatisch wiederhergestellt werden.');
      return;
    }
    const nextQueue = queue.map(item => item.operation === 'update' && item.id === syncConflict.id
      ? { ...item, base_updated_at: syncConflict.server!.updated_at }
      : item);
    writeQueue(userId, nextQueue);
    setSyncConflict(null);
    setNotice('Deine lokale Version wird erneut synchronisiert.');
    await syncPendingCalendar(userId);
    await load();
  }

  async function load() {
    if (!supabase) return;
    setLoading(true);
    setNotice('');
    const { data: session } = await supabase.auth.getSession();
    const currentUserId = session.session?.user?.id ?? null;
    setUserId(currentUserId);
    if (currentUserId && navigator.onLine) await syncPendingCalendar(currentUserId);
    const applyCache = () => {
      if (!currentUserId) return false;
      try {
        const cached = JSON.parse(window.localStorage.getItem(cacheKey(currentUserId)) || 'null') as {
          boards: Board[];
          manualEvents: Array<CalendarEvent & { kind: 'manual'; boardName: string | null }>;
          dueEvents: Array<{ id: string; title: string; due_at: string; boardId: string; boardName: string; kind: 'task' }>;
        } | null;
        if (!cached) return false;
        const cachedEvents = [...(cached.manualEvents ?? [])];
        for (const action of readQueue(currentUserId)) {
          if (action.operation === 'delete') {
            const index = cachedEvents.findIndex(event => event.id === action.id);
            if (index >= 0) cachedEvents.splice(index, 1);
          } else if (action.operation === 'create') {
            if (!cachedEvents.some(event => event.id === action.id)) cachedEvents.push({
              id: action.id, ...action.payload, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
              kind: 'manual', boardName: action.payload.board_id ? cached.boards.find(board => board.id === action.payload.board_id)?.name ?? 'Board' : null,
            });
          } else {
            const index = cachedEvents.findIndex(event => event.id === action.id);
            if (index >= 0) cachedEvents[index] = { ...cachedEvents[index], ...action.payload, kind: 'manual', boardName: action.payload.board_id ? cached.boards.find(board => board.id === action.payload.board_id)?.name ?? 'Board' : null };
          }
        }
        setBoards(cached.boards ?? []);
        setManualEvents(cachedEvents);
        setDueEvents(cached.dueEvents ?? []);
        return true;
      } catch { return false; }
    };
    if (!navigator.onLine) {
      const restored = applyCache();
      setNotice(restored ? 'Offline-Modus: Der zuletzt synchronisierte Kalender wird angezeigt.' : 'Offline sind noch keine Kalenderdaten gespeichert. Öffne den Kalender einmal mit Internetverbindung.');
      setLoading(false);
      return;
    }
    const [{ data: boardData, error: boardError }, { data: eventData, error: eventError }] = await Promise.all([
      supabase.from('boards').select('*').order('updated_at', { ascending: false }),
      supabase.from('calendar_events').select('*').order('starts_at', { ascending: true }),
    ]);
    if (boardError || eventError) {
      const restored = applyCache();
      setNotice(restored ? 'Verbindung fehlgeschlagen. Der zuletzt gespeicherte Kalender wird angezeigt.' : (boardError?.message ?? eventError?.message ?? 'Kalender konnte nicht geladen werden.'));
      setLoading(false);
      return;
    }
    const nextBoards = (boardData ?? []) as Board[];
    const boardMap = new Map(nextBoards.map(board => [board.id, board.name]));
    const nextManualEvents = ((eventData ?? []) as CalendarEvent[]).map(event => ({ ...event, kind: 'manual' as const, boardName: event.board_id ? boardMap.get(event.board_id) ?? 'Board' : null }));
    let nextDueEvents: Array<{ id: string; title: string; due_at: string; boardId: string; boardName: string; kind: 'task' }> = [];
    const boardIds = nextBoards.map(board => board.id);
    if (boardIds.length) {
      const { data: listData, error: listError } = await supabase.from('lists').select('id,board_id').in('board_id', boardIds);
      if (listError) {
        const restored = applyCache();
        setNotice(restored ? 'Verbindung fehlgeschlagen. Der zuletzt gespeicherte Kalender wird angezeigt.' : listError.message);
        setLoading(false);
        return;
      }
      const listRows = (listData ?? []) as Array<{ id: string; board_id: string }>;
      const listIds = listRows.map(list => list.id);
      if (listIds.length) {
        const { data: cardData, error: cardError } = await supabase.from('cards').select('id,title,due_at,list_id').not('due_at', 'is', null).in('list_id', listIds);
        if (cardError) {
          const restored = applyCache();
          setNotice(restored ? 'Verbindung fehlgeschlagen. Der zuletzt gespeicherte Kalender wird angezeigt.' : cardError.message);
          setLoading(false);
          return;
        }
        const listBoard = new Map(listRows.map(list => [list.id, list.board_id]));
        nextDueEvents = ((cardData ?? []) as Array<{ id: string; title: string; due_at: string; list_id: string }>)
          .map(card => {
            const boardId = listBoard.get(card.list_id) ?? '';
            return { id: card.id, title: card.title, due_at: card.due_at, boardId, boardName: boardMap.get(boardId) ?? 'Board', kind: 'task' as const };
          }).filter(item => item.boardId);
      }
    }
    setBoards(nextBoards);
    const pending = currentUserId ? readQueue(currentUserId) : [];
    const mergedManual = [...nextManualEvents];
    for (const action of pending) {
      if (action.operation === 'delete') {
        const index = mergedManual.findIndex(event => event.id === action.id);
        if (index >= 0) mergedManual.splice(index, 1);
      } else if (action.operation === 'create') {
        mergedManual.push({ id: action.id, ...action.payload, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), kind: 'manual', boardName: action.payload.board_id ? boardMap.get(action.payload.board_id) ?? 'Board' : null });
      } else {
        const index = mergedManual.findIndex(event => event.id === action.id);
        if (index >= 0) mergedManual[index] = { ...mergedManual[index], ...action.payload, kind: 'manual', boardName: action.payload.board_id ? boardMap.get(action.payload.board_id) ?? 'Board' : null };
      }
    }
    setManualEvents(mergedManual);
    setDueEvents(nextDueEvents);
    if (currentUserId) {
      try { window.localStorage.setItem(cacheKey(currentUserId), JSON.stringify({ boards: nextBoards, manualEvents: mergedManual, dueEvents: nextDueEvents })); } catch {}
    }
    setLoading(false);
  }

  useEffect(() => {
    void load();
    const handleOnline = () => { if (userId) void syncPendingCalendar(userId).then(() => load()); };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [userId]);

  const boardEvents = useMemo<BoardEvent[]>(() => boards.filter(board => board.scheduled_date).map(board => ({
    id: `board-${board.id}`,
    boardId: board.id,
    title: board.name,
    date: board.scheduled_date!,
    kind: 'board' as const,
  })), [boards]);

  const items = useMemo<CalendarItem[]>(() => [
    ...boardEvents,
    ...manualEvents,
    ...dueEvents.map(event => ({
      id: `task-${event.id}`,
      title: event.title,
      date: event.due_at,
      boardId: event.boardId,
      kind: 'event' as const,
      boardName: event.boardName,
    })),
  ], [boardEvents, manualEvents, dueEvents]);
  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, i) => {
      const n = i - offset + 1;
      return n < 1 || n > count ? null : new Date(month.getFullYear(), month.getMonth(), n);
    });
  }, [month]);

  const monthItems = items.filter(item => {
    const start = item.kind === 'board' || item.kind === 'event' ? new Date(item.date) : new Date(item.starts_at);
    const end = item.kind === 'manual' && item.ends_at ? new Date(item.ends_at) : start;
    const monthStart = new Date(month.getFullYear(), month.getMonth(), 1);
    const monthEnd = new Date(month.getFullYear(), month.getMonth() + 1, 0, 23, 59, 59, 999);
    return start <= monthEnd && end >= monthStart;
  });

  function eventFor(day: Date) {
    const key = localDateValue(day);
    return monthItems.filter(item => {
      if (item.kind === 'board' || item.kind === 'event') return localDateValue(new Date(item.date)) === key;
      const start = localDateValue(new Date(item.starts_at));
      const end = item.ends_at ? localDateValue(new Date(item.ends_at)) : start;
      return key >= start && key <= end;
    });
  }

  function openCreate(prefillDate = localDateValue(new Date())) {
    setEditing(null);
    setTitle('');
    setDescription('');
    setDate(prefillDate);
    setEndDate('');
    setStartTime('09:00');
    setEndTime('10:00');
    setAllDay(false);
    setBoardId('');
    setFormOpen(true);
  }

  function openEdit(event: CalendarEvent) {
    setEditing(event);
    setTitle(event.title);
    setDescription(event.description ?? '');
    const startDate = localDateValue(new Date(event.starts_at));
    const eventEndDate = event.ends_at ? localDateValue(new Date(event.ends_at)) : '';
    setDate(startDate);
    setEndDate(eventEndDate && eventEndDate !== startDate ? eventEndDate : '');
    setStartTime(new Date(event.starts_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }));
    setEndTime(event.ends_at ? new Date(event.ends_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : '');
    setAllDay(event.all_day);
    setBoardId(event.board_id ?? '');
    setFormOpen(true);
  }

  async function saveEvent() {
    if (!supabase || !userId || !title.trim() || !date || saving) return;
    setSaving(true);
    setNotice('');
    const effectiveEndDate = endDate || date;
    const startsAt = allDay ? new Date(`${date}T00:00:00`) : new Date(`${date}T${startTime || '09:00'}`);
    const endsAt = allDay
      ? (endDate ? new Date(`${effectiveEndDate}T23:59:59`) : null)
      : (endTime ? new Date(`${effectiveEndDate}T${endTime}`) : null);
    if (effectiveEndDate < date || (endsAt && endsAt < startsAt)) {
      setNotice('Das Enddatum bzw. die Endzeit darf nicht vor dem Beginn liegen.');
      setSaving(false);
      return;
    }
    const payload = {
      title: title.trim(),
      description: description.trim() || null,
      starts_at: startsAt.toISOString(),
      ends_at: endsAt?.toISOString() ?? null,
      all_day: allDay,
      board_id: boardId || null,
    };
    if (!navigator.onLine) {
      const queue = readQueue(userId);
      const eventId = editing?.id ?? crypto.randomUUID();
      const action: PendingCalendarAction = editing
        ? { operation: 'update', id: eventId, user_id: userId, base_updated_at: queue.find((item): item is Extract<PendingCalendarAction, { operation: 'update' }> => item.id === eventId && item.operation === 'update')?.base_updated_at ?? editing.updated_at, payload: { ...payload, updated_at: new Date().toISOString() } }
        : { operation: 'create', id: eventId, user_id: userId, payload: { ...payload, created_by: userId } as Omit<CalendarEvent, 'id' | 'created_at' | 'updated_at'> };
      const previous = queue.find(item => item.id === eventId);
      const nextAction: PendingCalendarAction = previous?.operation === 'create' && action.operation === 'update'
        ? { ...previous, payload: { ...previous.payload, ...action.payload } }
        : action;
      const nextQueue = [...queue.filter(item => item.id !== eventId), nextAction];
      if (!writeQueue(userId, nextQueue)) {
        setNotice('Lokaler Speicher ist voll. Der Termin konnte nicht offline vorgemerkt werden.');
        setSaving(false);
        return;
      }
      const optimistic: CalendarEvent = { id: eventId, ...payload, created_by: userId, created_at: editing?.created_at ?? new Date().toISOString(), updated_at: new Date().toISOString() };
      const nextEvents = editing
        ? manualEvents.map(event => event.id === eventId ? { ...optimistic, kind: 'manual' as const, boardName: boardId ? boards.find(board => board.id === boardId)?.name ?? 'Board' : null } : event)
        : [...manualEvents, { ...optimistic, kind: 'manual' as const, boardName: boardId ? boards.find(board => board.id === boardId)?.name ?? 'Board' : null }];
      setManualEvents(nextEvents);
      cacheCalendar(nextEvents);
      setFormOpen(false);
      setNotice('Termin lokal gespeichert. Er wird automatisch synchronisiert, sobald die Verbindung wieder besteht.');
      setSaving(false);
      return;
    }
    const result = editing
      ? await supabase.from('calendar_events').update({ ...payload, updated_at: new Date().toISOString() }).eq('id', editing.id).select().single()
      : await supabase.from('calendar_events').insert({ ...payload, created_by: userId }).select().single();
    if (result.error || !result.data) {
      if (/fetch|network|offline|failed to fetch/i.test(result.error?.message ?? '')) {
        const queue = readQueue(userId);
        const eventId = editing?.id ?? crypto.randomUUID();
        const action: PendingCalendarAction = editing
          ? { operation: 'update', id: eventId, user_id: userId, base_updated_at: queue.find((item): item is Extract<PendingCalendarAction, { operation: 'update' }> => item.id === eventId && item.operation === 'update')?.base_updated_at ?? editing.updated_at, payload: { ...payload, updated_at: new Date().toISOString() } }
          : { operation: 'create', id: eventId, user_id: userId, payload: { ...payload, created_by: userId } as Omit<CalendarEvent, 'id' | 'created_at' | 'updated_at'> };
        const previous = queue.find(item => item.id === eventId);
        const nextAction: PendingCalendarAction = previous?.operation === 'create' && action.operation === 'update'
          ? { ...previous, payload: { ...previous.payload, ...action.payload } }
          : action;
        if (writeQueue(userId, [...queue.filter(item => item.id !== eventId), nextAction])) {
          const optimistic: CalendarEvent = { id: eventId, ...payload, created_by: userId, created_at: editing?.created_at ?? new Date().toISOString(), updated_at: new Date().toISOString() };
          const nextEvents = editing
            ? manualEvents.map(event => event.id === eventId ? { ...optimistic, kind: 'manual' as const, boardName: boardId ? boards.find(board => board.id === boardId)?.name ?? 'Board' : null } : event)
            : [...manualEvents, { ...optimistic, kind: 'manual' as const, boardName: boardId ? boards.find(board => board.id === boardId)?.name ?? 'Board' : null }];
          setManualEvents(nextEvents); cacheCalendar(nextEvents); setFormOpen(false);
          setNotice('Verbindung unterbrochen. Termin lokal vorgemerkt und wird später synchronisiert.');
          setSaving(false); return;
        }
      }
      setNotice(result.error?.message ?? 'Termin konnte nicht gespeichert werden.');
      setSaving(false);
      return;
    }
    setFormOpen(false);
    setSaving(false);
    await load();
  }

  async function deleteEvent() {
    if (!supabase || !editing || !window.confirm(`Termin „${editing.title}“ wirklich löschen?`)) return;
    if (!userId) return;
    const queue = readQueue(userId);
    const previous = queue.find(item => item.id === editing.id);
    const nextQueue = previous?.operation === 'create'
      ? queue.filter(item => item.id !== editing.id)
      : [...queue.filter(item => item.id !== editing.id), { operation: 'delete' as const, id: editing.id, user_id: userId }];
    if (!navigator.onLine) {
      if (!writeQueue(userId, nextQueue)) return setNotice('Lokaler Speicher ist voll. Termin konnte nicht zur Löschung vorgemerkt werden.');
      const nextEvents = manualEvents.filter(event => event.id !== editing.id);
      setManualEvents(nextEvents); cacheCalendar(nextEvents); setFormOpen(false); setEditing(null);
      setNotice('Termin lokal gelöscht. Die Löschung wird bei der nächsten Verbindung synchronisiert.');
      return;
    }
    const { error } = await supabase.from('calendar_events').delete().eq('id', editing.id);
    if (error && /fetch|network|offline|failed to fetch/i.test(error.message)) {
      if (!writeQueue(userId, nextQueue)) return setNotice('Lokaler Speicher ist voll. Termin konnte nicht zur Löschung vorgemerkt werden.');
      const nextEvents = manualEvents.filter(event => event.id !== editing.id);
      setManualEvents(nextEvents); cacheCalendar(nextEvents); setFormOpen(false); setEditing(null);
      setNotice('Verbindung unterbrochen. Löschung lokal vorgemerkt und wird später synchronisiert.');
    } else if (error) setNotice(error.message);
    else { setFormOpen(false); setEditing(null); await load(); }
  }

  return <WorkspaceModulePage title="Kalender" eyebrow="Planung" active="Kalender" description="Boards, Fälligkeiten und eigene Termine in einer gemeinsamen Kalenderansicht.">
    <section className="module-grid">
      <article className="module-card module-card-wide">
        <div className="module-toolbar">
          <strong>{month.toLocaleDateString('de-DE', { month: 'long', year: 'numeric' })}</strong>
          <div className="calendar-toolbar-actions">
            <button className="ghost" onClick={() => openCreate()}>＋ Termin</button>
            <button className="ghost" onClick={() => setMonth(new Date())}>Heute</button>
            <button className="ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>‹</button>
            <button className="ghost" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>›</button>
            <button className="ghost" onClick={() => void load()}>Aktualisieren</button>
          </div>
        </div>
        <div className="calendar-grid">
          {['Mo','Di','Mi','Do','Fr','Sa','So'].map(d => <strong key={d}>{d}</strong>)}
          {days.map((day, i) => <div className={`calendar-day ${day && day.toDateString() === new Date().toDateString() ? 'today' : ''}`} key={i} onClick={() => day && openCreate(localDateValue(day))}>
            {day && <>
              <button className="calendar-day-number" onClick={event => { event.stopPropagation(); openCreate(localDateValue(day)); }} aria-label={`Termin am ${day.toLocaleDateString('de-DE')}`}>{day.getDate()}</button>
              {eventFor(day).slice(0, 5).map(item => item.kind === 'board'
                ? <a className="calendar-event calendar-event-board" key={item.id} href={`/?board=${item.boardId}`} onClick={event => event.stopPropagation()} title={`Board-Datum: ${item.title}`}><b>{item.title}</b><small>Board-Datum</small></a>
                : item.kind === 'event'
                  ? <a className="calendar-event calendar-event-board" key={item.id} href={`/?board=${item.boardId}`} onClick={event => event.stopPropagation()} title={`Aufgabe: ${item.title} · ${item.boardName}`}><b>{item.title}</b><small>Aufgabe · {item.boardName}</small></a>
                  : <button className="calendar-event" key={item.id} onClick={event => { event.stopPropagation(); openEdit(item); }} title="Termin bearbeiten"><b>{item.title}</b><small>{item.all_day ? 'Ganztägig' : new Date(item.starts_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}{item.boardName ? ` · ${item.boardName}` : ''}</small></button>
              )}
            </>}
          </div>)}
        </div>
        {loading && <p className="muted">Kalender wird geladen …</p>}
        {notice && <div className="notice">{notice}<button onClick={() => setNotice('')}>×</button></div>}
      </article>
    </section>
    {syncConflict && <div className="board-create-overlay" role="dialog" aria-modal="true" aria-labelledby="calendar-conflict-title">
      <div className="board-create-dialog">
        <header><div><p className="eyebrow">Offline-Synchronisierung</p><h2 id="calendar-conflict-title">Kalender-Konflikt</h2><p>Der Termin wurde auf einem anderen Gerät geändert. Welche Version soll gelten?</p></div></header>
        <div className="board-create-fields">
          <section><strong>Deine Offline-Version</strong><p>{syncConflict.local.title ?? 'Ohne Titel'}</p><p className="muted">{syncConflict.local.starts_at ? new Date(syncConflict.local.starts_at).toLocaleString('de-DE') : 'Kein Startzeitpunkt'}</p><p>{syncConflict.local.description || 'Keine Beschreibung'}</p></section>
          <section><strong>Server-Version</strong>{syncConflict.server ? <><p>{syncConflict.server.title}</p><p className="muted">{new Date(syncConflict.server.starts_at).toLocaleString('de-DE')}</p><p>{syncConflict.server.description || 'Keine Beschreibung'}</p></> : <p>Der Termin wurde auf dem Server gelöscht.</p>}</section>
        </div>
        <footer><div></div><div><button className="ghost" onClick={() => void resolveCalendarConflict('server')}>Server-Version übernehmen</button><button className="primary" onClick={() => void resolveCalendarConflict('local')} disabled={!syncConflict.server}>Meine Offline-Version behalten</button></div></footer>
      </div>
    </div>}
    {formOpen && <div className="board-create-overlay" role="dialog" aria-modal="true" aria-labelledby="calendar-event-title">
      <div className="board-create-dialog calendar-event-dialog">
        <header><div><p className="eyebrow">Kalender</p><h2 id="calendar-event-title">{editing ? 'Termin bearbeiten' : 'Termin anlegen'}</h2><p>Lege einen eigenen Termin an oder ordne ihn optional einem Board zu.</p></div><button className="modal-close" onClick={() => setFormOpen(false)} aria-label="Schließen">×</button></header>
        <div className="board-create-fields">
          <label>Titel<input value={title} onChange={e => setTitle(e.target.value)} placeholder="z. B. Kundentermin" autoFocus /></label>
          <label>Beschreibung<textarea value={description} onChange={e => setDescription(e.target.value)} rows={3} placeholder="Optionale Beschreibung" /></label>
          <div className="calendar-event-fields">
            <label>Startdatum<input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
            <label>Enddatum <span className="muted">(optional)</span><input type="date" value={endDate} min={date} onChange={e => setEndDate(e.target.value)} /></label>
          </div>
          <div className="calendar-event-fields">
            <label className="calendar-event-check"><span>Ganztägig</span><input type="checkbox" checked={allDay} onChange={e => setAllDay(e.target.checked)} /></label>
            {!allDay && <label>Beginn<input type="time" value={startTime} onChange={e => setStartTime(e.target.value)} /></label>}
            {!allDay && <label>Ende<input type="time" value={endTime} onChange={e => setEndTime(e.target.value)} /></label>}
          </div>
          <label>Board (optional)<select value={boardId} onChange={e => setBoardId(e.target.value)}><option value="">Keinem Board zugeordnet</option>{boards.map(board => <option key={board.id} value={board.id}>{board.name}</option>)}</select></label>
        </div>
        <footer><div>{editing && <button className="danger" onClick={() => void deleteEvent()}>Termin löschen</button>}</div><div><button className="ghost" onClick={() => setFormOpen(false)}>Abbrechen</button><button className="primary" onClick={() => void saveEvent()} disabled={saving || !title.trim() || !date}>{saving ? 'Speichern …' : editing ? 'Änderungen speichern' : 'Termin anlegen'}</button></div></footer>
      </div>
    </div>}
  </WorkspaceModulePage>;
}
