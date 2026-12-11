/**
 * Export an explicit cross-database selection without modifying any folder.
 */

import * as stylex from '@stylexjs/stylex';
import { useMutation } from '@tanstack/react-query';

import { Download } from '@/components/ui/animated-icons';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import type { CitationFormat, FavoriteArticleRef } from '@/lib/api';
import { CLIENT_PLATFORM } from '@/lib/platform';
import { downloadReadingExport } from '@/lib/reading';
import { colors } from '@/lib/theme.stylex';

/** Formats supported by both full-folder and selection exports. */
export const CITATION_FORMAT_ITEMS = [
  { value: 'bibtex', label: 'BibTeX' },
  { value: 'ris', label: 'RIS' },
  { value: 'endnote', label: 'EndNote XML' },
] as const satisfies readonly { value: CitationFormat; label: string }[];

/** Download only the selected references through the active platform. */
export function SelectionExport({ articles }: { articles: FavoriteArticleRef[] }) {
  const download = useMutation({
    mutationFn: async (format: CitationFormat) => {
      const { blob, filename } = await downloadReadingExport(articles, format);
      return (await CLIENT_PLATFORM.saveDownload(blob, filename)) ? filename : null;
    },
  });
  return (
    <Popover
      onOpenChange={(open) => {
        if (open && !download.isPending) download.reset();
      }}
    >
      <PopoverTrigger
        render={
          <Button variant="outline" size="sm" disabled={!articles.length || download.isPending} />
        }
      >
        <Download aria-hidden="true" />
        {download.isPending ? '导出中…' : '导出所选'}
      </PopoverTrigger>
      <PopoverContent aria-label="导出所选引用" align="end" xstyle={styles.popover}>
        <strong>导出所选 {articles.length} 篇</strong>
        {articles.length > 500 && <p role="alert">每次最多导出 500 篇，请减少选择后重试。</p>}
        {CITATION_FORMAT_ITEMS.map(({ value, label }) => (
          <Button
            key={value}
            variant="ghost"
            size="sm"
            disabled={download.isPending || !articles.length || articles.length > 500}
            onClick={() => download.mutate(value)}
          >
            {label}
          </Button>
        ))}
        {download.error && (
          <p role="alert" {...stylex.props(styles.error)}>
            {download.error.message || '导出失败，请重试。'}
          </p>
        )}
        {download.data && <output>已导出 {download.data}。</output>}
      </PopoverContent>
    </Popover>
  );
}

const styles = stylex.create({
  popover: {
    display: 'grid',
    gap: '0.5rem',
    width: '15rem',
    maxWidth: 'calc(100vw - 2rem)',
    overflowWrap: 'anywhere',
    fontSize: '13px',
  },
  error: { color: colors.destructive },
});
