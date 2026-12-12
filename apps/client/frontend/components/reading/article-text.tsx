/** Render mixed prose and math while preserving the source offsets used by full-text search. */
import { Fragment, lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import type { useFtsHighlighter } from '@/lib/fts-highlight';

const ArticleFormula = lazy<ComponentType<{ source: string; compact: boolean }>>(() =>
  import('./article-formula').catch(() => ({
    default: ({ source }: { source: string }) => source,
  })),
);

const ARTICLE_MATH =
  /(?<!\\)(?:\$\$[\s\S]+?(?<!\\)\$\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|(?<!\$)\$(?![\s$])(?:\\[^\r\n]|[^\\$\r\n])+(?<!\s)\$(?![\d$]))/gu;

/** Limit typesetting in the two-line preview to the visible excerpt. */
export function renderArticlePreview(
  text: string | null | undefined,
  index?: number,
  highlight?: ReturnType<typeof useFtsHighlighter>,
) {
  if (!text) return text;
  if (index === undefined && text.search(ARTICLE_MATH) < 0) return text;
  return renderArticleText(articleMatchExcerpt(text, index ?? 0), highlight, true);
}

/** Keep the hit visible without showing a fragment of a neighboring equation. */
function articleMatchExcerpt(text: string, index: number) {
  let start = Math.max(0, index - 10);
  let end = start + 240;
  for (const match of text.matchAll(ARTICLE_MATH)) {
    if (match.index >= end) break;
    const after = match.index + match[0].length;
    if (match.index < start && start < after) {
      start = after <= index ? after : match.index;
    }
    if (after > end) {
      end = match.index <= index ? after : match.index;
      break;
    }
  }
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

/** Keep math intact so that a hit on a TeX command highlights its entire expression. */
export function renderArticleText(
  text: string,
  highlight?: ReturnType<typeof useFtsHighlighter>,
  compact = false,
) {
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(ARTICLE_MATH)) {
    const source = match[0];
    const before = text.slice(offset, match.index);
    const formula = (
      <Suspense fallback={source}>
        <ArticleFormula source={source} compact={compact} />
      </Suspense>
    );
    parts.push(
      <Fragment key={match.index}>
        {highlight ? highlight(before) : before}
        {highlight ? highlight(source, formula) : formula}
      </Fragment>,
    );
    offset = match.index + source.length;
  }
  const rest = text.slice(offset);
  const tail = highlight ? highlight(rest) : rest;
  return offset ? (
    <>
      {parts}
      {tail}
    </>
  ) : (
    tail
  );
}
