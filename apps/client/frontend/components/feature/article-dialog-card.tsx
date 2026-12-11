/**
 * Keyboard-accessible article rows that open in the docked reader or a detail sheet.
 */

import {
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type TouchEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { BaseUIEvent } from '@base-ui/react/types';

import {
  ArticleDetailDialogContent,
  ArticleDetailPane,
} from '@/components/feature/article-detail-dialog-content';
import { ArticleListCard } from '@/components/feature/article-list-card';
import { useMobileArticleReader } from '@/components/feature/mobile-article-reader';
import {
  READER_ITEM_ATTRIBUTE,
  useArticleReader,
} from '@/components/feature/article-reader-context';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { Bookmark, BookmarkCheck, BookOpen, CheckCircle2 } from '@/components/ui/animated-icons';
import { Button } from '@/components/ui/button';
import { type Article } from '@/lib/api';
import { getArticleDisplayTitle, hasArticleTitle } from '@/lib/article-title';
import { useReading } from '@/lib/reading';
import { useTransientState } from '@/lib/use-transient-state';
import * as stylex from '@stylexjs/stylex';
import { colors } from '@/lib/theme.stylex';

type ArticleDialogCardProps = {
  article: Article;
  dbName: string;
  title?: ReactNode;
  preview?: ReactNode;
  initialFolderIds?: number[];
  isFavoriteStatePending?: boolean;
  isFavoriteStateUnavailable?: boolean;
  /** Folder whose membership the favorite button toggles directly. */
  favoriteToggleFolderId?: number;
  extraActions?: ReactNode;
  leading?: ReactNode;
  triggerRef?: Ref<HTMLDivElement>;
  xstyle?: stylex.StyleXStyles;
};

/** Check whether a long press or drag selected text within this article row. */
function hasSelectedText(trigger: HTMLElement): boolean {
  const selection = window.getSelection();
  return Boolean(
    selection &&
    !selection.isCollapsed &&
    (trigger.contains(selection.anchorNode) || trigger.contains(selection.focusNode)),
  );
}

type Action = 'save' | 'read';

/** Keep native text selection, vertical scrolling, pinch zoom and system edge gestures intact. */
function useArticleSwipe(onSwipe: (action: Action) => void) {
  const start = useRef<{ x: number; y: number; time: number } | null>(null);
  const swipeTime = useRef<number | null>(null);

  /** Track only single-finger touches that start away from the screen edges. */
  function onTouchStart(event: TouchEvent<HTMLElement>) {
    swipeTime.current = null;
    const touch = event.touches[0];
    start.current =
      event.touches.length === 1 &&
      touch.clientX >= 24 &&
      touch.clientX <= window.innerWidth - 24 &&
      !hasSelectedText(event.currentTarget)
        ? { x: touch.clientX, y: touch.clientY, time: event.timeStamp }
        : null;
  }

  /** Abandon a vertical drag even if the finger later travels sideways. */
  function onTouchMove(event: TouchEvent<HTMLElement>) {
    const origin = start.current;
    if (!origin) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || Math.abs(touch.clientY - origin.y) > 30) {
      start.current = null;
    }
  }

  /** Commit a deliberate horizontal stroke, suppressing its following synthetic click. */
  function onTouchEnd(event: TouchEvent<HTMLElement>) {
    const origin = start.current;
    start.current = null;
    if (
      !origin ||
      event.touches.length ||
      event.timeStamp - origin.time > 600 ||
      hasSelectedText(event.currentTarget)
    )
      return;
    const touch = event.changedTouches[0];
    const distance = touch.clientX - origin.x;
    if (Math.abs(distance) < 60 || Math.abs(touch.clientY - origin.y) > 30) return;
    swipeTime.current = event.timeStamp;
    onSwipe(distance < 0 ? 'save' : 'read');
  }

  return {
    shouldIgnoreClick: (time: number) =>
      swipeTime.current !== null && time - swipeTime.current < 500,
    handlers: {
      onTouchStart,
      onTouchMove,
      onTouchEnd,
      onTouchCancel: () => {
        start.current = null;
      },
    },
  };
}

/**
 * Render a selectable article row that fills the docked reader or opens a detail sheet.
 *
 * @param props - Article row and detail configuration.
 * @returns Article row with its detail surface.
 */
export function ArticleDialogCard({
  article,
  dbName,
  title,
  preview,
  initialFolderIds = [],
  isFavoriteStatePending = false,
  isFavoriteStateUnavailable = false,
  favoriteToggleFolderId,
  extraActions,
  leading,
  triggerRef,
  xstyle,
}: ArticleDialogCardProps) {
  const reader = useArticleReader();
  const openMobile = useMobileArticleReader();
  const [open, setOpen] = useState(false);
  const [matchRequest, setMatchRequest] = useState<number>();
  const matchSequence = useRef(0);
  const reading = useReading(article, dbName);
  const [undo, setUndo] = useTransientState<{ action: Action; previous: boolean } | null>(
    null,
    5000,
  );

  /** Swiping assigns a state; the two accessible controls can also clear it. */
  function changeState(action: Action, value: boolean) {
    const previous = action === 'save' ? reading.isSaved : reading.isRead;
    if (reading.isPending || value === previous) return;
    if (action === 'save') reading.setSaved(value);
    else reading.setRead(value);
    setUndo({ action, previous });
  }

  const canUndo =
    undo &&
    !reading.isPending &&
    undo.previous !== (undo.action === 'save' ? reading.isSaved : reading.isRead);
  const swipe = useArticleSwipe((action) => changeState(action, true));
  const itemKey = `${dbName}::${article.article_id}`;
  const readerNode = reader?.isDocked ? reader.readerNode : null;
  const isDocked = readerNode !== null;
  const isSelected = isDocked && reader?.selectedKey === itemKey;
  const release = reader?.release;
  const displayTitle = getArticleDisplayTitle(article);
  const resolvedTitle = hasArticleTitle(article) ? (title ?? displayTitle) : displayTitle;
  const resolvedPreview = preview ?? article.abstract;
  const detailProps = {
    article,
    dbName,
    matchRequest,
    initialFolderIds,
    isFavoriteStatePending,
    isFavoriteStateUnavailable,
    favoriteToggleFolderId,
    extraActions,
  };

  useEffect(() => () => release?.(itemKey), [itemKey, release]);

  /**
   * Select the row in the docked reader, or let the dialog trigger open the sheet unless the
   * click only ends a text selection.
   *
   * @param event - Click on the row trigger.
   */
  function handleClick(event: BaseUIEvent<MouseEvent<HTMLElement>>): void {
    if (
      event.detail > 0 &&
      (swipe.shouldIgnoreClick(event.timeStamp) || hasSelectedText(event.currentTarget))
    ) {
      event.preventDefault();
    }
    if (!event.defaultPrevented) {
      const isMatch =
        event.target instanceof Element && event.target.closest('[data-match-excerpt]');
      const request = isMatch ? ++matchSequence.current : undefined;
      setMatchRequest(request);
      if (openMobile) {
        event.preventDefault();
        openMobile({
          trigger: event.currentTarget,
          detail: { ...detailProps, matchRequest: request },
        });
      }
    }
    if (!event.defaultPrevented && isDocked && reader) {
      event.preventDefault();
      reader.select(itemKey);
    }
    if (event.defaultPrevented) {
      event.preventBaseUIHandler();
    }
  }

  const row = (
    <div
      data-selected={isSelected ? 'true' : 'false'}
      {...stylex.props(
        styles.articleDialogCardDiv,
        stylex.defaultMarker(),
        isSelected && styles.selected,
        xstyle,
      )}
    >
      {leading && <div {...stylex.props(styles.articleDialogCardDiv2)}>{leading}</div>}
      <DialogTrigger
        nativeButton={false}
        onClick={handleClick}
        render={
          <div
            ref={triggerRef}
            {...{ [READER_ITEM_ATTRIBUTE]: '' }}
            {...swipe.handlers}
            data-mobile-article={openMobile ? '' : undefined}
            data-selected={isSelected ? 'true' : 'false'}
            aria-current={isSelected ? 'true' : undefined}
            {...stylex.props(styles.articleDialogCardDiv3)}
          />
        }
      >
        <span {...stylex.props(styles.visuallyHidden)}>查看文章详情：</span>
        <ArticleListCard
          title={resolvedTitle}
          authors={article.authors}
          journalTitle={article.journal_title}
          volume={article.volume}
          number={article.number}
          date={article.date}
          preview={resolvedPreview}
          openAccess={article.open_access}
          inPress={article.in_press}
          xstyle={[styles.content, leading ? styles.articleDialogCardArticleListCardLeading : null]}
        />
      </DialogTrigger>
      <div {...stylex.props(styles.actions)}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={reading.isSaved ? '取消暂存' : '暂存'}
          title={reading.isSaved ? '取消暂存' : '暂存'}
          aria-pressed={reading.isSaved}
          disabled={reading.isPending}
          xstyle={[styles.action, reading.isSaved && styles.active]}
          onClick={() => changeState('save', !reading.isSaved)}
        >
          {reading.isSaved ? (
            <BookmarkCheck aria-hidden="true" xstyle={styles.icon} />
          ) : (
            <Bookmark aria-hidden="true" xstyle={styles.icon} />
          )}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={reading.isRead ? '标为未读' : '标为已读'}
          title={reading.isRead ? '标为未读' : '标为已读'}
          aria-pressed={reading.isRead}
          disabled={reading.isPending}
          xstyle={[styles.action, reading.isRead && styles.active]}
          onClick={() => changeState('read', !reading.isRead)}
        >
          {reading.isRead ? (
            <CheckCircle2 aria-hidden="true" xstyle={styles.icon} />
          ) : (
            <BookOpen aria-hidden="true" xstyle={styles.icon} />
          )}
        </Button>
        {reading.isError ? (
          <output title="阅读状态同步失败，请重试" {...stylex.props(styles.failure)}>
            同步失败
          </output>
        ) : (
          canUndo && (
            <Button
              variant="ghost"
              size="xs"
              xstyle={[styles.action, styles.active]}
              onClick={() => {
                if (undo.action === 'save') reading.setSaved(undo.previous);
                else reading.setRead(undo.previous);
                setUndo(null);
              }}
            >
              撤销
            </Button>
          )
        )}
      </div>
    </div>
  );

  if (openMobile) return row;
  return (
    <Dialog open={open && !isDocked} onOpenChange={setOpen}>
      {row}
      {open && !isDocked && <ArticleDetailDialogContent {...detailProps} />}
      {isSelected && readerNode && createPortal(<ArticleDetailPane {...detailProps} />, readerNode)}
    </Dialog>
  );
}

const styles = stylex.create({
  selected: {
    boxShadow: `inset 3px 0 ${colors.primary}`,
  },
  content: {
    paddingRight: {
      default: '0.25rem',
      '@media (min-width: 40rem)': '0.25rem',
    },
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    flexDirection: 'column',
    paddingTop: '0.625rem',
    paddingRight: { default: '0.25rem', '@media (min-width: 40rem)': '0.875rem' },
  },
  icon: { width: '1rem', height: '1rem' },
  action: {
    width: '2.75rem',
    height: '2.75rem',
    color: colors.mutedForeground,
    paddingInline: '0px',
  },
  active: { color: colors.primaryText },
  failure: {
    color: colors.destructive,
    fontSize: '0.6875rem',
    maxWidth: '2.75rem',
    textAlign: 'center',
  },
  visuallyHidden: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
  },
  articleDialogCardDiv: {
    position: 'relative',
    display: 'flex',
    alignItems: 'flex-start',
    borderBottomStyle: 'solid',
    borderBottomWidth: '1px',
    borderColor: `color-mix(in oklab, ${colors.border} 60%, transparent)`,
    transitionProperty: 'background-color',
    transitionTimingFunction: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
    transitionDuration: '200ms',
    backgroundColor: {
      default: null,
      ':is([data-selected="true"])': colors.accent,
      ':hover': {
        default: null,
        '@media (hover: hover)': {
          default: `color-mix(in oklab, ${colors.accent} 50%, transparent)`,
          ':is([data-selected="true"])': colors.accent,
        },
      },
    },
  },
  articleDialogCardDiv2: {
    flexShrink: 0,
    paddingTop: '22px',
    paddingLeft: {
      default: '1.25rem',
      '@media (min-width: 40rem)': '1.75rem',
    },
  },
  articleDialogCardDiv3: {
    touchAction: 'pan-y pinch-zoom',
    minWidth: '0px',
    flex: '1',
    cursor: 'pointer',
    outlineStyle: 'none',
    boxShadow: {
      default: null,
      ':focus-visible': `inset 0 0 0 2px ${colors.ring}`,
    },
  },
  articleDialogCardArticleListCardLeading: {
    paddingLeft: {
      default: '0.75rem',
      '@media (min-width: 40rem)': '0.75rem',
    },
  },
});
