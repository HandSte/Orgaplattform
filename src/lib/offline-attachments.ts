import type { SupabaseClient } from '@supabase/supabase-js';

export type OfflineAttachment = {
  id: string;
  card_id: string;
  board_id: string;
  uploader_id: string;
  file_name: string;
  mime_type: string | null;
  size_bytes: number;
  created_at: string;
  blob: Blob;
};

const DB_NAME = 'essentia-offline-files';
const STORE_NAME = 'attachments';
const DB_VERSION = 2;

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB ist nicht verfügbar.'));
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('card_id', 'card_id', { unique: false });
      }
      const store = request.transaction?.objectStore(STORE_NAME);
      if (store && !store.indexNames.contains('uploader_id')) store.createIndex('uploader_id', 'uploader_id', { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Lokaler Dateispeicher konnte nicht geöffnet werden.'));
  });
}

export async function saveOfflineAttachment(item: OfflineAttachment): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Datei konnte lokal nicht gespeichert werden.'));
    tx.onabort = () => reject(tx.error ?? new Error('Lokaler Speichervorgang wurde abgebrochen.'));
  });
  db.close();
}

export async function getOfflineAttachments(cardId: string, userId: string): Promise<OfflineAttachment[]> {
  const db = await openDatabase();
  const items = await new Promise<OfflineAttachment[]>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).index('card_id').getAll(cardId);
    request.onsuccess = () => resolve(request.result as OfflineAttachment[]);
    request.onerror = () => reject(request.error ?? new Error('Lokale Dateien konnten nicht geladen werden.'));
  });
  db.close();
  return items.filter((item) => item.uploader_id === userId).sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function getAllOfflineAttachments(userId: string): Promise<OfflineAttachment[]> {
  const db = await openDatabase();
  const items = await new Promise<OfflineAttachment[]>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).index('uploader_id').getAll(userId);
    request.onsuccess = () => resolve(request.result as OfflineAttachment[]);
    request.onerror = () => reject(request.error ?? new Error('Lokale Dateien konnten nicht geladen werden.'));
  });
  db.close();
  return items.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export async function removeOfflineAttachmentsForBoard(boardId: string, userId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const item = cursor.value as OfflineAttachment;
      if (item.board_id === boardId && item.uploader_id === userId) cursor.delete();
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Lokale Board-Dateien konnten nicht gelöscht werden.'));
    tx.onabort = () => reject(tx.error ?? new Error('Lokaler Löschvorgang wurde abgebrochen.'));
  });
  db.close();
}

export async function removeOfflineAttachment(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Lokale Datei konnte nicht gelöscht werden.'));
  });
  db.close();
}

export async function syncOfflineAttachments(client: SupabaseClient, userId: string, cardId?: string): Promise<{ synced: number; error: string | null }> {
  const db = await openDatabase();
  const items = await new Promise<OfflineAttachment[]>((resolve, reject) => {
    const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll();
    request.onsuccess = () => resolve(request.result as OfflineAttachment[]);
    request.onerror = () => reject(request.error ?? new Error('Lokale Upload-Warteschlange konnte nicht gelesen werden.'));
  });
  db.close();
  let synced = 0;
  for (const item of items.filter((entry) => entry.uploader_id === userId && (!cardId || entry.card_id === cardId))) {
    const safeName = item.file_name.replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${item.board_id}/${item.card_id}/${item.id}-${safeName}`;
    const { data: existingRow, error: lookupError } = await client
      .from('card_attachments')
      .select('id')
      .eq('id', item.id)
      .maybeSingle();
    if (lookupError) return { synced, error: lookupError.message };
    if (existingRow) {
      await removeOfflineAttachment(item.id);
      synced += 1;
      continue;
    }
    let { error: uploadError } = await client.storage.from('card-attachments').upload(path, item.blob, {
      contentType: item.mime_type || 'application/octet-stream',
      upsert: false,
    });
    if (uploadError && /already exists|duplicate/i.test(uploadError.message)) {
      const { error: removeError } = await client.storage.from('card-attachments').remove([path]);
      if (removeError) return { synced, error: removeError.message };
      const retry = await client.storage.from('card-attachments').upload(path, item.blob, {
        contentType: item.mime_type || 'application/octet-stream',
        upsert: false,
      });
      uploadError = retry.error;
    }
    if (uploadError) return { synced, error: uploadError.message };
    const { error: rowError } = await client.from('card_attachments').insert({
      id: item.id,
      card_id: item.card_id,
      uploader_id: userId,
      storage_path: path,
      file_name: item.file_name,
      mime_type: item.mime_type,
      size_bytes: item.size_bytes,
      created_at: item.created_at,
    });
    if (rowError) return { synced, error: rowError.message };
    await removeOfflineAttachment(item.id);
    synced += 1;
  }
  return { synced, error: null };
}
