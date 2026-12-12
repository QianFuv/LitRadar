/** Account-scoped article marks and cross-database citation downloads. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { $api, apiClient, readData, readDownloadFilename } from '@/lib/api/client';

import type { Article, CitationFormat, FavoriteArticleRef } from '@/lib/api/types';
import { useAuth } from '@/lib/auth-context';
import type { components } from '@/lib/generated/api-schema';

type ReadingState = components['schemas']['FavoriteReadingState'];
type ReadingUpdate = components['schemas']['FavoriteReadingUpdate'];

const PENDING_BATCHES = new Map<
  string,
  { ids: string[]; result: Promise<Map<string, ReadingState>> }
>();

/** Combine rows mounted during one render into a bounded request per account and index. */
async function readFlags(userId: number, dbName: string, articleId: string) {
  const key = JSON.stringify([userId, dbName]);
  let batch = PENDING_BATCHES.get(key);
  if (!batch) {
    const ids: string[] = [];
    const result = Promise.resolve().then(async () => {
      if (PENDING_BATCHES.get(key)?.ids === ids) PENDING_BATCHES.delete(key);
      const rows = readData(
        await apiClient.POST('/api/reading/check', {
          body: { db_name: dbName, article_ids: ids },
        }),
      );
      return new Map(rows.map((row) => [row.article_id, row]));
    });
    batch = { ids, result };
    PENDING_BATCHES.set(key, batch);
  }
  batch.ids.push(articleId);
  if (batch.ids.length === 500) PENDING_BATCHES.delete(key);
  return (
    (await batch.result).get(articleId) ?? {
      article_id: articleId,
      db_name: dbName,
      is_read: false,
      is_saved: false,
    }
  );
}

/** Keep delayed responses from one session out of a different user's view. */
function readingKey(userId: number | undefined, dbName: string, articleId: string) {
  return [
    ...$api.queryOptions('post', '/api/reading/check', {
      body: { db_name: dbName, article_ids: [articleId] },
    }).queryKey,
    userId,
  ] as const;
}

/** Publish the server's merged flags, then refresh the basket on membership changes. */
function useReadingUpdate(userId: number | undefined) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: ReadingUpdate) =>
      readData(await apiClient.PUT('/api/reading', { body })),
    onSuccess: async (row, update) => {
      const queryKey = readingKey(userId, row.db_name, row.article_id);
      await client.cancelQueries({ queryKey });
      client.setQueryData(queryKey, row);
      if (update.is_saved !== undefined) {
        await client.invalidateQueries({
          queryKey: $api.queryOptions('get', '/api/reading/basket').queryKey,
        });
      }
    },
  });
}

/** Read and change flags for one article without marking automatic selections as read. */
export function useReading(article: Article, dbName: string) {
  const { user } = useAuth();
  const articleId = article.article_id;
  const flags = useQuery({
    queryKey: readingKey(user?.id, dbName, articleId),
    queryFn: () => readFlags(user!.id, dbName, articleId),
    enabled: Boolean(user && dbName),
    staleTime: 30_000,
    refetchOnWindowFocus: 'always',
  });
  const update = useReadingUpdate(user?.id);
  const reference = { db_name: dbName, article_id: articleId };
  return {
    isRead: flags.data?.is_read ?? false,
    isSaved: flags.data?.is_saved ?? false,
    isPending: update.isPending || flags.isLoading,
    isError: flags.isError || update.isError,
    setRead: (value: boolean) => update.mutateAsync({ ...reference, is_read: value }),
    setSaved: (value: boolean) => update.mutateAsync({ ...reference, is_saved: value }),
  };
}

/** Refresh saved references on return from another device, without fetching article bodies. */
export function useReadingBasket() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: [...$api.queryOptions('get', '/api/reading/basket').queryKey, user?.id],
    queryFn: async ({ signal }) => readData(await apiClient.GET('/api/reading/basket', { signal })),
    enabled: Boolean(user),
    staleTime: 15_000,
    refetchOnWindowFocus: 'always',
  });
  const update = useReadingUpdate(user?.id);
  return {
    items: (query.data ?? []).map((row) => ({ dbName: row.db_name, articleId: row.article_id })),
    isLoading: query.isLoading,
    isError: query.isError || update.isError,
    remove: (dbName: string, articleId: string) =>
      update.mutate({ db_name: dbName, article_id: articleId, is_saved: false }),
  };
}

/** Export only the selected references in their supplied order. */
export async function downloadReadingExport(
  articles: FavoriteArticleRef[],
  format: CitationFormat,
) {
  const result = await apiClient.POST('/api/reading/export', {
    body: { articles, format },
    parseAs: 'blob',
  });
  const extensions = { bibtex: 'bib', ris: 'ris', endnote: 'xml' };
  return {
    blob: readData(result),
    filename: readDownloadFilename(result.response) ?? `selection.${extensions[format]}`,
  };
}
