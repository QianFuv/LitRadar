/** Render mixed prose and math while preserving the source offsets used by full-text search. */
import { Fragment, lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import type { useFtsHighlighter } from '@/lib/fts-highlight';

const ArticleFormula = lazy<ComponentType<{ source: string }>>(() =>
  import('./article-formula').catch(() => ({
    default: ({ source }: { source: string }) => source,
  })),
);

const ARTICLE_MATH =
  /(?<!\\)(?:\$\$[\s\S]+?(?<!\\)\$\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]|(?<!\$)\$(?![\s$])(?:\\[^\r\n]|[^\\$\r\n])+(?<!\s)\$(?![\d$]))/gu;

/** Keep math intact so that a hit on a TeX command highlights its entire expression. */
export function renderArticleText(text: string, highlight?: ReturnType<typeof useFtsHighlighter>) {
  const parts: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(ARTICLE_MATH)) {
    const source = match[0];
    const before = text.slice(offset, match.index);
    const formula = (
      <Suspense fallback={source}>
        <ArticleFormula source={source} />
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
