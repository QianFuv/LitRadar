/** Local search history with restorable, database-scoped article filters. */

import { z } from 'zod';
import { getAreaDisplayName } from '@/lib/area-labels';
import {
  readLocalStorageValue,
  removeLocalStorageValue,
  writeLocalStorageValue,
  parseStoredJson,
} from '@/lib/browser-storage';
import { JOURNAL_RATING_SYSTEMS, readJournalRatings } from '@/lib/journal-ratings';
import { WORKSPACE_SEARCH_SCHEMA, type WorkspaceSearch } from '@/lib/search-params';
import { isString } from '@/lib/type-guards';

const SEARCH_HISTORY_KEY = 'litradar:v1:search_history';
const WEEKLY_HISTORY_KEY = 'litradar:v1:weekly_search_history';
const LEGACY_SEARCH_HISTORY_KEY = 'search_history';
const ENTRY_SCHEMA = z.object({
  query: z.string(),
  database: z.string().optional(),
  filters: WORKSPACE_SEARCH_SCHEMA.optional(),
  journalTitle: z.string().optional(),
});
const HISTORY_SCHEMA = z.array(z.union([z.string(), ENTRY_SCHEMA]));

/** One submitted query. Text-only entries reuse the current search scope. */
export type SearchEntry = z.output<typeof ENTRY_SCHEMA>;

/** Keep only article facets, explicitly resetting every absent selection on restore. */
export function searchFacets(search: WorkspaceSearch) {
  return {
    area: search.area?.length ? search.area : undefined,
    journal_id: search.journal_id?.length ? search.journal_id : undefined,
    month_range: search.month_range,
    ...readJournalRatings(search),
  };
}

/** Group grades within each system while keeping independent systems distinct. */
export function ratingLabels(search: WorkspaceSearch) {
  return JOURNAL_RATING_SYSTEMS.flatMap(({ key, label }) => {
    const grades = search[key];
    return grades?.length ? [`${label} ${grades.join('/')}`] : [];
  });
}

/** Record a journal's readable title alongside its stable ID, without extra requests. */
export function articleSearchEntry(
  query: string,
  search: WorkspaceSearch,
  database: string,
  journals?: readonly { journal_id: string; title?: string | null }[],
): SearchEntry {
  const filters = searchFacets(search);
  const id = filters.journal_id?.[0];
  const journalTitle = id
    ? journals?.find((journal) => journal.journal_id === id)?.title
    : undefined;
  return { query, database, filters, journalTitle: journalTitle ?? undefined };
}

/** Summarize each restored condition in the search suggestions. */
export function historyLabels({ database, filters, journalTitle }: SearchEntry): string[] {
  if (!filters || !database) return [];
  const labels = [database.replace(/\.sqlite$/, '')];
  if (filters.month_range) labels.push(filters.month_range.replace('..', ' – '));
  labels.push(...ratingLabels(filters));
  if (filters.journal_id?.length) {
    const count = filters.journal_id.length;
    labels.push(
      journalTitle ? journalTitle + (count > 1 ? ` +${count - 1}` : '') : `${count} 本期刊`,
    );
  }
  if (filters.area?.length) labels.push(filters.area.map(getAreaDisplayName).join(' / '));
  return labels;
}

/** Identify distinct scopes for the same terms without depending on display labels. */
export function historyKey(entry: SearchEntry): string {
  return JSON.stringify([
    entry.query,
    entry.database,
    entry.filters && searchFacets(entry.filters),
  ]);
}

/** Keep weekly terms separate from database-scoped article searches. */
export function clearSearchHistory(isWeekly: boolean) {
  removeLocalStorageValue(isWeekly ? WEEKLY_HISTORY_KEY : SEARCH_HISTORY_KEY);
  if (!isWeekly) removeLocalStorageValue(LEGACY_SEARCH_HISTORY_KEY);
}

/** Read validated entries, accepting previous text-only local histories. */
export function getSearchHistory(isWeekly: boolean): SearchEntry[] {
  const key = isWeekly ? WEEKLY_HISTORY_KEY : SEARCH_HISTORY_KEY;
  const stored = readLocalStorageValue(key);
  const raw = stored ?? (!isWeekly && readLocalStorageValue(LEGACY_SEARCH_HISTORY_KEY));
  if (!raw) return [];
  const entries = parseStoredJson(raw, HISTORY_SCHEMA);
  if (!entries) {
    clearSearchHistory(isWeekly);
    return [];
  }
  if (!stored) {
    writeLocalStorageValue(key, raw);
    removeLocalStorageValue(LEGACY_SEARCH_HISTORY_KEY);
  }
  return entries.map((item) => (isString(item) ? { query: item } : item));
}

/** Record one submission, preserving different searches that share the same text. */
export function saveSearchHistory(entry: SearchEntry, isWeekly: boolean, replacedKey?: string) {
  const key = historyKey(entry);
  const retained = getSearchHistory(isWeekly).filter((previous) => {
    const previousKey = historyKey(previous);
    return previousKey !== key && previousKey !== replacedKey;
  });
  const history = [entry, ...retained].slice(0, 10);
  writeLocalStorageValue(
    isWeekly ? WEEKLY_HISTORY_KEY : SEARCH_HISTORY_KEY,
    JSON.stringify(history),
  );
  return history;
}

/** Update a submitted search as its facets change without filling history with intermediate clicks. */
export function saveFilterChange(
  before: WorkspaceSearch,
  after: WorkspaceSearch,
  database: string,
  journals: Parameters<typeof articleSearchEntry>[3],
) {
  if (!before.q || !database) return;
  const current = articleSearchEntry(before.q, before, database);
  const latest = getSearchHistory(false)[0];
  if (latest && historyKey(latest) === historyKey(current)) {
    saveSearchHistory(
      articleSearchEntry(before.q, after, database, journals),
      false,
      historyKey(current),
    );
  }
}
