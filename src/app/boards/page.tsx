'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import BoardCardChecklist from '@/components/BoardCardChecklist';
import CardModal from '@/components/CardModal';
import { removeOfflineAttachmentsForBoard, syncOfflineAttachments } from '@/lib/offline-attachments';
import './boards.css';
import '../workspace.css';
import { supabase, supabaseConfigured } from '@/lib/supabase-browser';
import type { Board, BoardRole, Card, List } from '@/lib/types';

type Profile = { id: string; full_name: string | null; avatar_url: string | null; email?: string | null };
type TeamOption = Profile & { currentRole?: BoardRole };
type BoardMemberRow = { user_id: string; role: BoardRole };

type CachedBoardSnapshot = {
  lists: List[];
  cards: Card[];
  profiles: Profile[];
  role: BoardRole | null;
};

type PendingBoardUpdate = { id: string; name: string; description: string | null; updated_at: string; base_updated_at?: string };
type PendingBoardDelete = { id: string; updated_at: string };
type PendingBoardCreate = {
  board: Board;
  members: Array<{ board_id: string; user_id: string; role: BoardRole }>;
  lists: List[];
};

type PendingListChange = { operation: 'create' | 'update' | 'delete'; id: string; board_id: string; name: string; position?: number; created_at?: string; updated_at: string; base_updated_at?: string };
type PendingComment = { id: string; card_id: string; author_id: string; body: string; created_at: string };
type PendingChecklistAction = { operation: 'create' | 'update' | 'delete'; id: string; card_id: string; title?: string; completed?: boolean; position?: number; created_by?: string; updated_at?: string };

type SyncConflict = { kind: 'card' | 'list' | 'board'; id: string; local: Record<string, unknown>; server: Record<string, unknown> | null };

type PendingCardCreate = {
  id: string;
  operation?: 'create' | 'update';
  list_id?: string;
  title?: string;
  description?: string | null;
  position?: number;
  priority?: Card['priority'];
  assignee_id?: string | null;
  due_at?: string | null;
  created_by?: string | null;
  updated_at?: string;
  assignee_ids?: string[];
  base_updated_at?: string;
};

function readEssentiaCache<T>(key: string): T | null {
  try {
    const value = window.localStorage.getItem(key);
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
}

function writeEssentiaCache(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage can be disabled or full; online use must continue unaffected.
  }
}

const boardsCacheKey = (userId: string) => `essentia.offline.${userId}.boards`;
const boardSnapshotCacheKey = (userId: string, boardId: string) =>
  `essentia.offline.${userId}.board.${boardId}`;
const pendingCardsKey = (userId: string) => `essentia.offline.${userId}.pending-card-creates`;
const pendingListsKey = (userId: string) => `essentia.offline.${userId}.pending-lists`;
const pendingBoardsKey = (userId: string) => `essentia.offline.${userId}.pending-board-updates`;
const pendingBoardCreatesKey = (userId: string) => `essentia.offline.${userId}.pending-board-creates`;
const pendingBoardDeletesKey = (userId: string) => `essentia.offline.${userId}.pending-board-deletes`;

function applyPendingCardChanges(cards: Card[], userId: string): Card[] {
  const queue = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
  let result = [...cards];
  for (const item of queue) {
    if (item.operation === 'update') {
      const { operation: _operation, assignee_ids: _assignees, ...changes } = item;
      result = result.map((card) => card.id === item.id ? { ...card, ...changes } as Card : card);
    } else if (!result.some((card) => card.id === item.id) && item.list_id && item.title) {
      const now = new Date().toISOString();
      result.push({
        id: item.id,
        list_id: item.list_id,
        title: item.title,
        description: item.description ?? null,
        position: item.position ?? 0,
        priority: item.priority ?? 'normal',
        assignee_id: item.assignee_id ?? null,
        due_at: item.due_at ?? null,
        created_by: item.created_by ?? null,
        created_at: now,
        updated_at: item.updated_at ?? now,
      });
    }
  }
  return result;
}

const roleLabels: Record<BoardRole, string> = {
  owner: 'Eigentümer',
  admin: 'Administrator',
  member: 'Mitglied',
  viewer: 'Betrachter',
};

const editableRoles: BoardRole[] = ['owner', 'admin', 'member'];

export default function BoardsPage() {
  const [boards, setBoards] = useState<Board[]>([]);
  const [lists, setLists] = useState<List[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [teamOptions, setTeamOptions] = useState<TeamOption[]>([]);
  const [selectedBoardId, setSelectedBoardId] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string | null>(null);
  const [activeRole, setActiveRole] = useState<BoardRole | null>(null);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(true);
  const [pendingCardCount, setPendingCardCount] = useState(0);
  const [pendingListCount, setPendingListCount] = useState(0);
  const [pendingChecklistCount, setPendingChecklistCount] = useState(0);
  const [pendingCommentCount, setPendingCommentCount] = useState(0);
  const [notice, setNotice] = useState('');
  const [syncConflict, setSyncConflict] = useState<SyncConflict | null>(null);
  const [conflictRevision, setConflictRevision] = useState(0);
  const [duplicateNameMessage, setDuplicateNameMessage] = useState('');
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [showBoardSettings, setShowBoardSettings] = useState(false);
  const [newBoardName, setNewBoardName] = useState('');
  const [newBoardDescription, setNewBoardDescription] = useState('');
  const [selectedMembers, setSelectedMembers] = useState<Record<string, BoardRole>>({});
  const [creating, setCreating] = useState(false);
  const [draggingCardId, setDraggingCardId] = useState<string | null>(null);
  const [savingBoard, setSavingBoard] = useState(false);
  const [boardNameDraft, setBoardNameDraft] = useState('');
  const [boardDescriptionDraft, setBoardDescriptionDraft] = useState('');

  const activeBoard = boards.find((board) => board.id === selectedBoardId) ?? boards[0] ?? null;
  const activeLists = useMemo(
    () => lists.filter((list) => list.board_id === activeBoard?.id).sort((a, b) => a.position - b.position),
    [lists, activeBoard?.id],
  );
  const activeCards = useMemo(
    () => cards.filter((card) => activeLists.some((list) => list.id === card.list_id)).sort((a, b) => a.position - b.position),
    [cards, activeLists],
  );
  const canEdit = activeRole ? editableRoles.includes(activeRole) : false;
  const canManageBoard = activeRole === 'owner' || activeRole === 'admin';

  async function loadBoards() {
    const client = supabase;
    if (!client) {
      setLoading(false);
      return;
    }
    setLoading(true);
    const { data: session } = await client.auth.getSession();
    const user = session.session?.user;
    setUserId(user?.id ?? null);
    setUserEmail(user?.email ?? null);
    if (!user) {
      setLoading(false);
      return;
    }
    const { data, error } = await client.from('boards').select('*').order('updated_at', { ascending: false });
    let nextBoards = (data ?? null) as Board[] | null;
    if (!error && data) {
      writeEssentiaCache(boardsCacheKey(user.id), nextBoards);
    } else {
      nextBoards = readEssentiaCache<Board[]>(boardsCacheKey(user.id));
      if (nextBoards) setNotice('Offline-Modus: Es werden die zuletzt synchronisierten Boards angezeigt.');
      else setNotice(error?.message ?? 'Boards konnten nicht geladen werden.');
    }
    const visibleBoards = nextBoards ?? [];
    setBoards(visibleBoards);
    const requestedBoard = new URLSearchParams(window.location.search).get('board');
    let storedBoard: string | null = null;
    try { storedBoard = window.localStorage.getItem(`essentia.activeBoard.${user.id}`); } catch {}
    const restoredBoard = requestedBoard && visibleBoards.some((board) => board.id === requestedBoard)
      ? requestedBoard
      : storedBoard && visibleBoards.some((board) => board.id === storedBoard)
        ? storedBoard
        : visibleBoards[0]?.id ?? null;
    setSelectedBoardId(restoredBoard);
    if (restoredBoard && requestedBoard !== restoredBoard) {
      const url = new URL(window.location.href);
      url.searchParams.set('board', restoredBoard);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setLoading(false);
  }

  async function loadBoard(boardId: string) {
    const client = supabase;
    if (!client || !userId) return;
    const [{ data: snapshotData, error: snapshotError }, { data: memberData, error: memberError }] = await Promise.all([
      client.rpc('get_board_snapshot', { p_board_id: boardId }),
      client.from('board_members').select('user_id,role').eq('board_id', boardId).eq('user_id', userId).maybeSingle(),
    ]);
    const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, boardId));
    if (snapshotError) {
      if (!cached) {
        setNotice(snapshotError.message);
        return;
      }
      setNotice('Offline-Modus: Dieses Board zeigt den zuletzt synchronisierten Stand. Änderungen sind derzeit noch nicht offline speicherbar.');
      setLists(cached.lists);
      setCards(applyPendingCardChanges(cached.cards, userId));
      setProfiles(cached.profiles);
      setActiveRole(cached.role);
      return;
    }
    if (memberError && !cached) setNotice(memberError.message);
    const snapshot = snapshotData as { lists?: List[]; cards?: Card[]; profiles?: Profile[] } | null;
    const nextSnapshot: CachedBoardSnapshot = {
      lists: snapshot?.lists ?? [],
      cards: snapshot?.cards ?? [],
      profiles: snapshot?.profiles ?? [],
      role: (memberData as BoardMemberRow | null)?.role ?? cached?.role ?? null,
    };
    writeEssentiaCache(boardSnapshotCacheKey(userId, boardId), nextSnapshot);
    setLists(nextSnapshot.lists);
    setCards(applyPendingCardChanges(nextSnapshot.cards, userId));
    setProfiles(nextSnapshot.profiles);
    setActiveRole(nextSnapshot.role);
  }

  async function loadTeamOptions() {
    const client = supabase;
    if (!client || !userId) return;
    const { data: memberRows, error: memberError } = await client
      .from('board_members')
      .select('user_id,role,board_id')
      .neq('user_id', userId);
    if (memberError) {
      setNotice(memberError.message);
      return;
    }
    const roleMap = new Map<string, BoardRole>();
    for (const row of memberRows ?? []) if (!roleMap.has(row.user_id)) roleMap.set(row.user_id, row.role as BoardRole);
    const ids = [...roleMap.keys()];
    if (!ids.length) {
      setTeamOptions([]);
      return;
    }
    const { data: profileRows, error: profileError } = await client
      .from('profiles')
      .select('id,full_name,avatar_url')
      .in('id', ids)
      .order('full_name');
    if (profileError) {
      setNotice(profileError.message);
      return;
    }
    setTeamOptions((profileRows ?? []).map((profile) => ({ ...(profile as Profile), currentRole: roleMap.get(profile.id) })));
  }

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    const client = supabase;
    if (!client || !userId) return;
    const syncAttachments = () => {
      void syncOfflineAttachments(client, userId).then(({ synced, error }) => {
        if (error) setNotice(error);
        else if (synced) { setNotice(`${synced} Dateianhang/Dateianhänge wurden nachträglich hochgeladen.`); window.dispatchEvent(new CustomEvent('essentia:attachments-synced')); }
      }).catch((error: unknown) => setNotice(error instanceof Error ? error.message : 'Datei-Synchronisierung fehlgeschlagen.'));
    };
    window.addEventListener('online', syncAttachments);
    if (navigator.onLine) syncAttachments();
    return () => window.removeEventListener('online', syncAttachments);
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setPendingListCount(0);
      return;
    }
    const queued = readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? [];
    setPendingListCount(queued.length);
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setPendingCardCount(0);
      return;
    }
    const queued = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
    setPendingCardCount(queued.length);
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setPendingChecklistCount(0);
      return;
    }
    const key = `essentia.offline.${userId}.pending-checklist`;
    const queued = readEssentiaCache<PendingChecklistAction[]>(key) ?? [];
    setPendingChecklistCount(queued.length);
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      setPendingCommentCount(0);
      return;
    }
    const queued = readEssentiaCache<PendingComment[]>(`essentia.offline.${userId}.pending-comments`) ?? [];
    setPendingCommentCount(queued.length);
  }, [userId]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase) return;
    let cancelled = false;
    const syncBoardCreates = async () => {
      const key = pendingBoardCreatesKey(userId);
      const queue = readEssentiaCache<PendingBoardCreate[]>(key) ?? [];
      if (!queue.length) return;
      const remaining: PendingBoardCreate[] = [];
      for (let index = 0; index < queue.length; index++) {
        if (cancelled) return;
        const item = queue[index];
        const boardResult = await supabase!.from('boards').upsert(item.board, { onConflict: 'id' });
        if (boardResult.error) { remaining.push(...queue.slice(index)); break; }
        const memberResult = await supabase!.from('board_members').upsert(item.members, { onConflict: 'board_id,user_id' });
        if (memberResult.error) { remaining.push(...queue.slice(index)); break; }
        const listResult = await supabase!.from('lists').upsert(item.lists, { onConflict: 'id' });
        if (listResult.error) { remaining.push(...queue.slice(index)); break; }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      if (remaining.length < queue.length) {
        setNotice(remaining.length ? 'Ein Teil der offline erstellten Boards wurde synchronisiert.' : 'Offline erstellte Boards wurden synchronisiert.');
        void loadBoards();
        if (selectedBoardId) void loadBoard(selectedBoardId);
      }
    };
    void syncBoardCreates();
    return () => { cancelled = true; };
  }, [isOnline, userId, selectedBoardId]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase) return;
    let cancelled = false;
    const syncBoardDeletes = async () => {
      const key = pendingBoardDeletesKey(userId);
      const queue = readEssentiaCache<PendingBoardDelete[]>(key) ?? [];
      if (!queue.length) return;
      const remaining: PendingBoardDelete[] = [];
      for (let index = 0; index < queue.length; index++) {
        if (cancelled) return;
        const { error } = await supabase!.from('boards').delete().eq('id', queue[index].id);
        if (error) { remaining.push(...queue.slice(index)); break; }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      if (remaining.length < queue.length) setNotice(remaining.length
        ? 'Ein Teil der offline vorgemerkten Board-Löschungen wurde synchronisiert.'
        : 'Offline vorgemerkte Board-Löschungen wurden synchronisiert.');
    };
    void syncBoardDeletes();
    return () => { cancelled = true; };
  }, [isOnline, userId]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase) return;
    let cancelled = false;
    const syncBoardUpdates = async () => {
      const key = pendingBoardsKey(userId);
      const queue = readEssentiaCache<PendingBoardUpdate[]>(key) ?? [];
      if (!queue.length) return;
      const remaining: PendingBoardUpdate[] = [];
      for (let index = 0; index < queue.length; index++) {
        if (cancelled) return;
        const item = queue[index];
        if (item.base_updated_at) {
          const { data: current, error: readError } = await supabase!.from('boards').select('*').eq('id', item.id).maybeSingle();
          if (readError) { remaining.push(...queue.slice(index)); setNotice(`Synchronisierung angehalten: Board konnte nicht auf Konflikte geprüft werden. ${readError.message}`); break; }
          if (!current || current.updated_at !== item.base_updated_at) {
            remaining.push(...queue.slice(index));
            setSyncConflict({ kind: 'board', id: item.id, local: { name: item.name, description: item.description }, server: current as unknown as Record<string, unknown> | null });
            setNotice('Eine Board-Änderung muss geklärt werden. Deine Offline-Version bleibt lokal gespeichert.');
            break;
          }
        }
        const { error } = await supabase!.from('boards').update({ name: item.name, description: item.description, updated_at: item.updated_at }).eq('id', item.id);
        if (error) { remaining.push(...queue.slice(index)); break; }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      if (remaining.length < queue.length) {
        setNotice(remaining.length ? 'Ein Teil der Board-Änderungen wurde synchronisiert.' : 'Board-Änderungen wurden synchronisiert.');
        void loadBoards();
      }
    };
    void syncBoardUpdates();
    return () => { cancelled = true; };
  }, [isOnline, userId, conflictRevision]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase) return;
    let cancelled = false;
    const syncLists = async () => {
      const key = pendingListsKey(userId);
      const queue = readEssentiaCache<PendingListChange[]>(key) ?? [];
      if (!queue.length) return;
      const remaining: PendingListChange[] = [];
      for (let index = 0; index < queue.length; index++) {
        if (cancelled) return;
        const item = queue[index];
        const { operation, ...values } = item;
        if (operation === 'update' && item.base_updated_at) {
          const { data: current, error: readError } = await supabase!.from('lists').select('*').eq('id', item.id).maybeSingle();
          if (readError) {
            remaining.push(...queue.slice(index));
            setNotice(`Synchronisierung angehalten: Listenänderung konnte nicht auf Konflikte geprüft werden. ${readError.message}`);
            break;
          }
          if (!current || current.updated_at !== item.base_updated_at) {
            remaining.push(...queue.slice(index));
            setSyncConflict({ kind: 'list', id: item.id, local: { name: item.name, updated_at: item.updated_at }, server: current as unknown as Record<string, unknown> | null });
            setNotice('Eine Listenänderung muss geklärt werden. Deine Offline-Version bleibt lokal gespeichert.');
            break;
          }
        }
        const result = operation === 'create'
          ? await supabase!.from('lists').upsert(values, { onConflict: 'id' })
          : operation === 'delete'
            ? await supabase!.from('lists').delete().eq('id', item.id)
            : await supabase!.from('lists').update({ name: item.name, updated_at: item.updated_at }).eq('id', item.id);
        if (result.error) { remaining.push(...queue.slice(index)); break; }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      setPendingListCount(remaining.length);
      if (remaining.length < queue.length) {
        setNotice(remaining.length ? 'Ein Teil der Listenänderungen wurde synchronisiert.' : 'Alle Listenänderungen wurden synchronisiert.');
        if (selectedBoardId) void loadBoard(selectedBoardId);
      }
    };
    void syncLists();
    return () => { cancelled = true; };
  }, [isOnline, userId, selectedBoardId, conflictRevision]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase) return;
    let cancelled = false;
    const syncComments = async () => {
      const key = `essentia.offline.${userId}.pending-comments`;
      const queue = readEssentiaCache<PendingComment[]>(key) ?? [];
      const remaining: PendingComment[] = [];
      for (let index = 0; index < queue.length; index++) {
        if (cancelled) return;
        const { error } = await supabase!.from('card_comments').upsert(queue[index], { onConflict: 'id' });
        if (error) {
          remaining.push(...queue.slice(index));
          break;
        }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      setPendingCommentCount(remaining.length);
      if (remaining.length < queue.length) setNotice(remaining.length
        ? 'Ein Teil der Kommentare wurde synchronisiert. Weitere Kommentare warten noch.'
        : 'Alle Kommentare wurden synchronisiert.');
    };
    void syncComments();
    return () => { cancelled = true; };
  }, [isOnline, userId]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase) return;
    let cancelled = false;
    const syncChecklist = async () => {
      const key = `essentia.offline.${userId}.pending-checklist`;
      const queue = readEssentiaCache<PendingChecklistAction[]>(key) ?? [];
      if (!queue.length) {
        setPendingChecklistCount(0);
        return;
      }
      const remaining: PendingChecklistAction[] = [];
      for (let index = 0; index < queue.length; index++) {
        if (cancelled) return;
        const action = queue[index];
        let error = null;
        if (action.operation === 'create') {
          const result = await supabase!.from('card_checklist_items').upsert({
            id: action.id, card_id: action.card_id, title: action.title,
            completed: action.completed, position: action.position, created_by: action.created_by,
          }, { onConflict: 'id' });
          error = result.error;
        } else if (action.operation === 'update') {
          const result = await supabase!.from('card_checklist_items')
            .update({ completed: action.completed, updated_at: action.updated_at }).eq('id', action.id);
          error = result.error;
        } else {
          const result = await supabase!.from('card_checklist_items').delete().eq('id', action.id);
          error = result.error;
        }
        if (error) {
          remaining.push(...queue.slice(index));
          break;
        }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      setPendingChecklistCount(remaining.length);
      if (remaining.length < queue.length) {
        setNotice(remaining.length
          ? 'Ein Teil der Checklistenänderungen wurde synchronisiert. Weitere Änderungen warten noch.'
          : 'Alle Checklistenänderungen wurden synchronisiert.');
        if (selectedBoardId) void loadBoard(selectedBoardId);
      }
    };
    void syncChecklist();
    return () => { cancelled = true; };
  }, [isOnline, userId, selectedBoardId]);

  useEffect(() => {
    if (!isOnline || !userId || !supabase || pendingCardCount === 0) return;
    let cancelled = false;
    async function syncPendingCards() {
      const key = pendingCardsKey(userId!);
      const queue = readEssentiaCache<PendingCardCreate[]>(key) ?? [];
      const remaining: PendingCardCreate[] = [];
      for (const item of queue) {
        if (cancelled) return;
        const { id, operation, assignee_ids, base_updated_at, ...values } = item;
        if (operation === 'update' && base_updated_at) {
          const { data: current, error: readError } = await supabase!.from('cards').select('*').eq('id', id).maybeSingle();
          if (readError) {
            remaining.push(item, ...queue.slice(queue.indexOf(item) + 1));
            setNotice(`Synchronisierung angehalten: Aufgabe konnte nicht auf Änderungen geprüft werden. ${readError.message}`);
            break;
          }
          if (!current || current.updated_at !== base_updated_at) {
            remaining.push(item, ...queue.slice(queue.indexOf(item) + 1));
            setSyncConflict({ kind: 'card', id, local: { ...values, ...(assignee_ids ? { assignee_ids } : {}) }, server: current as unknown as Record<string, unknown> | null });
            setNotice('Eine Aufgabenänderung muss geklärt werden. Deine Offline-Version bleibt lokal gespeichert.');
            break;
          }
        }
        const { error } = operation === 'update'
          ? await supabase!.from('cards').update(values).eq('id', id)
          : await supabase!.from('cards').upsert({ id, ...values }, { onConflict: 'id' });
        if (!error && assignee_ids) {
          const { error: clearError } = await supabase!.from('card_assignees').delete().eq('card_id', id);
          if (clearError) { remaining.push(item); remaining.push(...queue.slice(queue.indexOf(item) + 1)); break; }
          if (assignee_ids.length) {
            const { error: assignError } = await supabase!.from('card_assignees').insert(assignee_ids.map((user_id) => ({ card_id: id, user_id })));
            if (assignError) { remaining.push(item); remaining.push(...queue.slice(queue.indexOf(item) + 1)); break; }
          }
        }
        if (error) {
          remaining.push(item);
          remaining.push(...queue.slice(queue.indexOf(item) + 1));
          break;
        }
      }
      if (cancelled) return;
      writeEssentiaCache(key, remaining);
      setPendingCardCount(remaining.length);
      if (remaining.length < queue.length) {
        setNotice(remaining.length
          ? 'Ein Teil der offline erstellten Aufgaben wurde synchronisiert. Weitere Aufgaben warten noch auf die Verbindung.'
          : 'Alle offline erstellten Aufgaben wurden synchronisiert.');
        if (selectedBoardId) void loadBoard(selectedBoardId);
      }
    }
    void syncPendingCards();
    return () => { cancelled = true; };
  }, [isOnline, userId, pendingCardCount, selectedBoardId, conflictRevision]);

  useEffect(() => {
    void loadBoards();
    const client = supabase;
    if (!client) return;
    const { data } = client.auth.onAuthStateChange((_event, session) => {
      setUserId(session?.user?.id ?? null);
      setUserEmail(session?.user?.email ?? null);
      if (!session) {
        setBoards([]);
        setLists([]);
        setCards([]);
        setProfiles([]);
        setSelectedBoardId(null);
        setActiveRole(null);
      }
    });
    return () => data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (selectedBoardId) {
      try { if (userId) window.localStorage.setItem(`essentia.activeBoard.${userId}`, selectedBoardId); } catch {}
      const url = new URL(window.location.href);
      url.searchParams.set('board', selectedBoardId);
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      void loadBoard(selectedBoardId);
    }
    else {
      setLists([]);
      setCards([]);
      setProfiles([]);
      setActiveRole(null);
    }
  }, [selectedBoardId, userId]);

  useEffect(() => {
    if (userId) void loadTeamOptions();
  }, [userId, boards.length]);

  useEffect(() => {
    const client = supabase;
    if (!client || !activeBoard) return;
    const boardId = activeBoard.id;
    const channel = client
      .channel(`boards-workspace-${boardId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lists', filter: `board_id=eq.${boardId}` }, () => void loadBoard(boardId))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cards' }, () => void loadBoard(boardId))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'boards', filter: `id=eq.${boardId}` }, () => {
        void loadBoards();
        void loadBoard(boardId);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'board_members', filter: `board_id=eq.${boardId}` }, () => {
        void loadBoard(boardId);
        void loadTeamOptions();
      })
      .subscribe();
    return () => {
      void client.removeChannel(channel);
    };
  }, [activeBoard?.id, userId]);

  function openCreate() {
    setNewBoardName('');
    setNewBoardDescription('');
    setSelectedMembers({});
    setNotice('');
    setShowCreate(true);
  }

  function toggleMember(id: string) {
    setSelectedMembers((current) => {
      const next = { ...current };
      if (next[id]) delete next[id];
      else next[id] = 'member';
      return next;
    });
  }

  async function createBoard() {
    const client = supabase;
    if (!client || !userId || !newBoardName.trim() || creating) return;
    const normalizedName = newBoardName.trim().toLocaleLowerCase('de-DE');
    if (boards.some((board) => board.name.trim().toLocaleLowerCase('de-DE') === normalizedName)) {
      setDuplicateNameMessage(`Der Boardname „${newBoardName.trim()}“ ist bereits vorhanden. Bitte wähle einen anderen Namen.`);
      return;
    }
    setCreating(true);
    setNotice('');
    const now = new Date().toISOString();
    const boardId = crypto.randomUUID();
    const board: Board = {
      id: boardId,
      name: newBoardName.trim(),
      description: newBoardDescription.trim() || null,
      owner_id: userId,
      created_at: now,
      updated_at: now,
      scheduled_date: null,
    };
    const members = [
      { board_id: boardId, user_id: userId, role: 'owner' as BoardRole },
      ...Object.entries(selectedMembers)
        .filter(([id]) => id !== userId)
        .map(([id, role]) => ({ board_id: boardId, user_id: id, role })),
    ];
    const lists: List[] = ['Ideen', 'In Arbeit', 'Erledigt'].map((name, position) => ({
      id: crypto.randomUUID(), board_id: boardId, name, position, created_at: now, updated_at: now,
    }));

    if (!navigator.onLine) {
      const key = pendingBoardCreatesKey(userId);
      const queue = readEssentiaCache<PendingBoardCreate[]>(key) ?? [];
      writeEssentiaCache(key, [...queue, { board, members, lists }]);
      const nextBoards = [board, ...boards];
      setBoards(nextBoards);
      writeEssentiaCache(boardsCacheKey(userId), nextBoards);
      writeEssentiaCache(boardSnapshotCacheKey(userId, boardId), { lists, cards: [], profiles: [], role: 'owner' as BoardRole });
      setSelectedBoardId(boardId);
      setShowCreate(false);
      setCreating(false);
      setNotice('Board offline erstellt. Es wird automatisch mit Supabase synchronisiert, sobald die Verbindung zurückkehrt.');
      return;
    }

    const { data: createdBoard, error } = await client
      .from('boards')
      .insert({ name: board.name, description: board.description, owner_id: userId })
      .select()
      .single();
    if (error || !createdBoard) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error?.message ?? '')) {
        const key = pendingBoardCreatesKey(userId);
        const queue = readEssentiaCache<PendingBoardCreate[]>(key) ?? [];
        writeEssentiaCache(key, [...queue, { board, members, lists }]);
        const nextBoards = [board, ...boards];
        setBoards(nextBoards);
        writeEssentiaCache(boardsCacheKey(userId), nextBoards);
        writeEssentiaCache(boardSnapshotCacheKey(userId, boardId), { lists, cards: [], profiles: [], role: 'owner' as BoardRole });
        setSelectedBoardId(boardId);
        setShowCreate(false);
        setNotice('Verbindung unterbrochen. Board lokal erstellt und zur Synchronisierung vorgemerkt.');
      } else {
        setNotice(error?.message ?? 'Board konnte nicht erstellt werden.');
      }
      setCreating(false);
      return;
    }
    const memberResult = await client.from('board_members').insert(members.map((member) => ({ ...member, board_id: createdBoard.id })));
    if (memberResult.error) setNotice(`Board erstellt, aber Mitglieder konnten nicht vollständig hinzugefügt werden: ${memberResult.error.message}`);
    const defaultLists = ['Ideen', 'In Arbeit', 'Erledigt'];
    const { error: listError } = await client
      .from('lists')
      .insert(defaultLists.map((name, position) => ({ board_id: createdBoard.id, name, position })));
    if (listError) setNotice(`Board erstellt, aber Standardlisten konnten nicht angelegt werden: ${listError.message}`);
    await loadBoards();
    setSelectedBoardId(createdBoard.id);
    setShowCreate(false);
    setCreating(false);
  }

  async function addList() {
    const client = supabase;
    if (!client || !activeBoard || !canEdit || !userId) return;
    const name = window.prompt('Name der Liste', 'Neue Liste');
    if (!name?.trim()) return;
    const position = activeLists.length ? Math.max(...activeLists.map((list) => Number(list.position))) + 1 : 0;
    if (!navigator.onLine) {
      const now = new Date().toISOString();
      const localList: List = { id: crypto.randomUUID(), board_id: activeBoard.id, name: name.trim(), position, created_at: now, updated_at: now };
      const queue = readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? [];
      writeEssentiaCache(pendingListsKey(userId), [...queue, { operation: 'create', ...localList }]);
      setPendingListCount(queue.length + 1);
      setLists((current) => [...current, localList]);
      const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, activeBoard.id));
      if (cached) writeEssentiaCache(boardSnapshotCacheKey(userId, activeBoard.id), { ...cached, lists: [...cached.lists, localList] });
      setNotice('Liste offline gespeichert. Sie wird bei bestehender Verbindung synchronisiert.');
      return;
    }
    const { data, error } = await client
      .from('lists')
      .insert({ board_id: activeBoard.id, name: name.trim(), position })
      .select()
      .single();
    if (error) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error.message)) {
        const now = new Date().toISOString();
        const localList: List = { id: crypto.randomUUID(), board_id: activeBoard.id, name: name.trim(), position, created_at: now, updated_at: now };
        const queue = readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? [];
        writeEssentiaCache(pendingListsKey(userId), [...queue, { operation: 'create', ...localList }]);
        setPendingListCount(queue.length + 1);
        setLists((current) => [...current, localList]);
        setNotice('Verbindung unterbrochen. Liste lokal gespeichert und zur Synchronisierung vorgemerkt.');
      } else setNotice(error.message);
    } else if (data) setLists((current) => [...current, data as List]);
  }

  async function renameList(list: List) {
    const client = supabase;
    if (!client || !canManageBoard || !userId) return;
    const name = window.prompt('Name der Liste', list.name);
    if (!name?.trim() || name.trim() === list.name) return;
    const updatedAt = new Date().toISOString();
    if (!navigator.onLine) {
      const queue = readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? [];
      writeEssentiaCache(pendingListsKey(userId), [...queue, { operation: 'update', id: list.id, board_id: list.board_id, name: name.trim(), updated_at: updatedAt, base_updated_at: list.updated_at }]);
      setPendingListCount(queue.length + 1);
      setLists((current) => current.map((item) => (item.id === list.id ? { ...item, name: name.trim(), updated_at: updatedAt } : item)));
      const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, list.board_id));
      if (cached) writeEssentiaCache(boardSnapshotCacheKey(userId, list.board_id), { ...cached, lists: cached.lists.map((item) => item.id === list.id ? { ...item, name: name.trim(), updated_at: updatedAt } : item) });
      setNotice('Listenname offline geändert. Die Änderung wird automatisch synchronisiert.');
      return;
    }
    const { error } = await client.from('lists').update({ name: name.trim() }).eq('id', list.id);
    if (error) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error.message)) {
        const queue = readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? [];
        writeEssentiaCache(pendingListsKey(userId), [...queue, { operation: 'update', id: list.id, board_id: list.board_id, name: name.trim(), updated_at: updatedAt, base_updated_at: list.updated_at }]);
        setPendingListCount(queue.length + 1);
        setLists((current) => current.map((item) => item.id === list.id ? { ...item, name: name.trim(), updated_at: updatedAt } : item));
        setNotice('Verbindung unterbrochen. Listenname lokal geändert und vorgemerkt.');
      } else setNotice(error.message);
    } else setLists((current) => current.map((item) => (item.id === list.id ? { ...item, name: name.trim(), updated_at: updatedAt } : item)));
  }

  async function deleteList(list: List) {
    const client = supabase;
    if (!client || !canManageBoard || !userId) return;
    const listCards = cards.filter((card) => card.list_id === list.id);
    const count = listCards.length;
    if (!window.confirm(`Liste „${list.name}“ wirklich löschen?${count ? ` Dabei werden auch ${count} Aufgabe(n) gelöscht.` : ''}`)) return;

    const removeLocally = () => {
      setLists((current) => current.filter((item) => item.id !== list.id));
      setCards((current) => current.filter((card) => card.list_id !== list.id));
      const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, list.board_id));
      if (cached) writeEssentiaCache(boardSnapshotCacheKey(userId, list.board_id), {
        ...cached,
        lists: cached.lists.filter((item) => item.id !== list.id),
        cards: cached.cards.filter((card) => card.list_id !== list.id),
      });
    };

    if (!navigator.onLine) {
      if (count > 0) {
        setNotice('Eine Liste mit Aufgaben kann derzeit nur mit Internetverbindung gelöscht werden. Bitte synchronisiere zuerst die Aufgaben.');
        return;
      }
      const key = pendingListsKey(userId);
      const queue = readEssentiaCache<PendingListChange[]>(key) ?? [];
      const wasCreatedOffline = queue.some((item) => item.id === list.id && item.operation === 'create');
      const remaining = queue.filter((item) => item.id !== list.id);
      if (!wasCreatedOffline) remaining.push({
        operation: 'delete', id: list.id, board_id: list.board_id,
        name: list.name, updated_at: new Date().toISOString(),
      });
      writeEssentiaCache(key, remaining);
      setPendingListCount(remaining.length);
      removeLocally();
      setNotice(wasCreatedOffline
        ? 'Offline erstellte Liste lokal entfernt; es ist keine Synchronisierung nötig.'
        : 'Liste lokal gelöscht und zur Synchronisierung vorgemerkt.');
      return;
    }

    const { error } = await client.from('lists').delete().eq('id', list.id);
    if (error) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error.message)) {
        if (count > 0) {
          setNotice('Die Verbindung ist abgebrochen. Die Liste mit Aufgaben wurde nicht lokal gelöscht, damit keine Änderungen verloren gehen.');
          return;
        }
        const key = pendingListsKey(userId);
        const queue = readEssentiaCache<PendingListChange[]>(key) ?? [];
        const wasCreatedOffline = queue.some((item) => item.id === list.id && item.operation === 'create');
        const remaining = queue.filter((item) => item.id !== list.id);
        if (!wasCreatedOffline) remaining.push({
          operation: 'delete', id: list.id, board_id: list.board_id,
          name: list.name, updated_at: new Date().toISOString(),
        });
        writeEssentiaCache(key, remaining);
        setPendingListCount(remaining.length);
        removeLocally();
        setNotice('Verbindung unterbrochen. Liste lokal gelöscht und zur Synchronisierung vorgemerkt.');
      } else setNotice(error.message);
    } else removeLocally();
  }

  async function addCard(listId: string) {
    const client = supabase;
    if (!client || !activeBoard || !canEdit || !userId) return;
    const title = window.prompt('Neue Aufgabe', 'Neue Aufgabe');
    if (!title?.trim()) return;
    const listCards = cards.filter((card) => card.list_id === listId);
    const position = listCards.length ? Math.max(...listCards.map((card) => Number(card.position))) + 1 : 0;
    if (!navigator.onLine) {
      const pending: PendingCardCreate = {
        id: crypto.randomUUID(),
        operation: 'create',
        list_id: listId,
        title: title.trim(),
        position,
        priority: 'normal',
        created_by: userId,
      };
      const queue = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
      writeEssentiaCache(pendingCardsKey(userId), [...queue, pending]);
      const now = new Date().toISOString();
      const localCard: Card = {
        id: pending.id,
        list_id: listId,
        title: title.trim(),
        description: null,
        position,
        priority: 'normal',
        assignee_id: null,
        due_at: null,
        created_by: userId,
        created_at: now,
        updated_at: now,
      };
      setCards((current) => [...current, localCard]);
      const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, activeBoard.id));
      if (cached) writeEssentiaCache(boardSnapshotCacheKey(userId, activeBoard.id), { ...cached, cards: [...cached.cards, localCard] });
      setPendingCardCount(queue.length + 1);
      setNotice('Aufgabe offline gespeichert. Sie wird automatisch synchronisiert, sobald die Verbindung wieder besteht.');
      return;
    }
    const { data, error } = await client
      .from('cards')
      .insert({ list_id: listId, title: title.trim(), position, priority: 'normal', created_by: userId })
      .select()
      .single();
    if (error) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error.message)) {
        const pending: PendingCardCreate = {
          id: crypto.randomUUID(),
          operation: 'create',
          list_id: listId,
          title: title.trim(),
          position,
          priority: 'normal',
          created_by: userId,
        };
        const queue = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
        writeEssentiaCache(pendingCardsKey(userId), [...queue, pending]);
        const now = new Date().toISOString();
        const localCard: Card = { id: pending.id, list_id: listId, title: title.trim(), description: null, position, priority: 'normal', assignee_id: null, due_at: null, created_by: userId, created_at: now, updated_at: now };
        setCards((current) => [...current, localCard]);
        setPendingCardCount(queue.length + 1);
        setNotice('Verbindung unterbrochen. Aufgabe lokal gespeichert und zur Synchronisierung vorgemerkt.');
      } else {
        setNotice(error.message);
      }
    } else if (data) {
      setCards((current) => [...current, data as Card]);
    }
  }

  async function moveCard(cardId: string, targetListId: string, beforeCardId: string | null = null) {
    const client = supabase;
    if (!client || !canEdit || !cardId || !userId) return;
    const card = cards.find((item) => item.id === cardId);
    if (!card) return;
    setDraggingCardId(null);
    if (card.list_id === targetListId && beforeCardId === cardId) return;
    const previousCards = cards;
    const targetCards = cards
      .filter((item) => item.list_id === targetListId && item.id !== cardId)
      .sort((a, b) => Number(a.position) - Number(b.position));
    const beforeIndex = beforeCardId ? targetCards.findIndex((item) => item.id === beforeCardId) : -1;
    const ordered = [...targetCards];
    const insertAt = beforeIndex >= 0 ? beforeIndex : ordered.length;
    ordered.splice(insertAt, 0, card);
    const targetUpdates = ordered.map((item, index) => ({ ...item, list_id: targetListId, position: index }));
    const sourceUpdates = card.list_id === targetListId ? [] : cards
      .filter((item) => item.list_id === card.list_id && item.id !== cardId)
      .sort((a, b) => Number(a.position) - Number(b.position))
      .map((item, index) => ({ ...item, position: index }));
    const changedById = new Map([...sourceUpdates, ...targetUpdates].map((item) => [item.id, item]));
    const optimisticCards = cards.map((item) => changedById.get(item.id) ?? item);
    if (!navigator.onLine) {
      const now = new Date().toISOString();
      const queue = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
      const updates = [...changedById.values()].map((item) => ({
        id: item.id, operation: 'update' as const, list_id: item.list_id, position: item.position, base_updated_at: item.updated_at, updated_at: now,
      }));
      writeEssentiaCache(pendingCardsKey(userId), [...queue, ...updates]);
      setCards(optimisticCards);
      setPendingCardCount(queue.length + updates.length);
      if (activeBoard) {
        const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, activeBoard.id));
        if (cached) writeEssentiaCache(boardSnapshotCacheKey(userId, activeBoard.id), { ...cached, cards: cached.cards.map((item) => changedById.get(item.id) ?? item) });
      }
      setNotice('Aufgabe offline verschoben. Die Reihenfolge wird automatisch synchronisiert.');
      return;
    }
    setCards(optimisticCards);
    const { data, error } = await client.rpc('move_card', {
      p_card_id: cardId,
      p_target_list_id: targetListId,
      p_before_card_id: beforeCardId,
    });
    if (error || !data) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error?.message ?? '')) {
        const now = new Date().toISOString();
        const queue = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
        const updates = [...changedById.values()].map((item) => ({
          id: item.id, operation: 'update' as const, list_id: item.list_id, position: item.position, base_updated_at: item.updated_at, updated_at: now,
        }));
        writeEssentiaCache(pendingCardsKey(userId), [...queue, ...updates]);
        setPendingCardCount(queue.length + updates.length);
        if (activeBoard) {
          const cached = readEssentiaCache<CachedBoardSnapshot>(boardSnapshotCacheKey(userId, activeBoard.id));
          if (cached) writeEssentiaCache(boardSnapshotCacheKey(userId, activeBoard.id), { ...cached, cards: cached.cards.map((item) => changedById.get(item.id) ?? item) });
        }
        setNotice('Verbindung unterbrochen. Aufgabenverschiebung lokal gespeichert und zur Synchronisierung vorgemerkt.');
      } else {
        setCards(previousCards);
        setNotice(error?.message ?? 'Aufgabe konnte nicht verschoben werden.');
      }
      return;
    }
    setCards((current) => current.map((item) => (item.id === cardId ? (data as Card) : item)));
  }

  function openBoardSettings() {
    if (!activeBoard) return;
    setBoardNameDraft(activeBoard.name);
    setBoardDescriptionDraft(activeBoard.description ?? '');
    setNotice('');
    setShowBoardSettings(true);
  }

  async function saveBoardSettings() {
    const client = supabase;
    if (!client || !activeBoard || !canManageBoard || !boardNameDraft.trim() || savingBoard || !userId) return;
    const cleanName = boardNameDraft.trim();
    const normalizeBoardName = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('de-DE');
    if (!navigator.onLine) {
      const updatedAt = new Date().toISOString();
      const update: PendingBoardUpdate = { id: activeBoard.id, name: cleanName, description: boardDescriptionDraft.trim() || null, updated_at: updatedAt, base_updated_at: readEssentiaCache<PendingBoardUpdate[]>(pendingBoardsKey(userId))?.find((item) => item.id === activeBoard.id)?.base_updated_at ?? activeBoard.updated_at };
      const queue = readEssentiaCache<PendingBoardUpdate[]>(pendingBoardsKey(userId)) ?? [];
      writeEssentiaCache(pendingBoardsKey(userId), [...queue.filter((item) => item.id !== activeBoard.id), update]);
      const updatedBoard = { ...activeBoard, name: update.name, description: update.description, updated_at: updatedAt };
      setBoards((current) => current.map((board) => board.id === activeBoard.id ? updatedBoard : board));
      const cachedBoards = readEssentiaCache<Board[]>(boardsCacheKey(userId)) ?? [];
      writeEssentiaCache(boardsCacheKey(userId), cachedBoards.map((board) => board.id === activeBoard.id ? updatedBoard : board));
      setShowBoardSettings(false);
      setNotice('Board-Einstellungen offline gespeichert. Sie werden bei bestehender Verbindung synchronisiert.');
      return;
    }
    // Vor dem Speichern frisch aus der Datenbank lesen, damit auch zwischenzeitlich
    // hinzugekommene oder lokal noch nicht geladene Boards berücksichtigt werden.
    const { data: existingBoards, error: existingBoardsError } = await client
      .from('boards')
      .select('id,name')
      .neq('id', activeBoard.id);
    if (existingBoardsError) {
      window.alert(existingBoardsError.message);
      return;
    }
    const normalizedName = normalizeBoardName(cleanName);
    if ((existingBoards ?? []).some((board) => normalizeBoardName(board.name) === normalizedName)) {
      window.alert(`Der Boardname „${cleanName}“ ist bereits vorhanden. Bitte wähle einen anderen Namen.`);
      return;
    }
    setSavingBoard(true);
    const { data, error } = await client
      .from('boards')
      .update({ name: boardNameDraft.trim(), description: boardDescriptionDraft.trim() || null })
      .eq('id', activeBoard.id)
      .select()
      .single();
    if (error || !data) {
      if (error?.code === '23505' || error?.message?.includes('Boardname')) {
        window.alert(`Der Boardname „${boardNameDraft.trim()}“ ist bereits vorhanden. Bitte wähle einen anderen Namen.`);
      } else if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error?.message ?? '')) {
        const updatedAt = new Date().toISOString();
        const update: PendingBoardUpdate = { id: activeBoard.id, name: cleanName, description: boardDescriptionDraft.trim() || null, updated_at: updatedAt, base_updated_at: readEssentiaCache<PendingBoardUpdate[]>(pendingBoardsKey(userId))?.find((item) => item.id === activeBoard.id)?.base_updated_at ?? activeBoard.updated_at };
        const queue = readEssentiaCache<PendingBoardUpdate[]>(pendingBoardsKey(userId)) ?? [];
        writeEssentiaCache(pendingBoardsKey(userId), [...queue.filter((item) => item.id !== activeBoard.id), update]);
        const updatedBoard = { ...activeBoard, name: update.name, description: update.description, updated_at: updatedAt };
        setBoards((current) => current.map((board) => board.id === activeBoard.id ? updatedBoard : board));
        const cachedBoards = readEssentiaCache<Board[]>(boardsCacheKey(userId)) ?? [];
        writeEssentiaCache(boardsCacheKey(userId), cachedBoards.map((board) => board.id === activeBoard.id ? updatedBoard : board));
        setShowBoardSettings(false);
        setNotice('Verbindung unterbrochen. Board-Einstellungen lokal gespeichert und vorgemerkt.');
      } else {
        window.alert(error?.message ?? 'Board konnte nicht gespeichert werden.');
      }
    } else {
      setBoards((current) => current.map((board) => (board.id === activeBoard.id ? (data as Board) : board)));
      const cachedBoards = readEssentiaCache<Board[]>(boardsCacheKey(userId)) ?? [];
      writeEssentiaCache(boardsCacheKey(userId), cachedBoards.map((board) => board.id === activeBoard.id ? data as Board : board));
      setShowBoardSettings(false);
    }
    setSavingBoard(false);
  }

  async function deleteBoard() {
    const client = supabase;
    if (!client || !activeBoard || !userId || !['owner', 'admin'].includes(activeRole ?? '')) return;
    if (!window.confirm(`Board „${activeBoard.name}“ wirklich löschen? Alle Listen und Aufgaben dieses Boards werden entfernt.`)) return;
    const boardId = activeBoard.id;
    const boardLists = lists.filter((list) => list.board_id === boardId);
    const listIds = new Set(boardLists.map((list) => list.id));
    const boardCards = cards.filter((card) => listIds.has(card.list_id));
    const cardIds = new Set(boardCards.map((card) => card.id));
    const boardWasPendingCreate = (readEssentiaCache<PendingBoardCreate[]>(pendingBoardCreatesKey(userId)) ?? []).some((item) => item.board.id === boardId);
    const removeLocally = () => {
      const remaining = boards.filter((board) => board.id !== boardId);
      setBoards(remaining);
      setSelectedBoardId(remaining[0]?.id ?? null);
      setShowBoardSettings(false);
      setLists((current) => current.filter((list) => list.board_id !== boardId));
      setCards((current) => current.filter((card) => !listIds.has(card.list_id)));
      try { window.localStorage.removeItem(boardSnapshotCacheKey(userId, boardId)); } catch {}
      writeEssentiaCache(boardsCacheKey(userId), remaining);
    };
    const discardBoardQueues = () => {
      void removeOfflineAttachmentsForBoard(boardId, userId).catch((error) => console.error('Offline-Dateien konnten beim Löschen des Boards nicht entfernt werden:', error));
      const pendingCards = readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? [];
      writeEssentiaCache(pendingCardsKey(userId), pendingCards.filter((item) => !item.list_id || !listIds.has(item.list_id)));
      const pendingLists = readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? [];
      writeEssentiaCache(pendingListsKey(userId), pendingLists.filter((item) => item.board_id !== boardId));
      const pendingComments = readEssentiaCache<PendingComment[]>(`essentia.offline.${userId}.pending-comments`) ?? [];
      writeEssentiaCache(`essentia.offline.${userId}.pending-comments`, pendingComments.filter((item) => !cardIds.has(item.card_id)));
      const checklistKey = `essentia.offline.${userId}.pending-checklist`;
      const pendingChecklist = readEssentiaCache<PendingChecklistAction[]>(checklistKey) ?? [];
      writeEssentiaCache(checklistKey, pendingChecklist.filter((item) => !cardIds.has(item.card_id)));
      const pendingUpdates = readEssentiaCache<PendingBoardUpdate[]>(pendingBoardsKey(userId)) ?? [];
      writeEssentiaCache(pendingBoardsKey(userId), pendingUpdates.filter((item) => item.id !== boardId));
      const pendingCreates = readEssentiaCache<PendingBoardCreate[]>(pendingBoardCreatesKey(userId)) ?? [];
      writeEssentiaCache(pendingBoardCreatesKey(userId), pendingCreates.filter((item) => item.board.id !== boardId));
      setPendingCardCount((readEssentiaCache<PendingCardCreate[]>(pendingCardsKey(userId)) ?? []).length);
      setPendingListCount((readEssentiaCache<PendingListChange[]>(pendingListsKey(userId)) ?? []).length);
      setPendingCommentCount((readEssentiaCache<PendingComment[]>(`essentia.offline.${userId}.pending-comments`) ?? []).length);
      setPendingChecklistCount((readEssentiaCache<PendingChecklistAction[]>(checklistKey) ?? []).length);
    };

    if (!navigator.onLine) {
      discardBoardQueues();
      const queue = readEssentiaCache<PendingBoardDelete[]>(pendingBoardDeletesKey(userId)) ?? [];
      const alreadyQueued = queue.some((item) => item.id === boardId);
      if (!alreadyQueued && !boardWasPendingCreate) {
        writeEssentiaCache(pendingBoardDeletesKey(userId), [...queue, { id: boardId, updated_at: new Date().toISOString() }]);
      }
      removeLocally();
      setNotice('Board offline gelöscht und zur Synchronisierung vorgemerkt. Nicht synchronisierte Änderungen in diesem Board wurden verworfen.');
      return;
    }

    const { error } = await client.from('boards').delete().eq('id', boardId);
    if (error) {
      if (!navigator.onLine || /fetch|network|offline|failed to fetch/i.test(error.message)) {
        discardBoardQueues();
        const queue = readEssentiaCache<PendingBoardDelete[]>(pendingBoardDeletesKey(userId)) ?? [];
        if (!boardWasPendingCreate && !queue.some((item) => item.id === boardId)) writeEssentiaCache(pendingBoardDeletesKey(userId), [...queue, { id: boardId, updated_at: new Date().toISOString() }]);
        removeLocally();
        setNotice('Verbindung unterbrochen. Board lokal gelöscht und zur Synchronisierung vorgemerkt. Nicht synchronisierte Änderungen in diesem Board wurden verworfen.');
      } else setNotice(error.message);
      return;
    }
    discardBoardQueues();
    removeLocally();
  }

  async function resolveSyncConflict(choice: 'local' | 'server') {
    const conflict = syncConflict;
    if (!conflict || !userId) return;
    if (conflict.kind === 'card') {
      const key = pendingCardsKey(userId);
      const queue = readEssentiaCache<PendingCardCreate[]>(key) ?? [];
      if (choice === 'server') {
        writeEssentiaCache(key, queue.filter((item) => item.id !== conflict.id));
        setPendingCardCount(Math.max(0, queue.length - 1));
        setSyncConflict(null);
        if (selectedBoardId) await loadBoard(selectedBoardId);
        setNotice('Die Server-Version der Aufgabe wurde übernommen. Die lokale Änderung wurde verworfen.');
        return;
      }
      if (!conflict.server) {
        setNotice('Die Aufgabe existiert auf dem Server nicht mehr. Die lokale Version kann hier nicht automatisch wiederhergestellt werden.');
        return;
      }
      writeEssentiaCache(key, queue.map((item) => item.id === conflict.id ? { ...item, base_updated_at: String(conflict.server?.updated_at ?? '') } : item));
    } else if (conflict.kind === 'list') {
      const key = pendingListsKey(userId);
      const queue = readEssentiaCache<PendingListChange[]>(key) ?? [];
      if (choice === 'server') {
        writeEssentiaCache(key, queue.filter((item) => item.id !== conflict.id));
        setPendingListCount(Math.max(0, queue.length - 1));
        setSyncConflict(null);
        if (selectedBoardId) await loadBoard(selectedBoardId);
        setNotice('Die Server-Version der Liste wurde übernommen. Die lokale Umbenennung wurde verworfen.');
        return;
      }
      if (!conflict.server) {
        setNotice('Die Liste existiert auf dem Server nicht mehr. Die lokale Version kann hier nicht automatisch wiederhergestellt werden.');
        return;
      }
      writeEssentiaCache(key, queue.map((item) => item.id === conflict.id ? { ...item, base_updated_at: String(conflict.server?.updated_at ?? '') } : item));
    } else {
      const key = pendingBoardsKey(userId);
      const queue = readEssentiaCache<PendingBoardUpdate[]>(key) ?? [];
      if (choice === 'server') {
        writeEssentiaCache(key, queue.filter((item) => item.id !== conflict.id));
        setSyncConflict(null);
        setBoards((current) => current.map((board) => board.id === conflict.id ? (conflict.server as unknown as Board) : board));
        setNotice('Die Server-Version der Board-Einstellungen wurde übernommen.');
        return;
      }
      if (!conflict.server) { setNotice('Das Board existiert auf dem Server nicht mehr. Die lokale Änderung kann nicht angewendet werden.'); return; }
      writeEssentiaCache(key, queue.map((item) => item.id === conflict.id ? { ...item, base_updated_at: String(conflict.server?.updated_at ?? '') } : item));
    }
    setSyncConflict(null);
    setNotice('Deine Offline-Version wurde ausgewählt und wird erneut synchronisiert.');
    setConflictRevision((value) => value + 1);
  }

  async function signOut() {
    if (supabase) await supabase.auth.signOut();
    window.location.href = '/';
  }

  if (!supabaseConfigured)
    return (
      <main className="shell">
        <section className="content">
          <div className="empty-state">
            <h2>Supabase-Verbindung fehlt</h2>
            <p>Die Boardansicht benötigt die konfigurierte Supabase-Verbindung.</p>
            <a className="primary button-link" href="/">Zur Übersicht</a>
          </div>
        </section>
      </main>
    );

  if (!userId && !loading)
    return (
      <main className="auth-shell">
        <section className="auth-card">
          <div className="brand auth-brand"><span className="brand-mark">O</span><span>Orgaplattform</span></div>
          <h1>Meine Boards</h1>
          <p className="auth-copy">Bitte melde dich an, um deine Boards zu öffnen.</p>
          <a className="primary button-link auth-submit" href="/auth">Anmelden</a>
        </section>
      </main>
    );

  return (
    <main className="shell boards-workspace-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">O</span><span>Essentia</span></div>
        <nav>
          <a href="/"><span className="menu-icon" aria-hidden="true">⌂</span>Übersicht</a>
          <a className="active" href="/boards"><span className="menu-icon" aria-hidden="true">▦</span>Meine Boards</a>
          <a href="/tasks"><span className="menu-icon" aria-hidden="true">☑</span>Aufgaben</a>
          <a href="/team"><span className="menu-icon" aria-hidden="true">♙</span>Team</a>
          <a href="/calendar"><span className="menu-icon" aria-hidden="true">□</span>Kalender</a>
          <a href="/documents"><span className="menu-icon" aria-hidden="true">▤</span>Dokumente</a>
          <a href="/settings"><span className="menu-icon" aria-hidden="true">⚙</span>Einstellungen</a>
        </nav>
        <div className="sidebar-footer">{userEmail ?? 'Professionelle Zusammenarbeit'}</div>
      </aside>

      <section className="content workspace-content">
        <header className="topbar">
          <div><div className="eyebrow">Arbeitsbereich</div><h1>Meine Boards</h1></div>
          <div className="top-actions">
            <button className="ghost" onClick={signOut}>Abmelden</button>
            <button className="primary" onClick={openCreate}>+ Neues Board</button>
          </div>
        </header>

        {!isOnline && <div className="notice" role="status">Keine Internetverbindung. Gespeicherte Boards bleiben verfügbar. Neue Aufgaben können offline angelegt werden.</div>}
        {pendingListCount > 0 && <div className="notice" role="status">{pendingListCount} Listenänderung(en) warten auf Synchronisierung.</div>}
        {pendingCardCount > 0 && <div className="notice" role="status">{pendingCardCount} Aufgabe(n) warten auf Synchronisierung.</div>}
        {pendingChecklistCount > 0 && <div className="notice" role="status">{pendingChecklistCount} Checklistenänderung(en) warten auf Synchronisierung.</div>}
        {pendingCommentCount > 0 && <div className="notice" role="status">{pendingCommentCount} Kommentar(e) warten auf Synchronisierung.</div>}
        {notice && <div className="notice">{notice}<button onClick={() => setNotice('')} aria-label="Hinweis schließen">×</button></div>}

        {syncConflict && (
          <div className="board-create-overlay" role="dialog" aria-modal="true" aria-labelledby="sync-conflict-title">
            <div className="board-create-dialog">
              <header><div><p className="eyebrow">Synchronisierung</p><h2 id="sync-conflict-title">Änderungskonflikt</h2><p>Dieser Eintrag wurde offline und zwischenzeitlich auf einem anderen Gerät geändert. Wähle bewusst, welche Version gelten soll.</p></div></header>
              <div className="board-create-fields">
                <section className="module-card">
                  <strong>Deine Offline-Version</strong>
                  {syncConflict.kind === 'card' ? <>
                    <p><b>Titel:</b> {String(syncConflict.local.title ?? '—')}</p><p><b>Beschreibung:</b> {String(syncConflict.local.description ?? '—')}</p><p><b>Priorität:</b> {String(syncConflict.local.priority ?? '—')}</p><p><b>Fälligkeit:</b> {String(syncConflict.local.due_at ?? '—')}</p>
                  </> : syncConflict.kind === 'list' ? <p><b>Listenname:</b> {String(syncConflict.local.name ?? '—')}</p> : <><p><b>Boardname:</b> {String(syncConflict.local.name ?? '—')}</p><p><b>Beschreibung:</b> {String(syncConflict.local.description ?? '—')}</p></>}
                </section>
                <section className="module-card">
                  <strong>Aktuelle Server-Version</strong>
                  {syncConflict.server ? syncConflict.kind === 'card' ? <>
                    <p><b>Titel:</b> {String(syncConflict.server.title ?? '—')}</p><p><b>Beschreibung:</b> {String(syncConflict.server.description ?? '—')}</p><p><b>Priorität:</b> {String(syncConflict.server.priority ?? '—')}</p><p><b>Fälligkeit:</b> {String(syncConflict.server.due_at ?? '—')}</p>
                  </> : syncConflict.kind === 'list' ? <p><b>Listenname:</b> {String(syncConflict.server.name ?? '—')}</p> : <><p><b>Boardname:</b> {String(syncConflict.server.name ?? '—')}</p><p><b>Beschreibung:</b> {String(syncConflict.server.description ?? '—')}</p></> : <p>Der Eintrag wurde auf dem Server gelöscht.</p>}
                </section>
              </div>
              <footer><button className="ghost" onClick={() => void resolveSyncConflict('server')}>Server-Version übernehmen</button><button className="primary" onClick={() => void resolveSyncConflict('local')} disabled={!syncConflict.server}>Meine Offline-Version behalten</button></footer>
            </div>
          </div>
        )}


        <section className="board-strip-section">
          <div className="board-strip-head">
            <div><p className="eyebrow">Aktive Boards</p><span>Alle Boards, an denen du beteiligt bist</span></div>
            <strong>{boards.length}</strong>
          </div>
          <div className="board-strip" role="tablist" aria-label="Aktive Boards">
            {boards.map((board) => (
              <button key={board.id} role="tab" aria-selected={activeBoard?.id === board.id} className={`board-tab ${activeBoard?.id === board.id ? 'active' : ''}`} onClick={() => setSelectedBoardId(board.id)}>
                <span className="board-tab-mark">{board.name.slice(0, 1).toUpperCase()}</span>
                <span className="board-tab-copy"><strong>{board.name}</strong><small>{board.owner_id === userId ? 'Eigentümer' : 'Mitglied'}</small></span>
              </button>
            ))}
            <button className="board-tab board-tab-add" onClick={openCreate}>＋ <span>Board erstellen</span></button>
          </div>
        </section>

        {loading ? (
          <div className="empty-state"><h3>Boards werden geladen …</h3></div>
        ) : activeBoard ? (
          <>
            <section className="workspace-header">
              <div>
                <p className="eyebrow">Dashboard · {roleLabels[activeRole ?? 'viewer']}</p>
                <h2>{activeBoard.name}</h2>
                {activeBoard.description && <p className="muted">{activeBoard.description}</p>}
              </div>
              <div className="top-actions board-context-actions">
                <a className="ghost button-link" href={`/tasks?board=${activeBoard.id}`}>Aufgaben</a>
                <a className="ghost button-link" href={`/calendar?board=${activeBoard.id}`}>Kalender</a>
                <a className="ghost button-link" href={`/documents?board=${activeBoard.id}`}>Dokumente</a>
                <a className="ghost button-link" href={`/team?board=${activeBoard.id}`}>Team</a>
                {canManageBoard && <button className="ghost" onClick={openBoardSettings}>Board verwalten</button>}
              </div>
            </section>

            <section className="kanban-board" aria-label={`Dashboard ${activeBoard.name}`}>
              {activeLists.map((list) => {
                const listCards = activeCards.filter((card) => card.list_id === list.id);
                return (
                  <article
                    className={`kanban-column ${draggingCardId ? 'drop-ready' : ''}`}
                    key={list.id}
                    onDragOver={(event) => { if (canEdit) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } }}
                    onDrop={(event) => { event.preventDefault(); const id = event.dataTransfer.getData('text/card-id') || draggingCardId; if (id) void moveCard(id, list.id); }}
                  >
                    <header>
                      <div><h3>{list.name}</h3><span>{listCards.length} Aufgaben</span></div>
                      {canManageBoard && (
                        <div className="column-actions">
                          <button className="column-menu" onClick={() => void renameList(list)} aria-label={`${list.name} umbenennen`}>✎</button>
                          <button className="column-menu danger-icon" onClick={() => void deleteList(list)} aria-label={`${list.name} löschen`}>×</button>
                        </div>
                      )}
                    </header>
                    <div className="kanban-cards">
                      {listCards.map((card) => {
                        const isTodoCard = card.title.trim().toLowerCase() === 'to-do-liste';
                        return (
                          <article
                            className={`kanban-card ${isTodoCard ? 'kanban-card-todo' : ''} ${draggingCardId === card.id ? 'dragging' : ''}`}
                            key={card.id}
                            draggable={canEdit}
                            onDragStart={(event) => { if (!canEdit) return; setDraggingCardId(card.id); event.dataTransfer.setData('text/card-id', card.id); event.dataTransfer.effectAllowed = 'move'; }}
                            onDragEnd={() => setDraggingCardId(null)}
                            onDragOver={(event) => { if (canEdit && draggingCardId && draggingCardId !== card.id) { event.preventDefault(); event.stopPropagation(); } }}
                            onDrop={(event) => { event.preventDefault(); event.stopPropagation(); const id = event.dataTransfer.getData('text/card-id') || draggingCardId; if (id && id !== card.id) void moveCard(id, list.id, card.id); }}
                            onClick={() => { if (!isTodoCard) setSelectedCard(card); }}
                            role={isTodoCard ? undefined : 'button'}
                            tabIndex={isTodoCard ? undefined : 0}
                            onKeyDown={(event) => { if (!isTodoCard && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelectedCard(card); } }}
                          >
                            <strong>{card.title}</strong>
                            {!isTodoCard && card.description && <span>{card.description}</span>}
                            {!isTodoCard && <small>{card.priority === 'urgent' ? 'Dringend' : card.priority === 'high' ? 'Hoch' : card.priority === 'low' ? 'Niedrig' : ''}{card.due_at ? ` · Fällig ${new Date(card.due_at).toLocaleDateString('de-DE')}` : ''}</small>}
                            {isTodoCard && <BoardCardChecklist cardId={card.id} canEdit={canEdit} />}
                          </article>
                        );
                      })}
                    </div>
                    {canEdit && <button className="add-card-link" onClick={() => void addCard(list.id)}>＋ Aufgabe hinzufügen</button>}
                  </article>
                );
              })}
              {canEdit && <button className="add-column" onClick={() => void addList()}>＋ Liste hinzufügen</button>}
            </section>
          </>
        ) : (
          <div className="empty-state">
            <h2>Noch kein Board</h2>
            <p>Erstelle dein erstes Board und wähle direkt die passenden Teammitglieder aus.</p>
            <button className="primary" onClick={openCreate}>+ Neues Board</button>
          </div>
        )}

        {selectedCard && (
          <CardModal
            card={selectedCard}
            onClose={() => setSelectedCard(null)}
            onSaved={(card) => { setCards((current) => current.map((item) => item.id === card.id ? card : item)); setSelectedCard(card); }}
            onDeleted={(id) => { setCards((current) => current.filter((item) => item.id !== id)); setSelectedCard(null); }}
          />
        )}

        {showBoardSettings && activeBoard && (
          <div className="board-create-overlay" role="dialog" aria-modal="true" aria-labelledby="board-settings-title">
            <div className="board-create-dialog">
              <header>
                <div><p className="eyebrow">Board-Verwaltung</p><h2 id="board-settings-title">{activeBoard.name}</h2><p>Boardname, Beschreibung und die Lebensdauer des Boards verwalten.</p></div>
                <button className="modal-close" onClick={() => setShowBoardSettings(false)} aria-label="Schließen">×</button>
              </header>
              <div className="board-create-fields">
                <label>Boardname<input value={boardNameDraft} onChange={(event) => setBoardNameDraft(event.target.value)} autoFocus /></label>
                <label>Beschreibung<textarea value={boardDescriptionDraft} onChange={(event) => setBoardDescriptionDraft(event.target.value)} rows={4} /></label>
              </div>
              <footer>
                <button className="danger" onClick={() => void deleteBoard()} disabled={!canManageBoard}>Board löschen</button>
                <div className="top-actions"><button className="ghost" onClick={() => setShowBoardSettings(false)}>Abbrechen</button><button className="primary" onClick={() => void saveBoardSettings()} disabled={savingBoard || !boardNameDraft.trim()}>{savingBoard ? 'Speichern …' : 'Speichern'}</button></div>
              </footer>
            </div>
          </div>
        )}

        {showCreate && (
          <div className="board-create-overlay" role="dialog" aria-modal="true" aria-labelledby="create-board-title">
            <div className="board-create-dialog">
              <header>
                <div><p className="eyebrow">Neues Projekt</p><h2 id="create-board-title">Board erstellen</h2><p>Lege das Board an und wähle direkt die bereits bekannten Teammitglieder aus.</p></div>
                <button className="modal-close" onClick={() => setShowCreate(false)} aria-label="Schließen">×</button>
              </header>
              <div className="board-create-fields">
                <label>Boardname<input value={newBoardName} onChange={(event) => setNewBoardName(event.target.value)} placeholder="z. B. Projekt Musterstraße" autoFocus /></label>
                <label>Beschreibung<textarea value={newBoardDescription} onChange={(event) => setNewBoardDescription(event.target.value)} placeholder="Kurze Beschreibung des Projekts …" rows={3} /></label>
              </div>
              <div className="member-picker">
                <div className="member-picker-head"><div><strong>Teammitglieder hinzufügen</strong><span>Personen auswählen, die bereits in deinem Team vorhanden sind.</span></div><span>{Object.keys(selectedMembers).length} ausgewählt</span></div>
                {teamOptions.length ? (
                  <div className="member-picker-list">
                    {teamOptions.map((person) => {
                      const selected = !!selectedMembers[person.id];
                      return (
                        <div className={`member-picker-row ${selected ? 'selected' : ''}`} key={person.id}>
                          <label><input type="checkbox" checked={selected} onChange={() => toggleMember(person.id)} /><span className="member-avatar">{(person.full_name || '?').slice(0, 1).toUpperCase()}</span><span><strong>{person.full_name || 'Teammitglied'}</strong><small>{roleLabels[person.currentRole ?? 'member']}</small></span></label>
                          {selected && <select value={selectedMembers[person.id]} onChange={(event) => setSelectedMembers((current) => ({ ...current, [person.id]: event.target.value as BoardRole }))}><option value="member">Mitglied</option><option value="admin">Administrator</option><option value="viewer">Betrachter</option></select>}
                        </div>
                      );
                    })}
                  </div>
                ) : <div className="member-picker-empty">Es wurden noch keine weiteren Teammitglieder gefunden. Du kannst sie später über die Teamverwaltung hinzufügen.</div>}
              </div>
              <footer><button className="ghost" onClick={() => setShowCreate(false)}>Abbrechen</button><button className="primary" onClick={() => void createBoard()} disabled={creating || !newBoardName.trim()}>{creating ? 'Wird erstellt …' : 'Board erstellen'}</button></footer>
            </div>
          </div>
        )}

        {duplicateNameMessage && typeof document !== 'undefined' && createPortal(
          <div className="board-create-overlay" role="alertdialog" aria-modal="true" aria-labelledby="duplicate-board-title" style={{ position: 'fixed', inset: 0, zIndex: 2147483000 }}>
            <div className="board-create-dialog" style={{ maxWidth: 420 }}>
              <header>
                <div><p className="eyebrow">Hinweis</p><h2 id="duplicate-board-title">Speichern nicht möglich</h2><p>{duplicateNameMessage}</p></div>
              </header>
              <footer><button className="primary" autoFocus onClick={() => setDuplicateNameMessage('')}>Verstanden</button></footer>
            </div>
          </div>,
          document.body
        )}
      </section>
    </main>
  );
}
