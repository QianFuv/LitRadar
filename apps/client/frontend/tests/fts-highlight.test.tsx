/**
 * Regression tests for extracting and matching visual FTS highlights.
 */

import { describe, expect, test } from 'vite-plus/test';

import { createFtsHighlightPattern, parseFtsHighlightTerms } from '@/lib/fts-highlight';

/**
 * Collect matched text without exposing regular expression capture groups.
 *
 * @param text - Source text to search.
 * @param query - FTS query that supplies highlight terms.
 * @returns Full text matched by the generated highlight pattern.
 */
function collectHighlights(text: string, query: string): string[] {
  const pattern = createFtsHighlightPattern(parseFtsHighlightTerms(query));
  return pattern ? (text.match(pattern) ?? []) : [];
}

/**
 * Verify NEAR syntax contributes operands without its operator or distance.
 */
function extractsNearOperands(): void {
  const query = 'NEAR("gene expression" therapy, 5)';

  expect(parseFtsHighlightTerms(query)).toEqual([
    { value: 'gene expression', matchMode: 'exact' },
    { value: 'therapy', matchMode: 'exact' },
  ]);
  expect(collectHighlights('NEAR gene expression supports therapy at distance 5.', query)).toEqual([
    'gene expression',
    'therapy',
  ]);
  expect(query).toBe('NEAR("gene expression" therapy, 5)');
}

/**
 * Verify field selectors, braces, punctuation, and boolean operators stay out of highlights.
 */
function ignoresFtsSyntax(): void {
  const query = 'title:"gene expression" AND {title abstract}:therapy, OR NOT NEAR';

  expect(parseFtsHighlightTerms(query)).toEqual([
    { value: 'gene expression', matchMode: 'exact' },
    { value: 'therapy', matchMode: 'exact' },
  ]);
}

/**
 * Verify prefix terms match only at the beginning of a non-CJK token.
 */
function respectsPrefixBoundaries(): void {
  expect(collectHighlights('biology microbiology Bioinformatics symbio', 'bio*')).toEqual([
    'bio',
    'Bio',
  ]);
  expect(collectHighlights('biology bio microbiology', 'bio')).toEqual(['bio']);
}

/**
 * Verify highlights split words where the index tokenizer does: ASCII letters and digits form
 * separate tokens, and `_`, hyphens and CJK characters are tokens of their own.
 */
function followsIndexTokenBoundaries(): void {
  expect(collectHighlights('XGB_F EMD-XGB-ELM XGB2 2XGB XGBoost AXGB', 'xgb')).toEqual([
    'XGB',
    'XGB',
    'XGB',
    'XGB',
  ]);
  expect(collectHighlights('in2023 20231 2023年 12023', '2023')).toEqual(['2023', '2023']);
  expect(collectHighlights('XGBoost xgb_tree', 'xgb*')).toEqual(['XGB', 'xgb']);
}

/**
 * Verify longer phrases win before overlapping shorter terms.
 */
function matchesLongestTermsFirst(): void {
  expect(collectHighlights('gene expression', 'gene "gene expression"')).toEqual([
    'gene expression',
  ]);
}

/**
 * Verify CJK length rules and case-insensitive duplicate removal remain deterministic.
 */
function filtersShortAndDuplicateTerms(): void {
  expect(parseFtsHighlightTerms('AI 人 人工 人工 "基因 表达" "基因 表达"')).toEqual([
    { value: '人工', matchMode: 'exact' },
    { value: '基因 表达', matchMode: 'exact' },
  ]);
  expect(collectHighlights('这是人工智能与基因 表达研究。', 'AI 人 人工 "基因 表达"')).toEqual([
    '人工',
    '基因 表达',
  ]);
}

/**
 * Verify malformed delimiters fail predictably without throwing.
 */
function handlesMalformedInput(): void {
  expect(parseFtsHighlightTerms('{title abstract therapy')).toEqual([]);
  expect(parseFtsHighlightTerms('"gene expression')).toEqual([
    { value: 'gene expression', matchMode: 'exact' },
  ]);
  expect(collectHighlights('C++ primer', '"C++"')).toEqual(['C++']);
  expect(parseFtsHighlightTerms('')).toEqual([]);
  expect(createFtsHighlightPattern([])).toBeNull();
}

describe('FTS highlight parsing', () => {
  test('uses the upstream dictionaries without suppressing academic terms', () => {
    expect(collectHighlights('More data from the study', 'more data from the study')).toEqual([
      'data',
      'study',
    ]);
    expect(
      collectHighlights(
        '本文基于模型，分析研究结果及影响机制。',
        '本文 基于 模型 分析 研究 结果 影响机制',
      ),
    ).toEqual(['本文', '模型', '分析研究', '影响机制']);
    expect(collectHighlights('基于研究', '基于')).toEqual(['基于']);
    expect(collectHighlights('基于研究', '"基于" OR 方法')).toEqual(['基于']);
    expect(collectHighlights('基于研究', '基于* OR 方法')).toEqual(['基于']);
  });

  test('joins contiguous Chinese matches without crossing punctuation or an unmatched character', () => {
    const query = '数字化 转型';
    expect(collectHighlights('数字化转型、数字化，转型与数字化的转型', query)).toEqual([
      '数字化转型',
      '数字化',
      '转型',
      '数字化',
      '转型',
    ]);
  });

  test('mutes standalone English filler words and joins adjacent hits without changing the text', () => {
    const query = 'Rational functions on the projective line';
    expect(
      collectHighlights('The rational maps on the projective line are rational  functions.', query),
    ).toEqual(['rational', 'projective line', 'rational  functions']);
    expect(
      collectHighlights(
        'The projective, rational functions from isogenies',
        'the projective rational functions from isogenies',
      ),
    ).toEqual(['projective', 'rational functions', 'isogenies']);
    expect(collectHighlights('The use of AI', 'the AI')).toEqual([]);
  });

  test('respects standalone, quoted and prefix searches for common words', () => {
    expect(collectHighlights('The theory of the graph', 'the')).toEqual(['The', 'the']);
    expect(collectHighlights('The theorem', '"the" OR graph')).toEqual(['The']);
    expect(collectHighlights('The theory of the graph', '"the graph" OR maps')).toEqual([
      'the graph',
    ]);
    expect(collectHighlights('Theorem from algebra', 'the* OR group')).toEqual(['The']);
  });
  test('extracts NEAR operands without syntax tokens', extractsNearOperands);
  test('ignores field selectors, punctuation, and boolean operators', ignoresFtsSyntax);
  test('matches prefix terms only at token starts', respectsPrefixBoundaries);
  test('splits words at index tokenizer boundaries', followsIndexTokenBoundaries);
  test('matches longer phrases before overlapping terms', matchesLongestTermsFirst);
  test('applies CJK length rules and removes duplicates', filtersShortAndDuplicateTerms);
  test('handles malformed input without throwing', handlesMalformedInput);
});
