/**
 * Search composition rendered inside the shared reading workspace.
 */

import { AnnouncementToasts } from '@/components/announcement-toasts';
import { useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import {
  useUpdateWorkspaceSearch,
  WORKSPACE_ROUTE_ID,
  type WorkspaceSearch,
} from '@/lib/search-params';
import { useSelectedDatabase } from '@/lib/selected-database';
import { useQueryClient } from '@tanstack/react-query';
import { journalOptionsQuery } from '@/lib/api';
import { saveFilterChange, searchFacets } from '@/components/feature/search-history';
import { ReaderPlaceholder } from '@/components/feature/reader-placeholder';
import { ResultsList } from '@/components/feature/results-list';
import { SearchBar } from '@/components/feature/search-bar';
import { SearchFilters } from '@/components/feature/search-filters';
import { WorkspaceShell } from '@/components/feature/workspace-shell';
import * as stylex from '@stylexjs/stylex';

/**
 * Render the article search field, filter pills, announcements, results, and reading desk.
 *
 * @returns Search view inside the shared workspace shell.
 */
export function SearchWorkspaceView() {
  const database = useSelectedDatabase();
  const search = useSearch({ from: WORKSPACE_ROUTE_ID });
  const updateSearch = useUpdateWorkspaceSearch();
  const queryClient = useQueryClient();
  const [previous, setPrevious] = useState<{ database: string; search: WorkspaceSearch }>();
  if (previous && (database !== previous.database || search.q !== previous.search.q)) {
    setPrevious(undefined);
  }

  /** Restore the last set of facets while leaving unrelated navigation state intact. */
  function undoFilter() {
    if (!previous) return;
    const filters = searchFacets(previous.search);
    saveFilterChange(
      search,
      filters,
      database,
      queryClient.getQueryData(journalOptionsQuery(database).queryKey),
    );
    void updateSearch((current) => ({ ...current, ...filters }));
    setPrevious(undefined);
  }

  return (
    <WorkspaceShell
      listLabel="检索结果"
      emphasis="list"
      canResize
      shouldAutoSelectFirst
      header={
        <div>
          <SearchBar xstyle={styles.searchWorkspaceViewDivItem} hasSyntaxAssist />
          <SearchFilters
            xstyle={styles.searchWorkspaceViewDivItem}
            onBeforeChange={(snapshot) => setPrevious({ database, search: snapshot })}
          />
        </div>
      }
      readerPlaceholder={
        <ReaderPlaceholder
          title="选择一篇文献开始阅读"
          description="点击左侧列表中的文献，摘要、访问入口与收藏操作会显示在这里。"
        />
      }
    >
      <AnnouncementToasts />
      <ResultsList onUndoFilter={previous ? undoFilter : undefined} />
    </WorkspaceShell>
  );
}

const styles = stylex.create({
  searchWorkspaceViewDivItem: {
    marginBottom: {
      default: null,
      ':not(:last-child)': '0.75rem',
    },
  },
});
