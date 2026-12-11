/** Browser-local CFP follows, isolated by server, signed-in account and database. */

import { useMemo, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';

import { resolveApiBase } from '@/lib/api/client';
import {
  parseStoredJson,
  readLocalStorageValue,
  writeLocalStorageValue,
} from '@/lib/browser-storage';

const FOLLOW_SCHEMA = z.array(z.string());
const FOLLOW_EVENT = 'litradar:cfp-follows';

/** Preserve both opaque identifiers even when they contain punctuation. */
export function cfpFollowId(catalogId: string, noticeId: string) {
  return JSON.stringify([catalogId, noticeId]);
}

/** Observe changes in this tab and other tabs without sharing account state. */
function subscribeToFollows(notify: () => void) {
  window.addEventListener('storage', notify);
  window.addEventListener(FOLLOW_EVENT, notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener(FOLLOW_EVENT, notify);
  };
}

/** Read only identifiers and report a failed write instead of claiming a successful follow. */
export function useCfpFollowing(userId: number | undefined, database: string) {
  const key =
    userId && database
      ? `litradar:cfp-follows:${JSON.stringify([resolveApiBase(), userId, database])}`
      : null;
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const raw = useSyncExternalStore(subscribeToFollows, () => key && readLocalStorageValue(key));
  const ids = useMemo(() => new Set(raw ? (parseStoredJson(raw, FOLLOW_SCHEMA) ?? []) : []), [raw]);

  /** Toggle a single follow or remove a confirmed list of stale identifiers. */
  function update(changes: string[], shouldFollow: boolean) {
    if (!key) return false;
    const next = new Set(ids);
    for (const id of changes) {
      if (shouldFollow) next.add(id);
      else next.delete(id);
    }
    const encoded = JSON.stringify([...next]);
    writeLocalStorageValue(key, encoded);
    const didSave = readLocalStorageValue(key) === encoded;
    setFailedKey(didSave ? null : key);
    window.dispatchEvent(new Event(FOLLOW_EVENT));
    return didSave;
  }

  return { ids, update, hasError: Boolean(key && key === failedKey) };
}
