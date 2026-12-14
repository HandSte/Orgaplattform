'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import WorkspaceModulePage from '@/components/WorkspaceModulePage';
import { supabase } from '@/lib/supabase-browser';
import type { Board } from '@/lib/types';

export default function SettingsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [boards, setBoards] = useState<Board[]>([]);
  const [boardId, setBoardId] = useState('');
  const [boardName, setBoardName] = useState('');
  const [description, setDescription] = useState('');
  const [notice, setNotice] = useState('');
  const [errorDialog, setErrorDialog] = useState('');
  const [busy, setBusy] = useState(false);

  const board = boards.find((item) => item.id === boardId);
  const canEdit = !!board && board.owner_id === userId;
  const [boardRole, setBoardRole] = useState<string | null>(null);
  const canDelete = !!board && (board.owner_id === userId || boardRole === 'admin');

  async function load() {
    if (!supabase) return;
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    if (!user) return;
    setUserId(user.id);
    setEmail(user.email ?? '');
    const { data: profile } = await supabase.from('profiles').select('full_name').eq('id', user.id).maybeSingle();
    setName(profile?.full_name ?? '');
    const { data, error } = await supabase.from('boards').select('*').order('updated_at', { ascending: false });
    if (error) {
      setNotice(error.message);
      return;
    }
    setBoards((data ?? []) as Board[]);
    setBoardId(data?.[0]?.id ?? '');
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (!board) {
      setBoardRole(null);
      return;
    }
    setBoardName(board.name);
    setDescription(board.description ?? '');
    void (async () => {
      if (!supabase) return;
      const { data } = await supabase.from('board_members').select('role').eq('board_id', board.id).eq('user_id', userId ?? '').maybeSingle();
      setBoardRole(data?.role ?? null);
    })();
  }, [board, userId]);

  async function saveProfile() {
    if (!supabase || !userId) return;
    setBusy(true);
    const { error } = await supabase.from('profiles').update({ full_name: name.trim() || null, updated_at: new Date().toISOString() }).eq('id', userId);
    setNotice(error?.message ?? 'Profil gespeichert.');
    setBusy(false);
  }

  async function deleteBoard() {
    if (!supabase || !board || !canDelete || busy) return;
    if (!window.confirm('Board „' + board.name + '“ wirklich löschen? Alle Listen, Aufgaben und zugehörigen Inhalte werden entfernt.')) return;
    setBusy(true);
    const { error } = await supabase.from('boards').delete().eq('id', board.id);
    if (error) {
      setNotice(error.message);
      setErrorDialog(error.message);
    } else {
      const remaining = boards.filter((item) => item.id !== board.id);
      setBoards(remaining);
      setBoardId(remaining[0]?.id ?? '');
      setNotice('Board wurde gelöscht.');
    }
    setBusy(false);
  }

  async function saveBoard() {
    if (!supabase || !board || !canEdit || busy) return;
    const cleanName = boardName.trim();
    const normalize = (value: string) => value.normalize('NFKC').replace(/\\s+/g, ' ').trim().toLocaleLowerCase('de-DE');

    const duplicate = boards.some((item) => item.id !== board.id && normalize(item.name) === normalize(cleanName));
    if (duplicate) {
      const message = 'Dieser Boardname ist für diesen Besitzer bereits vorhanden. Bitte wähle einen anderen Namen.';
      setNotice(message);
      setErrorDialog(message);
      return;
    }

    setBusy(true);
    const { data, error } = await supabase.from('boards')
      .update({ name: cleanName || board.name, description: description.trim() || null, updated_at: new Date().toISOString() })
      .eq('id', board.id)
      .select()
      .single();

    if (error) {
      setNotice(error.message);
      setErrorDialog(error.message.includes('Boardname') || error.code === '23505'
        ? 'Dieser Boardname ist für diesen Besitzer bereits vorhanden. Bitte wähle einen anderen Namen.'
        : error.message);
    } else {
      setBoards((current) => current.map((item) => item.id === board.id ? data as Board : item));
      setNotice('Board gespeichert.');
    }
    setBusy(false);
  }

  return (
    <WorkspaceModulePage title="Einstellungen" eyebrow="Konto" active="Einstellungen" description="Profil, Boards und persönliche Einstellungen zentral verwalten.">
      <section className="settings-grid">
        <div className="settings-card">
          <p className="eyebrow">Mein Profil</p>
          <h2>Persönliche Daten</h2>
          <label className="settings-field"><span>E-Mail</span><input value={email} readOnly /></label>
          <label className="settings-field"><span>Name</span><input value={name} onChange={(event) => setName(event.target.value)} placeholder="Vor- und Nachname" /></label>
          <button className="primary" onClick={saveProfile} disabled={busy}>Profil speichern</button>
        </div>
        <div className="settings-card">
          <p className="eyebrow">Board</p>
          <h2>Board-Einstellungen</h2>
          <label className="settings-field"><span>Board</span><select value={boardId} onChange={(event) => setBoardId(event.target.value)}>{boards.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          <label className="settings-field"><span>Name</span><input value={boardName} onChange={(event) => setBoardName(event.target.value)} disabled={!canEdit} /></label>
          <label className="settings-field"><span>Beschreibung</span><textarea rows={5} value={description} onChange={(event) => setDescription(event.target.value)} disabled={!canEdit} /></label>
          <button className="primary" onClick={saveBoard} disabled={busy || !canEdit}>Board speichern</button>
          {!canEdit && <p className="settings-hint">Nur der Eigentümer kann Board-Einstellungen ändern.</p>}
          {canDelete && <div className="settings-danger-zone"><h3>Board löschen</h3><p>Administratoren können auch Boards löschen, die von einer anderen Person erstellt wurden.</p><button className="danger" onClick={deleteBoard} disabled={busy}>Board endgültig löschen</button></div>}
        </div>
        {notice && <div className="notice settings-notice">{notice}<button onClick={() => setNotice('')}>×</button></div>}
      </section>
      {errorDialog && typeof document !== 'undefined' && createPortal(
        <div role="alertdialog" aria-modal="true" aria-labelledby="settings-error-title" onClick={() => setErrorDialog('')} style={{ position: 'fixed', inset: 0, zIndex: 2147483647, background: 'rgba(20, 28, 23, 0.48)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <div onClick={(event) => event.stopPropagation()} style={{ width: '100%', maxWidth: 440, background: '#fff', color: '#26332b', borderRadius: 14, padding: 28, boxShadow: '0 20px 70px rgba(0,0,0,.28)' }}>
            <p style={{ margin: '0 0 8px', fontSize: 11, fontWeight: 700, letterSpacing: 1.2, textTransform: 'uppercase', color: '#607567' }}>Hinweis</p>
            <h2 id="settings-error-title" style={{ margin: '0 0 12px', fontSize: 22 }}>Speichern nicht möglich</h2>
            <p style={{ margin: '0 0 24px', lineHeight: 1.5 }}>{errorDialog}</p>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}><button className="primary" autoFocus onClick={() => setErrorDialog('')}>Verstanden</button></div>
          </div>
        </div>,
        document.body
      )}
    </WorkspaceModulePage>
  );
}
