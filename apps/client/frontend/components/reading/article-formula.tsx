/** Local, on-demand typesetting and plain-text copying for article formulas. */
import * as stylex from '@stylexjs/stylex';
import { render } from 'katex';
import 'katex/dist/katex.min.css';
import 'katex/contrib/copy-tex';
import { memo } from 'react';

/**
 * Isolate the renderer's DOM and leave malformed source readable.
 * Ignore TeX's italic correction while preserving its source for copying and subscripts.
 */
function ArticleFormula({ source, compact }: { source: string; compact: boolean }) {
  const displayMode = !compact && (source.startsWith('$$') || source.startsWith('\\['));
  const delimiter = source.startsWith('$') && !source.startsWith('$$') ? 1 : 2;
  return (
    <span
      {...stylex.props(styles.formula, displayMode && styles.display, compact && styles.compact)}
      ref={(node) => {
        if (!node) return;
        try {
          render(source.slice(delimiter, -delimiter), node, {
            displayMode,
            macros: { '\\/': '' },
            trust: () => {
              throw new Error('Untrusted article command');
            },
            strict: 'error',
            throwOnError: true,
            maxSize: 10,
            maxExpand: 500,
          });
        } catch {
          node.textContent = source;
        }
      }}
    />
  );
}

export default memo(ArticleFormula);

const styles = stylex.create({
  formula: {
    display: 'inline-block',
    verticalAlign: 'middle',
    maxWidth: '100%',
    overflowX: 'auto',
    overflowY: 'hidden',
    lineHeight: 'normal',
    whiteSpace: 'nowrap',
  },
  display: { display: 'block' },
  compact: { overflowX: 'hidden' },
});
