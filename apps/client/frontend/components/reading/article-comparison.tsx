/**
 * Side-by-side comparison of two original articles and their database-specific journals.
 */

import * as stylex from '@stylexjs/stylex';
import { useQuery } from '@tanstack/react-query';
import { articleQuery, journalQuery, type Article, type JournalRecord } from '@/lib/api';
import { getArticleDisplayTitle } from '@/lib/article-title';
import { JOURNAL_RATING_SYSTEMS } from '@/lib/journal-ratings';
import { colors } from '@/lib/theme.stylex';
import { Button } from '@/components/ui/button';

/** An article's identity always includes its source database. */
export type ReadingReference = { articleId: string; dbName: string };

/** Display only the precision supplied by the source. */
export function publicationDate(article: Article) {
  const date = article.date;
  if (!date) return article.publication_year ?? '日期未知';
  if (article.date_precision === 'year') return date.slice(0, 4);
  if (article.date_precision === 'month') return date.slice(0, 7);
  return date;
}

/** Build the bibliographic source line without manufacturing missing values. */
function sourceDetails(article: Article, journal?: JournalRecord) {
  const pageRange = [...new Set([article.start_page, article.end_page].filter(Boolean))].join('–');
  const issns = new Set([journal?.issn, journal?.eissn, ...(journal?.issns ?? [])].filter(Boolean));
  return (
    [
      article.volume && `第 ${article.volume} 卷`,
      article.number && `第 ${article.number} 期`,
      pageRange && `第 ${pageRange} 页`,
      issns.size && `ISSN ${[...issns].join(' / ')}`,
    ]
      .filter(Boolean)
      .join(' · ') || '未收录卷期、页码或 ISSN'
  );
}

/** Render aligned source, abstract and identifier rows for a single comparison column. */
function ComparisonColumn({ item, isBase }: { item: ReadingReference; isBase: boolean }) {
  const query = useQuery({ ...articleQuery(item.articleId, item.dbName), staleTime: 60_000 });
  const article = query.data;
  const journalId = article?.journal_id;
  const journal = useQuery({
    ...journalQuery(journalId ?? '', item.dbName),
    enabled: Boolean(journalId),
    staleTime: 5 * 60_000,
  });
  const ratings = JOURNAL_RATING_SYSTEMS.flatMap(({ key, label }) => {
    const value = journal.data?.[key];
    return value ? [`${label} ${value}`] : [];
  });
  const label = isBase ? '固定基准' : '候选文献';
  return (
    <article aria-label={label} {...stylex.props(styles.column, !isBase && styles.right)}>
      <header {...stylex.props(styles.cell)}>
        <p {...stylex.props(styles.label)}>
          {isBase ? 'A' : 'B'}　{label}
        </p>
        <p {...stylex.props(styles.meta)}>{item.dbName}</p>
        {article ? (
          <>
            <h3 {...stylex.props(styles.title)}>{getArticleDisplayTitle(article)}</h3>
            <p {...stylex.props(styles.meta)}>{article.authors?.join('; ') || '作者未收录'}</p>
            {article.retraction_dois?.length > 0 && (
              <p role="note" {...stylex.props(styles.retraction)}>
                已撤稿 · 撤稿声明 DOI {article.retraction_dois.join(' / ')}
              </p>
            )}
          </>
        ) : query.isError ? (
          <div role="alert">
            无法读取文章 #{item.articleId}
            <Button variant="ghost" size="sm" onClick={() => void query.refetch()}>
              重试
            </Button>
          </div>
        ) : (
          <output>正在读取文献…</output>
        )}
      </header>
      {article && (
        <>
          <div {...stylex.props(styles.cell)}>
            <p {...stylex.props(styles.meta)}>
              {publicationDate(article)} · {journal.data?.area || '领域未知'}
            </p>
            <strong>{article.journal_title || journal.data?.title || '期刊未收录'}</strong>
            <p>
              {journal.isError
                ? '期刊信息暂不可用'
                : journal.isLoading
                  ? '正在读取期刊…'
                  : ratings.join(' · ') || '评级未收录'}
            </p>
          </div>
          <section {...stylex.props(styles.cell)}>
            <h4 {...stylex.props(styles.meta)}>摘要原文</h4>
            <p {...stylex.props(styles.abstract)}>{article.abstract?.trim() || '摘要未收录'}</p>
          </section>
          <section {...stylex.props(styles.cell)}>
            <h4 {...stylex.props(styles.meta)}>出版信息</h4>
            <p>{sourceDetails(article, journal.data)}</p>
            <p>
              {article.open_access == null
                ? '开放状态未知'
                : article.open_access
                  ? '开放获取'
                  : '非开放获取'}
              {article.in_press && ' · 预发表'}
            </p>
            <p>DOI　{article.doi || '未收录'}</p>
            <p>PMID　{article.pmid || '未收录'}</p>
          </section>
        </>
      )}
    </article>
  );
}

/** Align corresponding sections even when titles and abstracts differ in length. */
export function ArticleComparison({
  base,
  candidate,
}: {
  base: ReadingReference;
  candidate: ReadingReference;
}) {
  return (
    <div {...stylex.props(styles.grid)}>
      <ComparisonColumn item={base} isBase />
      <ComparisonColumn item={candidate} isBase={false} />
    </div>
  );
}

const styles = stylex.create({
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
    gridTemplateRows: 'repeat(4, auto)',
  },
  column: {
    display: 'grid',
    gridTemplateRows: 'subgrid',
    gridRowStart: 1,
    gridRowEnd: -1,
    minWidth: '0px',
    overflowWrap: 'anywhere',
    lineHeight: 1.7,
    fontSize: '13px',
  },
  right: { borderLeftStyle: 'solid', borderLeftWidth: '1px', borderColor: colors.border },
  cell: {
    paddingBlock: '1rem',
    paddingInline: { default: '0.5rem', '@media (min-width: 40rem)': '1.25rem' },
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    borderColor: colors.border,
  },
  label: { fontWeight: 700, color: colors.primaryText },
  meta: { color: colors.mutedForeground, fontSize: '12px', fontWeight: 400 },
  title: {
    fontWeight: 700,
    fontSize: { default: '14px', '@media (min-width: 40rem)': '18px' },
    lineHeight: 1.5,
    marginBlock: '0.5rem',
  },
  abstract: {
    whiteSpace: 'pre-wrap',
    lineHeight: 1.9,
    fontSize: { default: '13px', '@media (min-width: 40rem)': '15px' },
    marginTop: '0.5rem',
  },
  retraction: { color: colors.destructive, marginTop: '0.5rem', fontWeight: 700 },
});
