/**
 * Personal reading desk for stored recommendation batches and the cross-device reading basket.
 */

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import * as stylex from '@stylexjs/stylex';

import { ArticleDialogCard } from '@/components/feature/article-dialog-card';
import { ArticleListSkeleton } from '@/components/feature/article-list-card';
import { useVisiblePageList } from '@/components/feature/use-visible-page-list';
import { WorkspaceShell } from '@/components/feature/workspace-shell';
import { Button } from '@/components/ui/button';
import { BasketSlot } from '@/components/reading/reading-basket';
import { SECTIONED_DIALOG_RETURN_FOCUS_ATTRIBUTE } from '@/components/feature/sectioned-dialog';
import {
  Bell,
  CalendarDays,
  Folder,
  MoreHorizontal,
  SlidersHorizontal,
} from '@/components/ui/animated-icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { StateMessage } from '@/components/ui/state-message';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { articleQuery, favoriteCheckQuery, trackingStatusQuery } from '@/lib/api';
import { recommendationBatchesQuery, type RecommendationBatch } from '@/lib/api/radar';
import { useReadingBasket } from '@/lib/reading';
import { colors, lineHeights } from '@/lib/theme.stylex';

type RadarSource = 'recommendations' | 'basket';
type ReadingItem = { dbName: string; articleId: string };

const PAGE_SIZE = 6;
const BATCH_DATE = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const DELIVERY_LABELS = {
  not_sent: '未外发',
  sent: '已发送至 PushPlus',
  unknown: 'PushPlus 结果待核实',
} as const;

/** Format completion in the reader's local time while retaining the source database. */
function batchLabel(batch: RecommendationBatch) {
  return `${BATCH_DATE.format(batch.finished_at * 1000)} · ${batch.trigger === 'manual' ? '手动推送' : '自动推送'} · ${batch.db_name.replace(/\.sqlite$/, '')}`;
}

/** Open the shared article reader with the current user's actual folder memberships. */
function RadarArticle({ articleId, dbName }: ReadingItem) {
  const article = useQuery({ ...articleQuery(articleId, dbName), staleTime: 5 * 60 * 1000 });
  const membership = useQuery({
    ...favoriteCheckQuery(articleId, dbName),
    staleTime: 5 * 60 * 1000,
  });
  if (article.isPending) return <ArticleListSkeleton count={1} />;
  if (article.isError) {
    return (
      <div {...stylex.props(styles.row, styles.inset)}>
        <span>
          无法读取 {dbName} 中的文章 #{articleId}
        </span>
        <Button size="sm" variant="outline" onClick={() => void article.refetch()}>
          重试
        </Button>
      </div>
    );
  }
  return (
    <ArticleDialogCard
      article={article.data}
      dbName={dbName}
      initialFolderIds={membership.data?.map((item) => item.folder_id) ?? []}
      isFavoriteStatePending={membership.isPending}
      isFavoriteStateUnavailable={membership.isError}
    />
  );
}

/** Bound metadata requests to the visible part of the active batch or basket. */
function RadarArticles({ items, listKey }: { items: ReadingItem[]; listKey: string }) {
  const loadedPages = Math.ceil(items.length / PAGE_SIZE);
  const { visiblePages, loadMoreRef } = useVisiblePageList({
    listKey,
    loadedPages,
    scrollContainerId: 'results-scroll-container',
  });
  return (
    <>
      {items.slice(0, visiblePages * PAGE_SIZE).map((item) => (
        <RadarArticle key={`${item.dbName}::${item.articleId}`} {...item} />
      ))}
      {visiblePages < loadedPages && <div ref={loadMoreRef} {...stylex.props(styles.sentinel)} />}
    </>
  );
}

/** Present one persisted summary and distinguish message delivery from folder writes. */
function RecommendationResults({
  batches,
  selectedId,
  onSelect,
}: {
  batches: RecommendationBatch[];
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  const batch = batches.find((item) => item.id === selectedId) ?? batches[0];
  if (!batch) {
    return (
      <StateMessage
        title="还没有推荐记录"
        description="设置研究方向后，自动推送和手动推送选中的文献会出现在这里。"
        action={
          <Button asChild size="sm" variant="outline">
            <Link to="/" search={{ view: 'radar', settings: 'tracking' }}>
              设置研究方向
            </Link>
          </Button>
        }
      />
    );
  }
  const options = batches.map((item) => ({ value: item.id, label: batchLabel(item) }));
  return (
    <>
      <section aria-label="推荐批次" {...stylex.props(styles.inset, styles.batch)}>
        {batches.length > 1 ? (
          <Select items={options} value={batch.id} onValueChange={onSelect}>
            <SelectTrigger aria-label="切换推荐批次" xstyle={styles.select}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="start">
              {options.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <p {...stylex.props(styles.caption)}>{batchLabel(batch)}</p>
        )}
        <div {...stylex.props(styles.row, styles.caption)}>
          <strong {...stylex.props(styles.highlight)}>选中 {batch.article_ids.length} 篇</strong>
          <span>写入文件夹 {batch.folder_synced_count} 篇</span>
          <span {...stylex.props(batch.pushplus_status === 'unknown' && styles.warning)}>
            {DELIVERY_LABELS[batch.pushplus_status]}
          </span>
        </div>
        {batch.summary.trim() && (
          <section aria-label="AI 综述" {...stylex.props(styles.summary)}>
            <h2 {...stylex.props(styles.caption, styles.highlight)}>AI 综述</h2>
            <p {...stylex.props(styles.prose)}>{batch.summary}</p>
          </section>
        )}
      </section>
      <RadarArticles
        listKey={batch.id}
        items={batch.article_ids.map((articleId) => ({ dbName: batch.db_name, articleId }))}
      />
    </>
  );
}

/** Show stored recommendations without calling a model or dispatching a delivery. */
export function RadarWorkspaceView() {
  const [source, setSource] = useState<RadarSource>('recommendations');
  const [selectedId, setSelectedId] = useState('');
  const batches = useQuery(recommendationBatchesQuery());
  const tracking = useQuery(trackingStatusQuery());
  const basket = useReadingBasket();
  const folder = tracking.data?.tracking_folder;
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const isBasket = source === 'basket';
  const isLoading = isBasket ? basket.isLoading : batches.isPending;
  const isError = isBasket ? basket.isError : batches.isError;

  return (
    <WorkspaceShell
      listLabel="今日雷达"
      emphasis="list"
      shouldAutoSelectFirst
      readerPlaceholder={null}
      header={
        <div {...stylex.props(styles.header)}>
          <div {...stylex.props(styles.row, styles.between)}>
            <h1 {...stylex.props(styles.title)}>今日雷达</h1>
            <div {...stylex.props(styles.tools)}>
              <Link
                to="/"
                search={{ view: 'radar', settings: 'tracking' }}
                {...stylex.props(styles.link)}
              >
                <SlidersHorizontal aria-hidden="true" xstyle={styles.icon} />
                追踪设置
              </Link>
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={menuTrigger}
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="更多雷达操作"
                      title="更多雷达操作"
                      xstyle={styles.more}
                    />
                  }
                >
                  <MoreHorizontal aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    render={
                      <Link
                        to="/"
                        search={{ view: 'radar', settings: 'notifications' }}
                        onClick={(event) => {
                          if (
                            event.button === 0 &&
                            !event.ctrlKey &&
                            !event.metaKey &&
                            !event.altKey &&
                            !event.shiftKey
                          )
                            menuTrigger.current?.setAttribute(
                              SECTIONED_DIALOG_RETURN_FOCUS_ATTRIBUTE,
                              '',
                            );
                        }}
                      />
                    }
                  >
                    <Bell aria-hidden="true" />
                    通知与推送
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem render={<Link to="/" search={{ view: 'weekly-updates' }} />}>
                    <CalendarDays aria-hidden="true" />
                    期刊周报
                  </DropdownMenuItem>
                  {folder && (
                    <DropdownMenuItem
                      render={<Link to="/" search={{ view: 'favorites', folder: folder.id }} />}
                    >
                      <Folder aria-hidden="true" />
                      追踪文件夹
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
          <div {...stylex.props(styles.row, styles.between)}>
            <ToggleGroup
              aria-label="阅读来源"
              value={source}
              onValueChange={setSource}
              xstyle={styles.sources}
              indicatorXstyle={styles.indicator}
            >
              <ToggleGroupItem value="recommendations" xstyle={styles.source}>
                文献推荐
              </ToggleGroupItem>
              <ToggleGroupItem value="basket" xstyle={styles.source}>
                暂存{!basket.isLoading && !basket.isError && ` ${basket.items.length}`}
              </ToggleGroupItem>
            </ToggleGroup>
            <BasketSlot label="管理暂存" showCount={false} />
          </div>
        </div>
      }
    >
      {isLoading ? (
        <ArticleListSkeleton count={3} />
      ) : isError ? (
        <StateMessage
          tone="danger"
          title={isBasket ? '暂时无法读取暂存文献' : '暂时无法读取推荐记录'}
          action={
            !isBasket && (
              <Button size="sm" variant="outline" onClick={() => void batches.refetch()}>
                重试
              </Button>
            )
          }
        />
      ) : isBasket ? (
        basket.items.length ? (
          <RadarArticles items={basket.items} listKey="basket" />
        ) : (
          <StateMessage
            title="暂存中还没有文献"
            description="在文献列表中点暂存，即可在其他设备上继续阅读。"
            action={
              <Button asChild variant="outline" size="sm">
                <Link to="/" search={{}}>
                  检索文献
                </Link>
              </Button>
            }
          />
        )
      ) : (
        <RecommendationResults
          batches={batches.data ?? []}
          selectedId={selectedId}
          onSelect={setSelectedId}
        />
      )}
    </WorkspaceShell>
  );
}

const styles = stylex.create({
  header: {
    display: 'grid',
    marginTop: '-0.5rem',
    marginBottom: '-0.75rem',
    gap: '0.25rem',
    paddingInline: { default: '0.25rem', '@media (min-width: 40rem)': '0.5rem' },
  },
  tools: { display: 'flex', alignItems: 'center', gap: '0.5rem' },
  icon: { width: '0.9375rem', height: '0.9375rem' },
  more: {
    color: colors.mutedForeground,
    width: { default: '2.75rem', '@media (min-width: 48rem)': '2rem' },
    height: { default: '2.75rem', '@media (min-width: 48rem)': '2rem' },
  },
  sources: { borderWidth: 0, padding: 0, gap: '1.25rem' },
  indicator: {
    backgroundColor: colors.primary,
    borderRadius: 0,
    top: 'auto',
    left: 0,
    right: 0,
    bottom: 0,
    height: '2px',
  },
  source: {
    fontSize: '13px',
    height: '2.75rem',
    paddingInline: 0,
    borderRadius: 0,
    color: {
      default: colors.mutedForeground,
      ':is([data-checked])': colors.primaryText,
      ':hover': {
        default: null,
        '@media (hover: hover)': {
          default: colors.foreground,
          ':is([data-checked])': colors.primaryText,
        },
      },
    },
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    columnGap: '1rem',
    rowGap: '0.25rem',
  },
  between: { justifyContent: 'space-between' },
  title: {
    fontSize: '1.125rem',
    fontWeight: 700,
    lineHeight: lineHeights.textLg,
  },
  link: {
    display: 'inline-flex',
    gap: '0.375rem',
    alignItems: 'center',
    minHeight: { default: '2.75rem', '@media (min-width: 48rem)': '2rem' },
    fontSize: '13px',
    color: { default: colors.mutedForeground, ':hover': colors.primaryText },
    textDecoration: { default: 'none', ':hover': 'underline' },
  },
  inset: {
    paddingBlock: '1rem',
    paddingInline: { default: '1.25rem', '@media (min-width: 40rem)': '1.75rem' },
    overflowWrap: 'anywhere',
  },
  batch: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: '0.75rem',
    borderBottomStyle: 'solid',
    borderBottomWidth: '1px',
    borderBottomColor: colors.border,
  },
  select: {
    width: 'fit-content',
    maxWidth: '100%',
    minWidth: '0px',
    fontSize: '13px',
  },
  caption: {
    fontSize: '0.75rem',
    lineHeight: 1.625,
    color: colors.mutedForeground,
  },
  highlight: { color: colors.primaryText },
  warning: { color: colors.warningForeground },
  summary: {
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: '2px',
    borderInlineStartColor: colors.primary,
    paddingInlineStart: '0.875rem',
  },
  prose: {
    marginTop: '0.25rem',
    lineHeight: 1.85,
    fontSize: '14px',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  sentinel: { height: '1px' },
});
