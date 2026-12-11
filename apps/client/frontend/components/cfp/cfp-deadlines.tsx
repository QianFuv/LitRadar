/** Scan current calls by the first mandatory submission deadline or by local follow status. */

import { Temporal } from '@js-temporal/polyfill';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';

import { cfpFollowId, type useCfpFollowing } from '@/components/cfp/cfp-following';
import { READER_ITEM_ATTRIBUTE } from '@/components/feature/article-reader-context';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { HoverHighlightGroup, hoverHighlightItemProps } from '@/components/ui/hover-highlight';
import type { CfpCatalogResponse, CfpJournalSummary } from '@/lib/api';
import { CFP_DATE_LABELS } from '@/lib/cfp-display';
import { utcCalendarDate } from '@/lib/date';
import { colors } from '@/lib/theme.stylex';

type Deadline = NonNullable<CfpCatalogResponse['deadlines']>[number];
type DeadlineRow = { deadline: Deadline; journal: CfpJournalSummary; key: string; group: number };
export type CfpMode = 'journals' | 'deadlines' | 'following';

const GROUPS = ['7 天内', '8 至 30 天', '31 至 90 天', '90 天后', '未注明截止日', '时间待确认'];

/** Group by server time in the source time zone without inferring whether submissions are open. */
function deadlineGroup(deadline: Deadline, today: Temporal.PlainDate) {
  if (deadline.state === 'uncertain') return 5;
  if (!deadline.entryDeadline) return 4;
  const { date, isExclusive } = deadline.entryDeadline;
  const cutoff = utcCalendarDate(date);
  if (!cutoff) return 5;
  const days = today.until(cutoff).days - (isExclusive ? 1 : 0);
  if (days < 0) return 5;
  if (days <= 7) return 0;
  if (days <= 30) return 1;
  if (days <= 90) return 2;
  return 3;
}

/** Build the deadline list from one server snapshot, without fetching every journal's notices. */
export function collectCfpDeadlines(
  catalog: CfpCatalogResponse,
  followed: ReadonlySet<string>,
  onlyFollowing: boolean,
) {
  const journals = new Map(catalog.items.map((journal) => [journal.catalogId, journal]));
  const instant = Temporal.Instant.fromEpochMilliseconds(catalog.evaluatedAt * 1000);
  const dates = new Map<string, Temporal.PlainDate>();
  const rows: DeadlineRow[] = [];
  const missing = new Set(followed);
  for (const deadline of catalog.deadlines ?? []) {
    const key = cfpFollowId(deadline.catalogId, deadline.id);
    if (onlyFollowing && !followed.has(key)) continue;
    const journal = journals.get(deadline.catalogId);
    if (!journal) continue;
    missing.delete(key);
    const zone = deadline.timeZone || 'UTC';
    let today = dates.get(zone);
    if (!today) {
      try {
        today = instant.toZonedDateTimeISO(zone).toPlainDate();
      } catch {
        today = instant.toZonedDateTimeISO('UTC').toPlainDate();
      }
      dates.set(zone, today);
    }
    rows.push({ deadline, journal, key, group: deadlineGroup(deadline, today) });
  }
  rows.sort(
    (first, second) =>
      first.group - second.group ||
      (first.deadline.entryDeadline?.date ?? '').localeCompare(
        second.deadline.entryDeadline?.date ?? '',
      ),
  );
  return { rows, missing: [...missing] };
}

/** Show the actual gate and preserve exclusivity as stated in the source. */
function gateLabel(deadline: Deadline) {
  const gate = deadline.entryDeadline;
  const status =
    deadline.state === 'invitation_only'
      ? '仅限受邀'
      : deadline.state === 'upcoming'
        ? '即将开放'
        : '';
  const date = gate
    ? `${CFP_DATE_LABELS[gate.stage]} ${gate.date}${gate.isExclusive ? ' 前' : ''}`
    : '';
  return [date, status].filter(Boolean).join(' · ');
}

/** Keep the list and its selected item keyboard-navigable in the shared reading workspace. */
export function CfpDeadlineList({
  rows,
  selectedKey,
  isFollowing,
  missing,
  following,
  onIntent,
  onSelect,
  isSearching,
}: {
  rows: DeadlineRow[];
  selectedKey?: string;
  isFollowing: boolean;
  missing: string[];
  following: ReturnType<typeof useCfpFollowing>;
  onIntent: (catalogId: string) => void;
  onSelect: (row: DeadlineRow) => void;
  isSearching: boolean;
}) {
  const [isConfirming, setConfirming] = useState(false);
  return (
    <HoverHighlightGroup xstyle={styles.list}>
      {isFollowing && <p {...stylex.props(styles.hint)}>仅保存在本机当前账号和数据库中。</p>}
      {rows.length === 0 && (
        <p {...stylex.props(styles.hint)}>
          {isSearching
            ? '未找到匹配的征稿'
            : isFollowing
              ? '点击征稿详情中的「关注」即可添加。'
              : '暂无进行中的征稿。'}
        </p>
      )}
      {rows.map(({ deadline, journal, key, group }, index) => {
        const gate = gateLabel(deadline);
        return (
          <div key={key}>
            {rows[index - 1]?.group !== group && (
              <h2 {...stylex.props(styles.heading)}>{GROUPS[group]}</h2>
            )}
            <div {...stylex.props(styles.row)}>
              <button
                type="button"
                {...{ [READER_ITEM_ATTRIBUTE]: '' }}
                {...hoverHighlightItemProps}
                aria-pressed={selectedKey === key}
                data-selected={selectedKey === key}
                onPointerEnter={() => onIntent(journal.catalogId)}
                onFocus={() => onIntent(journal.catalogId)}
                onClick={() => onSelect(rows[index])}
                {...stylex.props(styles.button, selectedKey === key && styles.selected)}
              >
                {gate && <span {...stylex.props(styles.gate)}>{gate}</span>}
                <span {...stylex.props(styles.title)}>{deadline.title}</span>
                <span {...stylex.props(styles.journal)}>{journal.title}</span>
              </button>
            </div>
          </div>
        );
      })}
      {isFollowing && missing.length > 0 && (
        <>
          <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}>
            清理已结束或移除的关注（{missing.length}）
          </Button>
          <ConfirmDialog
            title="清理失效关注？"
            description={`将从本机移除当前目录中已找不到的 ${missing.length} 条关注，保留仍在征稿的项目。`}
            open={isConfirming}
            onOpenChange={setConfirming}
            error={following.hasError && '无法更新本机关注，请检查浏览器存储权限。'}
            onConfirm={() => {
              if (following.update(missing, false)) setConfirming(false);
            }}
            actionLabel="移除关注"
          />
        </>
      )}
    </HoverHighlightGroup>
  );
}

const styles = stylex.create({
  list: {
    minHeight: 0,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    paddingInline: '0.25rem',
    paddingBottom: '1rem',
  },
  hint: {
    padding: '0.75rem',
    fontSize: '0.75rem',
    color: colors.mutedForeground,
  },
  heading: {
    paddingInline: '0.75rem',
    paddingBlock: '0.625rem',
    fontSize: '0.75rem',
    color: colors.mutedForeground,
  },
  row: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderColor: colors.border,
  },
  button: {
    position: 'relative',
    contentVisibility: 'auto',
    containIntrinsicSize: 'auto 96px',
    display: 'grid',
    width: '100%',
    gap: '0.25rem',
    textAlign: 'left',
    padding: '0.75rem',
    borderRadius: '8px',
    marginBlock: '0.25rem',
    overflowWrap: 'anywhere',
    fontSize: '0.75rem',
    lineHeight: 1.6,
    backgroundColor: {
      default: null,
      ':hover': { default: null, '@media (hover: hover)': colors.accent },
    },
    boxShadow: { default: null, ':focus-visible': `inset 0 0 0 2px ${colors.ring}` },
  },
  selected: { backgroundColor: colors.accent },
  title: {
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 3,
    overflow: 'hidden',
    fontSize: '13.5px',
    fontWeight: 700,
  },
  gate: { color: colors.infoForeground },
  journal: {
    overflow: 'hidden',
    whiteSpace: 'nowrap',
    textOverflow: 'ellipsis',
    color: colors.mutedForeground,
  },
});
