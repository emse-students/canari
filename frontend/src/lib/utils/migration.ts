import { Log } from '$lib/utils/Log';
import type { IStorage } from '../db';
import { ACCOUNT_KEY } from './accountLocalKeys';

/**
 * One-time migration that copies conversation and message data stored in the old
 * localStorage format (`canari_conv_{userId}_{contactName}`) into the encrypted
 * IndexedDB storage layer.
 *
 * After a successful migration each key is removed from localStorage so the migration
 * runs only once per user per browser. If no matching keys are found the function
 * returns immediately without performing any work.
 */
export async function migrateFromLocalStorage(
  userId: string,
  deviceKeyB64: string,
  storage: IStorage,
  log: (msg: string) => void
) {
  if (!storage) return;

  const prefix = ACCOUNT_KEY.legacyConversation(userId, '');
  const keysToMigrate: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) keysToMigrate.push(key);
  }
  if (keysToMigrate.length === 0) return;

  log(`Migration de ${keysToMigrate.length} conversation(s) depuis localStorage…`);
  for (const key of keysToMigrate) {
    const saved = localStorage.getItem(key);
    if (!saved) continue;
    const contactName = key.substring(prefix.length);
    let data: any;
    try {
      data = JSON.parse(saved);
    } catch {
      continue;
    }

    try {
      await storage.saveConversation({
        id: contactName,
        name: data.name || contactName,
        lifecycle: data.isReady ? 'active' : 'pending',
        updatedAt: data.updatedAt || Date.now(),
      });
    } catch (e) {
      log(`⚠️ Conversation save failed for ${contactName}: ${e}`);
      continue;
    }

    for (const m of (data.messages || []) as any[]) {
      try {
        await storage.saveMessage(
          {
            id: m.id || crypto.randomUUID(),
            conversationId: contactName,
            senderId: m.senderId || '',
            content: m.content || '',
            timestamp: m.timestamp ? new Date(m.timestamp).getTime() : Date.now(),
            isDeleted: m.isDeleted === true ? true : undefined,
            isEdited: m.isEdited === true ? true : undefined,
          },
          deviceKeyB64
        );
      } catch (error) {
        Log.w('migration', 'a stored row could not be migrated - skipped', error);
      }
    }

    localStorage.removeItem(key);
  }
  log('Migration terminee [OK]');
}
