/** A single narrow-screen sheet for consecutive articles in the current workspace. */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useTransientState } from '@/lib/use-transient-state';
import { useQuery } from '@tanstack/react-query';
import * as stylex from '@stylexjs/stylex';
import { ArticleDetailDialogContent } from '@/components/feature/article-detail-dialog-content';
import { FavoriteButton } from '@/components/feature/favorite-button';
import { ArrowDown, ArrowUp } from '@/components/ui/animated-icons';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { favoriteCheckQuery } from '@/lib/api';
import { colors } from '@/lib/theme.stylex';

type Page = {
  trigger: HTMLElement;
  detail: ComponentProps<typeof ArticleDetailDialogContent>;
};

type ReadingPage = Page & { neighbors: ReturnType<typeof getNeighbors> };

const MOBILE_READER = createContext<((page: Page) => void) | null>(null);

type ReadingChange = (value: boolean) => Promise<unknown>;
type ReadingNotice = { message: string; undo?: () => void };
const READING_FEEDBACK = createContext<
  ((change: ReadingChange, value: boolean, message: string) => void) | null
>(null);

/** Share one undo action across the workspace, including articles removed from the list. */
export function useReadingFeedback() {
  return useContext(READING_FEEDBACK);
}

/** Keep responses from earlier gestures from replacing the most recent undo action. */
function ReadingFeedback({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useTransientState<ReadingNotice | null>(null, 5000);
  const lastAction = useRef(0);

  /** Wait for the server before offering to restore the previous flag. */
  async function apply(change: ReadingChange, value: boolean, message?: string) {
    const sequence = ++lastAction.current;
    setNotice(null);
    try {
      await change(value);
      if (sequence !== lastAction.current) return;
      setNotice(
        message ? { message, undo: () => void apply(change, !value) } : { message: '已撤销' },
      );
    } catch {
      if (sequence === lastAction.current) setNotice({ message: '操作未完成，请重试' });
    }
  }
  return (
    <READING_FEEDBACK.Provider value={apply}>
      {children}
      {notice &&
        createPortal(
          <div {...stylex.props(styles.feedback)}>
            <output>{notice.message}</output>
            {notice.undo && (
              <Button variant="ghost" size="sm" xstyle={styles.undo} onClick={notice.undo}>
                撤销
              </Button>
            )}
          </div>,
          document.body,
        )}
    </READING_FEEDBACK.Provider>
  );
}

/** Hand the workspace a row's current details when opening or changing articles. */
export function useMobileArticleReader() {
  return useContext(MOBILE_READER);
}

/** Keep the sheet mounted across page changes, with the current row as the close target. */
export function MobileArticleReader({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const [page, setPage] = useState<ReadingPage | null>(null);
  const openPage = useCallback((next: Page) => {
    setPage({ ...next, neighbors: getNeighbors(next.trigger) });
  }, []);
  const trigger = page?.trigger;
  if (!enabled && page) setPage(null);

  useEffect(() => {
    const list = trigger?.closest('[data-slot="workspace-list"]');
    if (!trigger || !list) return;
    trigger.scrollIntoView?.({ block: 'nearest' });
    const observer = new MutationObserver(() => {
      const neighbors = getNeighbors(trigger);
      setPage((prior) => {
        if (!prior || prior.trigger !== trigger) return prior;
        if (!trigger.isConnected) return null;
        if (
          prior.neighbors.next === neighbors.next &&
          prior.neighbors.previous === neighbors.previous &&
          prior.neighbors.more === neighbors.more
        )
          return prior;
        return { ...prior, neighbors };
      });
    });
    observer.observe(list, {
      childList: true,
      subtree: true,
      attributeFilter: ['data-reader-more'],
    });
    const current = getNeighbors(trigger);
    if (!current.next) current.more?.dispatchEvent(new Event('reader-load-more'));
    return () => observer.disconnect();
  }, [trigger]);

  return (
    <MOBILE_READER.Provider value={enabled ? openPage : null}>
      <Dialog
        open={enabled && page !== null}
        onOpenChange={(open) => {
          if (!open) setPage(null);
        }}
      >
        <ReadingFeedback>{children}</ReadingFeedback>
        {enabled && page && (
          <ArticleDetailDialogContent
            {...page.detail}
            returnFocus={page.trigger}
            footer={<ReaderFooter page={page} />}
          />
        )}
      </Dialog>
    </MOBILE_READER.Provider>
  );
}

/** Follow the rendered list order, including newly revealed pages and mixed-database folders. */
function getNeighbors(trigger: HTMLElement) {
  const list = trigger.closest('[data-slot="workspace-list"]');
  const rows = Array.from(list?.querySelectorAll<HTMLElement>('[data-mobile-article]') ?? []);
  const index = rows.indexOf(trigger);
  return {
    previous: rows[index - 1],
    next: index < 0 ? undefined : rows[index + 1],
    more: list?.querySelector<HTMLElement>('[data-reader-more="true"]'),
  };
}

/** Read adjacent rows directly from the same list that handles keyboard navigation. */
function ReaderFooter({ page }: { page: ReadingPage }) {
  const { neighbors, detail } = page;
  const {
    article,
    dbName,
    initialFolderIds,
    favoriteToggleFolderId,
    isFavoriteStatePending,
    isFavoriteStateUnavailable,
  } = detail;
  const membership = useQuery({
    ...favoriteCheckQuery(article.article_id, dbName),
    enabled: Boolean(isFavoriteStatePending),
    staleTime: 5 * 60 * 1000,
  });

  return (
    <fieldset aria-label="连续阅读" {...stylex.props(styles.footer)}>
      <Button
        variant="ghost"
        size="sm"
        xstyle={styles.step}
        disabled={!neighbors.previous}
        onClick={() => neighbors.previous?.click()}
      >
        <ArrowUp aria-hidden="true" xstyle={styles.icon} />
        上一篇
      </Button>
      {isFavoriteStatePending && membership.isPending ? (
        <Button variant="ghost" size="sm" disabled>
          加载收藏…
        </Button>
      ) : (
        <FavoriteButton
          key={`${dbName}::${article.article_id}`}
          articleId={article.article_id}
          dbName={dbName}
          initialFolderIds={membership.data?.map((item) => item.folder_id) ?? initialFolderIds}
          isFavoriteStateUnavailable={isFavoriteStateUnavailable || membership.isError}
          toggleFolderId={favoriteToggleFolderId}
        />
      )}
      <Button
        variant="ghost"
        size="sm"
        xstyle={styles.step}
        disabled={!neighbors.next && !neighbors.more}
        onClick={() => {
          if (neighbors.next) neighbors.next.click();
          else neighbors.more?.dispatchEvent(new Event('reader-load-more'));
        }}
      >
        {neighbors.next || !neighbors.more ? '下一篇' : '加载更多'}
        <ArrowDown aria-hidden="true" xstyle={styles.icon} />
      </Button>
    </fieldset>
  );
}

const styles = stylex.create({
  feedback: {
    display: 'flex',
    alignItems: 'center',
    gap: '1rem',
    justifyContent: 'space-between',
    position: 'fixed',
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 40,
    bottom: {
      default: 'calc(4.5rem + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))',
      '@media (min-width: 48rem)': '1.25rem',
    },
    width: { default: 'calc(100% - 2rem)', '@media (min-width: 40rem)': '20rem' },
    paddingInline: '1rem',
    minHeight: '3rem',
    borderRadius: '10px',
    fontSize: '13px',
    backgroundColor: colors.foreground,
    color: colors.background,
  },
  undo: {
    height: '2.75rem',
    fontWeight: 700,
    color: colors.background,
    backgroundColor: {
      default: 'transparent',
      ':hover': `color-mix(in oklab, ${colors.background} 12%, transparent)`,
    },
  },
  footer: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexShrink: 0,
    minInlineSize: 0,
    paddingInline: '0.5rem',
    paddingTop: '0.25rem',
    paddingBottom:
      'calc(0.25rem + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))',
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    borderTopColor: colors.border,
  },
  step: {
    height: '2.75rem',
    gap: '0.375rem',
  },
  icon: {
    width: '1rem',
    height: '1rem',
  },
});
