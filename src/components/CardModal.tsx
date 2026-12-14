'use client';

import { useEffect, useMemo, useState, type ChangeEvent } from 'react';
import styles from './card-modal.module.css';
import { supabase } from '@/lib/supabase-browser';
import type { Card, CardChecklistItem, CardPriority } from '@/lib/types';

type Comment = { id: string; card_id: string; author_id: string; body: string; created_at: string };
type BoardMemberRow = { user_id: string; role: string };
type Member = BoardMemberRow & { profile?: { full_name: string | null; avatar_url: string | null } | null };
type Attachment = { id: string; storage_path: string; file_name: string; mime_type: string | null; size_bytes: number | null; created_at: string };
type ListOption = { id: string; name: string; position: number };
type Props = { card: Card; onClose: () => void; onSaved: (card: Card) => void; onDeleted: (cardId: string) => void };
const priorityOptions: { value: CardPriority; label: string }[] = [{ value: 'low', label: 'Niedrig' }, { value: 'normal', label: 'Normal' }, { value: 'high', label: 'Hoch' }, { value: 'urgent', label: 'Dringend' }];
function formatSize(bytes: number | null) { if (!bytes) return ''; if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`; return `${(bytes / 1024 / 1024).toFixed(1)} MB`; }
export default function CardModal({ card, onClose, onSaved, onDeleted }: Props) {
  const [title, setTitle] = useState(card.title); const [description, setDescription] = useState(card.description ?? ''); const [dueAt, setDueAt] = useState(card.due_at ? card.due_at.slice(0, 10) : ''); const [priority, setPriority] = useState<CardPriority>(card.priority ?? 'normal'); const [assigneeIds, setAssigneeIds] = useState<string[]>(card.assignee_id ? [card.assignee_id] : []); const [listId, setListId] = useState(card.list_id); const [lists, setLists] = useState<ListOption[]>([]); const [members, setMembers] = useState<Member[]>([]); const [comments, setComments] = useState<Comment[]>([]); const [authorNames, setAuthorNames] = useState<Record<string,string>>({}); const [comment, setComment] = useState(''); const [attachments, setAttachments] = useState<Attachment[]>([]); const [checklist, setChecklist] = useState<CardChecklistItem[]>([]); const [checkTitle, setCheckTitle] = useState(''); const [saving, setSaving] = useState(false); const [deleting, setDeleting] = useState(false); const [uploading, setUploading] = useState(false); const [loadingComments, setLoadingComments] = useState(true); const [loadingMembers, setLoadingMembers] = useState(true); const [loadingLists, setLoadingLists] = useState(true); const [loadingAttachments, setLoadingAttachments] = useState(true); const [loadingChecklist, setLoadingChecklist] = useState(true); const [notice, setNotice] = useState('');
  const checklistDone = useMemo(() => checklist.filter((item) => item.completed).length, [checklist]);
  async function loadComments() { const client = supabase; if (!client) return; setLoadingComments(true); const { data, error } = await client.from('card_comments').select('id,card_id,author_id,body,created_at').eq('card_id', card.id).order('created_at', { ascending: true }); if (error) setNotice(error.message); const rows = (data ?? []) as Comment[]; setComments(rows); const ids = [...new Set(rows.map((item) => item.author_id))]; if (ids.length) { const { data: profiles } = await client.from('profiles').select('id,full_name').in('id', ids); setAuthorNames(Object.fromEntries((profiles ?? []).map((p) => [p.id, p.full_name || 'Teammitglied']))); } setLoadingComments(false); }
  async function loadBoardContext() { const client = supabase; if (!client) return; setLoadingMembers(true); setLoadingLists(true); const { data: list, error: listError } = await client.from('lists').select('board_id').eq('id', card.list_id).single(); if (listError || !list) { setNotice(listError?.message ?? 'Board konnte nicht ermittelt werden.'); setLoadingMembers(false); setLoadingLists(false); return; } const [{ data: memberData, error: memberError }, { data: listData, error: listsError }] = await Promise.all([client.from('board_members').select('user_id,role').eq('board_id', list.board_id).order('created_at', { ascending: true }), client.from('lists').select('id,name,position').eq('board_id', list.board_id).order('position', { ascending: true })]); if (memberError) setNotice(memberError.message); if (listsError) setNotice(listsError.message); const memberRows = (memberData ?? []) as BoardMemberRow[]; const profileIds = [...new Set(memberRows.map((member) => member.user_id))]; let profileRows: Array<{ id: string; full_name: string | null; avatar_url: string | null }> = []; if (profileIds.length) { const { data: profiles, error: profileError } = await client.from('profiles').select('id,full_name,avatar_url').in('id', profileIds); if (profileError) setNotice(profileError.message); profileRows = (profiles ?? []) as Array<{ id: string; full_name: string | null; avatar_url: string | null }>; } const profileMap = new Map(profileRows.map((profile) => [profile.id, profile])); setMembers(memberRows.map((member) => ({ ...member, profile: profileMap.get(member.user_id) ?? null }))); setLists((listData ?? []) as ListOption[]); setListId(card.list_id); const { data: assignmentRows, error: assignmentError } = await client.from('card_assignees').select('user_id').eq('card_id', card.id); if (assignmentError) setNotice(assignmentError.message); const ids = ((assignmentRows ?? []) as Array<{ user_id: string }>).map((row) => row.user_id); setAssigneeIds(ids.length ? ids : (card.assignee_id ? [card.assignee_id] : [])); setLoadingMembers(false); setLoadingLists(false); }
  async function loadAttachments() { const client = supabase; if (!client) return; setLoadingAttachments(true); const { data, error } = await client.from('card_attachments').select('id,storage_path,file_name,mime_type,size_bytes,created_at').eq('card_id', card.id).order('created_at', { ascending: true }); if (error) setNotice(error.message); setAttachments(data ?? []); setLoadingAttachments(false); }
  async function loadChecklist() { const client = supabase; if (!client) return; setLoadingChecklist(true); const { data, error } = await client.from('card_checklist_items').select('id,card_id,title,completed,position,created_by,created_at,updated_at').eq('card_id', card.id).order('position', { ascending: true }).order('created_at', { ascending: true }); if (error) setNotice(error.message); setChecklist((data ?? []) as CardChecklistItem[]); setLoadingChecklist(false); }
  useEffect(() => { setTitle(card.title); setDescription(card.description ?? ''); setDueAt(card.due_at ? card.due_at.slice(0, 10) : ''); setPriority(card.priority ?? 'normal'); setAssigneeIds(card.assignee_id ? [card.assignee_id] : []); setListId(card.list_id); loadComments(); loadBoardContext(); loadAttachments(); loadChecklist(); }, [card.id, card.list_id]);
  useEffect(() => { const client = supabase; if (!client) return; const channel = client.channel(`card-live-${card.id}`).on('postgres_changes', { event: '*', schema: 'public', table: 'card_comments', filter: `card_id=eq.${card.id}` }, () => loadComments()).on('postgres_changes', { event: '*', schema: 'public', table: 'card_attachments', filter: `card_id=eq.${card.id}` }, () => loadAttachments()).on('postgres_changes', { event: '*', schema: 'public', table: 'card_checklist_items', filter: `card_id=eq.${card.id}` }, () => loadChecklist()).subscribe(); return () => { client.removeChannel(channel); }; }, [card.id]);
  function toggleAssignee(id: string) { setAssigneeIds(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); }
  async function save() {
    const client = supabase;
    if (!client || !title.trim()) return;
    setSaving(true);
    setNotice('');
    const updates = {
      title: title.trim(),
      description: description.trim() || null,
      due_at: dueAt ? `${dueAt}T23:59:59Z` : null,
      priority,
      assignee_id: assigneeIds[0] || null,
      list_id: listId,
      updated_at: new Date().toISOString(),
    };
    if (!navigator.onLine) {
      const { data: session } = await client.auth.getSession();
      const userId = session.session?.user?.id;
      if (!userId) {
        setNotice('Offline-Speichern ist nur mit einer bereits angemeldeten Sitzung möglich.');
        setSaving(false);
        return;
      }
      const key = `essentia.offline.${userId}.pending-card-creates`;
      let queue: Array<Record<string, unknown>> = [];
      try { queue = JSON.parse(window.localStorage.getItem(key) || '[]'); } catch {}
      queue.push({ id: card.id, operation: 'update', ...updates, assignee_ids: assigneeIds });
      try { window.localStorage.setItem(key, JSON.stringify(queue)); } catch {
        setNotice('Lokaler Speicher ist nicht verfügbar. Änderungen konnten nicht vorgemerkt werden.');
        setSaving(false);
        return;
      }
      const savedCard: Card = { ...card, ...updates };
      onSaved(savedCard);
      setNotice('Änderungen lokal gespeichert. Sie werden bei bestehender Internetverbindung synchronisiert.');
      setSaving(false);
      return;
    }
    const { data, error } = await client.from('cards').update({
      title: updates.title,
      description: updates.description,
      due_at: updates.due_at,
      priority: updates.priority,
      assignee_id: updates.assignee_id,
    }).eq('id', card.id).select().single();
    if (error || !data) {
      setNotice(error?.message ?? 'Aufgabe konnte nicht gespeichert werden.');
      setSaving(false);
      return;
    }
    let savedCard = data as Card;
    const { error: assignmentDeleteError } = await client.from('card_assignees').delete().eq('card_id', card.id);
    if (assignmentDeleteError) {
      setNotice(assignmentDeleteError.message);
      setSaving(false);
      return;
    }
    if (assigneeIds.length) {
      const { error: assignmentInsertError } = await client.from('card_assignees').insert(assigneeIds.map((user_id) => ({ card_id: card.id, user_id })));
      if (assignmentInsertError) {
        setNotice(assignmentInsertError.message);
        setSaving(false);
        return;
      }
    }
    if (listId !== card.list_id) {
      const { data: moved, error: moveError } = await client.rpc('move_card', { p_card_id: card.id, p_target_list_id: listId, p_before_card_id: null });
      if (moveError || !moved) {
        setNotice(moveError?.message ?? 'Status konnte nicht geändert werden. Die übrigen Änderungen wurden gespeichert.');
        onSaved(savedCard);
        setSaving(false);
        return;
      }
      savedCard = moved as Card;
    }
    onSaved(savedCard);
    setSaving(false);
  }
  async function addChecklistItem() { const client = supabase; if (!client || !checkTitle.trim()) return; const { data: session } = await client.auth.getSession(); const user = session.session?.user; if (!user) return setNotice('Bitte zuerst anmelden.'); const position = checklist.length ? Math.max(...checklist.map((item) => Number(item.position))) + 1 : 0; const { error } = await client.from('card_checklist_items').insert({ card_id: card.id, title: checkTitle.trim(), created_by: user.id, position }); if (error) setNotice(error.message); else { setCheckTitle(''); await loadChecklist(); } }
  async function toggleChecklistItem(item: CardChecklistItem) { const client = supabase; if (!client) return; const completed = !item.completed; setChecklist((items) => items.map((x) => x.id === item.id ? { ...x, completed } : x)); const { error } = await client.from('card_checklist_items').update({ completed, updated_at: new Date().toISOString() }).eq('id', item.id); if (error) { setNotice(error.message); await loadChecklist(); } }
  async function deleteChecklistItem(item: CardChecklistItem) { const client = supabase; if (!client || !window.confirm(`Punkt „${item.title}“ löschen?`)) return; const { error } = await client.from('card_checklist_items').delete().eq('id', item.id); if (error) setNotice(error.message); else setChecklist((items) => items.filter((x) => x.id !== item.id)); }
  async function addComment() { const client = supabase; if (!client || !comment.trim()) return; const { data: session } = await client.auth.getSession(); const user = session.session?.user; if (!user) return setNotice('Bitte zuerst anmelden.'); const { error } = await client.from('card_comments').insert({ card_id: card.id, author_id: user.id, body: comment.trim() }); if (error) setNotice(error.message); else { setComment(''); await loadComments(); } }
  async function uploadAttachment(event: ChangeEvent<HTMLInputElement>) { const client = supabase; const file = event.target.files?.[0]; event.target.value = ''; if (!client || !file) return; if (file.size > 50 * 1024 * 1024) return setNotice('Datei ist zu groß. Maximal 50 MB.'); setUploading(true); try { const { data: list, error: listError } = await client.from('lists').select('board_id').eq('id', card.list_id).single(); if (listError || !list) throw new Error('Board konnte nicht ermittelt werden.'); const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_'); const path = `${list.board_id}/${card.id}/${crypto.randomUUID()}-${safeName}`; const { error: uploadError } = await client.storage.from('card-attachments').upload(path, file, { contentType: file.type || 'application/octet-stream', upsert: false }); if (uploadError) throw uploadError; const { data: session } = await client.auth.getSession(); const user = session.session?.user; if (!user) throw new Error('Bitte zuerst anmelden.'); const { error: rowError } = await client.from('card_attachments').insert({ card_id: card.id, uploader_id: user.id, storage_path: path, file_name: file.name, mime_type: file.type || null, size_bytes: file.size }); if (rowError) { await client.storage.from('card-attachments').remove([path]); throw rowError; } await loadAttachments(); } catch (error: unknown) { setNotice(error instanceof Error ? error.message : 'Datei konnte nicht hochgeladen werden.'); } finally { setUploading(false); } }
  async function downloadAttachment(item: Attachment) { const client = supabase; if (!client) return; const { data, error } = await client.storage.from('card-attachments').createSignedUrl(item.storage_path, 120); if (error || !data?.signedUrl) return setNotice(error?.message ?? 'Download konnte nicht vorbereitet werden.'); window.open(data.signedUrl, '_blank', 'noopener,noreferrer'); }
  async function deleteAttachment(item: Attachment) { const client = supabase; if (!client || !window.confirm(`Datei „${item.file_name}“ löschen?`)) return; const { error: storageError } = await client.storage.from('card-attachments').remove([item.storage_path]); if (storageError) return setNotice(storageError.message); const { error } = await client.from('card_attachments').delete().eq('id', item.id); if (error) return setNotice(error.message); setAttachments((items) => items.filter((a) => a.id !== item.id)); }
  async function deleteCard() { const client = supabase; if (!client || !window.confirm(`Aufgabe „${card.title}“ wirklich löschen?`)) return; setDeleting(true); const { error } = await client.from('cards').delete().eq('id', card.id); if (error) { setNotice(error.message); setDeleting(false); return; } onDeleted(card.id); }
  return <div className={styles.backdrop} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className={styles.modal} role="dialog" aria-modal="true" aria-label="Aufgabe bearbeiten"><div className={styles.head}><div><p className="eyebrow">Aufgabe</p><h2>Aufgabe bearbeiten</h2></div><button className={styles.close} onClick={onClose} aria-label="Schließen">×</button></div><div className={styles.grid}><div className={styles.main}><label className={styles.field}><span>Titel</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label><label className={styles.field}><span>Beschreibung</span><textarea rows={6} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Was soll erledigt werden?" /></label><div className={styles.actions}><button className="primary" onClick={save} disabled={saving || !title.trim() || loadingLists}>{saving ? 'Speichern …' : 'Änderungen speichern'}</button><button className={styles.danger} onClick={deleteCard} disabled={deleting}>{deleting ? 'Löschen …' : 'Aufgabe löschen'}</button></div></div><aside className={styles.side}><label className={styles.field}><span>Status / Spalte</span><select value={listId} onChange={(e) => setListId(e.target.value)} disabled={loadingLists || lists.length === 0}>{lists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}</select></label><div className={styles.field}><span>Zuständig (Mehrfachauswahl)</span><div className={styles.assigneeList}><button type="button" className={styles.assigneeOption} onClick={() => setAssigneeIds([])} disabled={loadingMembers}>Niemand zugewiesen</button>{members.map((member) => <button type="button" key={member.user_id} className={`${styles.assigneeOption} ${assigneeIds.includes(member.user_id) ? styles.assigneeSelected : ''}`} onClick={() => toggleAssignee(member.user_id)} disabled={loadingMembers} aria-pressed={assigneeIds.includes(member.user_id)}><input type="checkbox" readOnly checked={assigneeIds.includes(member.user_id)} />{member.profile?.full_name || 'Teammitglied'}</button>)}</div><small className={styles.fieldHint}>{assigneeIds.length ? assigneeIds.length + ' Zuständige ausgewählt' : 'Keine Person zugewiesen'}</small></div><label className={styles.field}><span>Priorität</span><select value={priority} onChange={(e) => setPriority(e.target.value as CardPriority)}>{priorityOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><label className={styles.field}><span>Fällig am</span><input type="date" value={dueAt} onChange={(e) => setDueAt(e.target.value)} /></label></aside></div><div className={styles.comments}><div className={styles.commentsHead}><h3>Checkliste</h3><span>{checklist.length ? `${checklistDone}/${checklist.length}` : '0'}</span></div>{checklist.length > 0 && <div className={styles.checklistProgress}><div className={styles.checklistBar}><span style={{ width: `${(checklistDone / checklist.length) * 100}%` }} /></div><small>{Math.round((checklistDone / checklist.length) * 100)} % erledigt</small></div>}{loadingChecklist ? <p className={styles.muted}>Checkliste wird geladen …</p> : checklist.length === 0 ? <p className={styles.muted}>Noch keine Checklistenpunkte.</p> : <div className={styles.checklist}>{checklist.map((item) => <div className={`${styles.checkItem} ${item.completed ? styles.checkCompleted : ''}`} key={item.id}><label><input type="checkbox" checked={item.completed} onChange={() => toggleChecklistItem(item)} /><span>{item.title}</span></label><button className={styles.iconButton} onClick={() => deleteChecklistItem(item)} aria-label={`„${item.title}“ löschen`}>×</button></div>)}</div>}<div className={styles.checkForm}><input value={checkTitle} onChange={(e) => setCheckTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addChecklistItem(); } }} placeholder="Neuen Punkt hinzufügen …" /><button className="ghost" onClick={addChecklistItem} disabled={!checkTitle.trim()}>Hinzufügen</button></div><div className={styles.commentsHead}><h3>Dateien</h3><span>{attachments.length}</span></div><label className="ghost" style={{display:'inline-flex',alignItems:'center',gap:8,cursor:uploading?'wait':'pointer'}}><input type="file" onChange={uploadAttachment} disabled={uploading} style={{display:'none'}} />{uploading ? 'Upload läuft …' : 'Datei hinzufügen'}</label>{loadingAttachments ? <p className={styles.muted}>Dateien werden geladen …</p> : attachments.length === 0 ? <p className={styles.muted}>Noch keine Dateien.</p> : <div className={styles.commentList}>{attachments.map((item) => <article className={styles.comment} key={item.id}><div className={styles.commentMeta}>{formatSize(item.size_bytes)} · {new Date(item.created_at).toLocaleString('de-DE')}</div><div style={{display:'flex',justifyContent:'space-between',gap:12,alignItems:'center'}}><span>{item.file_name}</span><span style={{display:'flex',gap:6}}><button className="ghost" onClick={() => downloadAttachment(item)}>Öffnen</button><button className={styles.danger} onClick={() => deleteAttachment(item)}>Löschen</button></span></div></article>)}</div>}<div className={styles.commentsHead}><h3>Kommentare</h3><span>{comments.length}</span></div>{loadingComments ? <p className={styles.muted}>Kommentare werden geladen …</p> : comments.length === 0 ? <p className={styles.muted}>Noch keine Kommentare.</p> : <div className={styles.commentList}>{comments.map((item) => <article className={styles.comment} key={item.id}><div className={styles.commentMeta}>{authorNames[item.author_id] || 'Teammitglied'} · {new Date(item.created_at).toLocaleString('de-DE')}</div><div>{item.body}</div></article>)}</div>}<div className={styles.commentForm}><textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Kommentar schreiben …" /><button className="ghost" onClick={addComment} disabled={!comment.trim()}>Kommentar hinzufügen</button></div></div>{notice && <div className={styles.notice}><div className="notice">{notice}<button onClick={() => setNotice('')}>×</button></div></div>}</section></div>;
}
