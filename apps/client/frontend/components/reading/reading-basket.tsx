/**
 * A portable reading queue with explicit references for every cross-database action.
 */

import * as stylex from '@stylexjs/stylex';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { CheckedArticleDetailDialogContent } from '@/components/feature/article-detail-dialog-content';
import { invalidateFavoriteMemberships } from '@/components/feature/use-favorite-checks';
import {
  ArticleComparison,
  publicationDate,
  type ReadingReference,
} from '@/components/reading/article-comparison';
import { SelectionExport } from '@/components/reading/selection-export';
import { ArrowLeft, BookmarkCheck, X } from '@/components/ui/animated-icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { articleQuery, folderArticlePagesQuery, foldersQuery } from '@/lib/api';
import { apiClient, readData } from '@/lib/api/client';
import { getArticleDisplayTitle } from '@/lib/article-title';
import { useReadingBasket } from '@/lib/reading';
import { colors, shadows } from '@/lib/theme.stylex';

const BASKET_TARGET = createContext<((node: HTMLDivElement | null) => void) | null>(null);

/** Mount just the entry point here, keeping the dialog and batch operations alive across routes. */
export function BasketSlot({ label, showCount = true }: { label: string; showCount?: boolean }) {
  const attach = useContext(BASKET_TARGET);
  return attach ? (
    <div
      ref={attach}
      data-basket-slot={label}
      data-show-count={showCount}
      {...stylex.props(styles.slot)}
    />
  ) : null;
}

const PAGE_SIZE = 10;
const FAVORITE_BATCH_SIZE = 500;

/** Keep same-numbered articles from different indexes independent. */
function itemKey(item: ReadingReference) {
  return `${item.articleId}:${item.dbName}`;
}

/** Fetch metadata only while the row's page is open. */
function BasketRow({
  item,
  isSelected,
  isBusy,
  onToggle,
  onRemove,
}: {
  item: ReadingReference;
  isSelected: boolean;
  isBusy: boolean;
  onToggle: (checked: boolean) => void;
  onRemove: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const { data, isError, refetch } = useQuery({
    ...articleQuery(item.articleId, item.dbName),
    staleTime: 60_000,
  });
  const title = data ? getArticleDisplayTitle(data) : `文章 #${item.articleId}`;
  return (
    <li {...stylex.props(styles.row, isSelected && styles.selected)}>
      <Checkbox
        aria-label={`选择 ${title} · ${item.dbName}`}
        checked={isSelected}
        disabled={isBusy}
        onCheckedChange={onToggle}
      />
      <div {...stylex.props(styles.details)}>
        {data ? (
          <Dialog open={isOpen} onOpenChange={setIsOpen}>
            <DialogTrigger {...stylex.props(styles.rowTitle)}>{title}</DialogTrigger>
            {isOpen && <CheckedArticleDetailDialogContent article={data} dbName={item.dbName} />}
          </Dialog>
        ) : isError ? (
          <Button variant="ghost" size="sm" onClick={() => void refetch()}>
            读取失败，重试
          </Button>
        ) : (
          <p>正在读取文献…</p>
        )}
        <p {...stylex.props(styles.meta)}>
          {data?.retraction_dois?.length ? (
            <strong {...stylex.props(styles.error)}>已撤稿 · </strong>
          ) : null}
          {[item.dbName, data ? data.journal_title : title, data && publicationDate(data)]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <Button
        aria-label={`移出暂存篮 ${title} · ${item.dbName}`}
        title="移出暂存篮"
        variant="ghost"
        size="icon"
        disabled={isBusy}
        onClick={onRemove}
      >
        <X aria-hidden="true" />
      </Button>
    </li>
  );
}

/** Keep a fixed base while stepping through the remaining basket entries. */
function ComparisonView({
  items,
  base,
  candidate,
  onChange,
  onBack,
  isError,
}: {
  items: ReadingReference[];
  base: ReadingReference;
  candidate: ReadingReference;
  onChange: (base: ReadingReference, candidate: ReadingReference) => void;
  onBack: () => void;
  isError: boolean;
}) {
  const others = items.filter((item) => itemKey(item) !== itemKey(base));
  const index = others.findIndex((item) => itemKey(item) === itemKey(candidate));
  const previous = others[index - 1];
  const next = others[index + 1];
  return (
    <>
      <div>
        <div {...stylex.props(styles.compareHeader)}>
          <Button
            variant="ghost"
            size="sm"
            aria-label="返回暂存篮"
            title="返回暂存篮"
            xstyle={styles.back}
            onClick={onBack}
          >
            <ArrowLeft aria-hidden="true" />
            <span {...stylex.props(styles.backLabel)}>暂存篮</span>
          </Button>
          <DialogTitle xstyle={styles.compareTitle}>双篇对比</DialogTitle>
          <Button
            variant="outline"
            size="sm"
            xstyle={styles.swap}
            onClick={() => onChange(candidate, base)}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 8h17l-4-4M21 16H4l4 4" />
            </svg>
            交换基准
          </Button>
        </div>
        {isError && (
          <DialogDescription xstyle={styles.syncWarning}>
            同步失败，当前显示上一次的内容。
          </DialogDescription>
        )}
      </div>
      <div key={itemKey(candidate)} {...stylex.props(styles.scroll, styles.compareScroll)}>
        <ArticleComparison base={base} candidate={candidate} />
      </div>
      {others.length > 1 && (
        <div {...stylex.props(styles.pager, styles.comparePager)}>
          <Button
            size="sm"
            variant="outline"
            disabled={!previous}
            onClick={() => previous && onChange(base, previous)}
          >
            上一篇
          </Button>
          <output>
            候选 {index + 1} / {others.length}
          </output>
          <Button
            size="sm"
            variant="outline"
            disabled={!next}
            onClick={() => next && onChange(base, next)}
          >
            下一篇
          </Button>
        </div>
      )}
    </>
  );
}

/** Pick, compare, export and file staged articles while preserving partial failures. */
function BasketContent({
  items,
  remove,
  isError,
  target,
}: Pick<ReturnType<typeof useReadingBasket>, 'items' | 'remove' | 'isError'> & {
  target: HTMLDivElement | null;
}) {
  const queryClient = useQueryClient();
  const [isOpen, setIsOpen] = useState(false);
  const folders = useQuery({ ...foldersQuery(), enabled: isOpen });
  const [folderId, setFolderId] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [isComparing, setIsComparing] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  const available = new Map(items.map((item) => [itemKey(item), item]));
  const selected = selectedKeys.flatMap((key) => available.get(key) ?? []);
  const count = selected.length;
  const pageCount = Math.ceil(items.length / PAGE_SIZE);
  const page = Math.min(pageIndex, Math.max(0, pageCount - 1));
  const rows = items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const folder = folders.data?.find((entry) => String(entry.id) === folderId);
  const save = useMutation({
    mutationFn: async ({
      references,
      target,
    }: {
      references: ReadingReference[];
      target: number;
    }) => {
      const failed: string[] = [];
      let added = 0;
      for (let offset = 0; offset < references.length; offset += FAVORITE_BATCH_SIZE) {
        if (!isMounted.current) break;
        const batch = references.slice(offset, offset + FAVORITE_BATCH_SIZE);
        try {
          const result = readData(
            await apiClient.POST('/api/favorites/folders/{folder_id}/articles/bulk', {
              params: { path: { folder_id: target } },
              body: {
                articles: batch.map(({ articleId, dbName }) => ({
                  article_id: articleId,
                  db_name: dbName,
                })),
              },
            }),
          );
          added += result.added;
        } catch {
          failed.push(...references.slice(offset).map(itemKey));
          break;
        }
      }
      await Promise.all([
        invalidateFavoriteMemberships(queryClient),
        queryClient.invalidateQueries({ queryKey: foldersQuery().queryKey }),
        queryClient.invalidateQueries({ queryKey: folderArticlePagesQuery(target).queryKey }),
      ]);
      return { failed, added, count: references.length };
    },
    onSuccess: ({ failed }) => setSelectedKeys(failed),
  });

  /** Update selected entries in click order so the first choice becomes the baseline. */
  function changeSelection(keys: string[]) {
    save.reset();
    setSelectedKeys(keys);
  }

  const [base, candidate] = selected;
  const isAllSelected = count === items.length;
  const isPairOpen = isComparing && Boolean(base && candidate);
  const trigger = (
    <DialogTrigger
      aria-label={`${target ? target.dataset.basketSlot + '，' : ''}已暂存 ${items.length} 篇`}
      render={
        <Button
          variant={target ? 'ghost' : 'outline'}
          xstyle={target ? styles.inlineLauncher : styles.launcher}
        />
      }
    >
      <BookmarkCheck aria-hidden="true" />
      {target ? (
        <>
          {target.dataset.basketSlot}
          {target.dataset.showCount === 'true' && (
            <span {...stylex.props(styles.count)}>{items.length}</span>
          )}
        </>
      ) : (
        <>已暂存 {items.length} 篇</>
      )}
    </DialogTrigger>
  );
  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      {target ? createPortal(trigger, target) : trigger}
      <DialogContent xstyle={[styles.dialog, isPairOpen && styles.comparison]}>
        {isPairOpen ? (
          <ComparisonView
            items={items}
            base={base}
            candidate={candidate}
            isError={isError}
            onChange={(first, second) => changeSelection([itemKey(first), itemKey(second)])}
            onBack={() => setIsComparing(false)}
          />
        ) : (
          <>
            <div {...stylex.props(styles.header)}>
              <DialogTitle>暂存篮 · {items.length} 篇</DialogTitle>
              <DialogDescription>
                {isError
                  ? '同步失败，当前显示上一次的内容。'
                  : '勾选两篇即可对比，先选的一篇固定在左侧。'}
              </DialogDescription>
            </div>

            <div {...stylex.props(styles.toolbar)}>
              <Button
                variant="ghost"
                size="sm"
                disabled={save.isPending}
                onClick={() => changeSelection(isAllSelected ? [] : items.map(itemKey))}
              >
                {isAllSelected ? '清空选择' : '全选'}
              </Button>
              <span {...stylex.props(styles.meta)}>已选 {count} 篇</span>
              <Button
                size="sm"
                variant="outline"
                disabled={count !== 2 || save.isPending}
                onClick={() => setIsComparing(true)}
              >
                对比 2 篇
              </Button>
            </div>
            <ul key={page} {...stylex.props(styles.scroll)}>
              {rows.map((item) => {
                const key = itemKey(item);
                return (
                  <BasketRow
                    key={key}
                    item={item}
                    isSelected={selectedKeys.includes(key)}
                    isBusy={save.isPending}
                    onToggle={(checked) =>
                      changeSelection(
                        checked
                          ? [...selectedKeys, key]
                          : selectedKeys.filter((value) => value !== key),
                      )
                    }
                    onRemove={() => {
                      changeSelection(selectedKeys.filter((value) => value !== key));
                      remove(item.dbName, item.articleId);
                    }}
                  />
                );
              })}
            </ul>
            <div {...stylex.props(styles.actions)}>
              {pageCount > 1 && (
                <div {...stylex.props(styles.pager)}>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={page === 0}
                    onClick={() => setPageIndex(page - 1)}
                  >
                    上一页
                  </Button>
                  <output>
                    {page + 1} / {pageCount}
                  </output>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={page >= pageCount - 1}
                    onClick={() => setPageIndex(page + 1)}
                  >
                    下一页
                  </Button>
                </div>
              )}
              {folders.isError ? (
                <Button variant="ghost" size="sm" onClick={() => void folders.refetch()}>
                  收藏夹加载失败，重试
                </Button>
              ) : folders.data?.length === 0 ? (
                <p {...stylex.props(styles.meta)}>请先在「收藏」中新建收藏夹。</p>
              ) : null}
              <div {...stylex.props(styles.toolbar)}>
                <Select
                  items={
                    folders.data?.map((entry) => ({
                      label: entry.name,
                      value: String(entry.id),
                    })) ?? []
                  }
                  value={folder ? folderId : ''}
                  onValueChange={(value) => {
                    save.reset();
                    setFolderId(value);
                  }}
                  disabled={!folders.data?.length || save.isPending}
                >
                  <SelectTrigger size="sm" aria-label="暂存文献的目标收藏夹" xstyle={styles.folder}>
                    <SelectValue placeholder="选择收藏夹" />
                  </SelectTrigger>
                  <SelectContent>
                    {folders.data?.map((entry) => (
                      <SelectItem key={entry.id} value={String(entry.id)}>
                        {entry.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  size="sm"
                  disabled={!count || !folder || save.isPending}
                  onClick={() => {
                    if (folder) save.mutate({ target: folder.id, references: selected });
                  }}
                >
                  {save.isPending ? '收藏中…' : '加入收藏'}
                </Button>
                <SelectionExport
                  articles={selected.map((item) => ({
                    article_id: item.articleId,
                    db_name: item.dbName,
                  }))}
                />
              </div>
              {save.data &&
                (save.data.failed.length > 0 ? (
                  <p role="alert" {...stylex.props(styles.error)}>
                    已新增 {save.data.added} 篇。还有 {save.data.failed.length}{' '}
                    篇未确认收藏，已保留勾选，可重试。
                  </p>
                ) : (
                  <output>
                    已收藏 {save.data.count} 篇，其中新增 {save.data.added}{' '}
                    篇。文献仍保留在暂存篮中。
                  </output>
                ))}
              {save.error && (
                <p role="alert" {...stylex.props(styles.error)}>
                  {save.error.message}
                </p>
              )}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Share one basket across workspaces and place its trigger inside the active header when available. */
export function ReadingBasket({ children }: { children?: ReactNode }) {
  const basket = useReadingBasket();
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <BASKET_TARGET.Provider value={setTarget}>
      {children}
      {basket.items.length > 0 && (
        <BasketContent
          target={target}
          items={basket.items}
          remove={basket.remove}
          isError={basket.isError}
        />
      )}
    </BASKET_TARGET.Provider>
  );
}

const styles = stylex.create({
  slot: {
    flexShrink: 0,
    marginInlineStart: 'auto',
    display: { default: 'flex', ':empty': 'none' },
  },
  inlineLauncher: {
    height: { default: '2.75rem', '@media (min-width: 48rem)': '2rem' },
    paddingInline: '0.375rem',
    fontSize: '13px',
    gap: '0.375rem',
    color: colors.primaryText,
  },
  count: {
    paddingInline: '0.3125rem',
    borderRadius: '5px',
    backgroundColor: colors.info,
    color: colors.infoForeground,
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
  },
  launcher: {
    position: 'fixed',
    right: '1rem',
    bottom: {
      default: 'calc(4.5rem + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))',
      '@media (min-width: 48rem)': '1.25rem',
    },
    zIndex: 25,
    boxShadow: shadows.overlay,
    borderRadius: '24px',
    color: colors.primaryText,
    height: '2.75rem',
  },
  dialog: {
    display: 'grid',
    gridTemplateRows: 'auto auto minmax(5.5rem, 1fr) auto',
    overflowY: 'auto',
    gridTemplateColumns: 'minmax(0, 1fr)',
    width: 'calc(100vw - 1rem)',
    maxWidth: { default: '100%', '@media (min-width: 48rem)': '65rem' },
    maxHeight:
      'calc(100dvh - 2rem - var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) - var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))',
    padding: { default: '0.75rem', '@media (min-width: 40rem)': '1.25rem' },
    gap: '0.75rem',
  },
  comparison: { padding: 0, gap: 0, gridTemplateRows: 'auto minmax(5.5rem, 1fr) auto' },
  compareHeader: {
    display: 'flex',
    alignItems: 'center',
    minHeight: { default: '4.75rem', '@media (min-width: 48rem)': '4.5rem' },
    paddingInlineStart: { default: '0.5rem', '@media (min-width: 40rem)': '1rem' },
    paddingInlineEnd: '4.25rem',
    gap: '0.5rem',
  },
  back: { color: colors.mutedForeground, minWidth: '2.75rem', minHeight: '2.75rem' },
  backLabel: { display: { default: 'none', '@media (min-width: 32rem)': 'inline' } },
  compareTitle: {
    fontSize: { default: '1rem', '@media (min-width: 40rem)': '1.125rem' },
    paddingInlineStart: '0.75rem',
    borderInlineStartWidth: '1px',
    borderInlineStartStyle: 'solid',
    borderColor: colors.border,
    whiteSpace: 'nowrap',
  },
  swap: {
    marginInlineStart: 'auto',
    minHeight: { default: '2.75rem', '@media (min-width: 48rem)': '2.25rem' },
  },
  syncWarning: { paddingInline: '1.25rem', paddingBottom: '0.75rem', color: colors.destructive },
  compareScroll: { scrollbarGutter: 'auto' },
  comparePager: {
    paddingBlock: '0.75rem',
    paddingInline: '1.25rem',
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    borderColor: colors.border,
  },
  header: { paddingRight: '2.5rem', overflowWrap: 'anywhere' },
  toolbar: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' },
  pager: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.5rem',
    fontSize: '13px',
  },
  scroll: {
    overflowY: 'auto',
    minHeight: '0px',
    overscrollBehavior: 'contain',
    scrollbarGutter: 'stable',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.75rem',
    paddingBlock: '0.75rem',
    paddingInline: '0.5rem',
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    borderColor: colors.border,
  },
  rowTitle: {
    display: 'block',
    width: '100%',
    textAlign: 'left',
    fontSize: '14px',
    fontWeight: 700,
    lineHeight: 1.5,
    cursor: 'pointer',
    color: { default: colors.foreground, ':hover': colors.primaryText },
  },
  details: { minWidth: '0px', flexGrow: 1, overflowWrap: 'anywhere' },
  selected: { backgroundColor: `color-mix(in oklab, ${colors.info} 55%, transparent)` },
  meta: { fontSize: '12px', color: colors.mutedForeground, lineHeight: 1.65 },
  actions: { display: 'grid', gap: '0.5rem', fontSize: '13px' },
  folder: { minWidth: '0px', flexGrow: 1, flexBasis: '10rem' },
  error: { color: colors.destructive },
});
