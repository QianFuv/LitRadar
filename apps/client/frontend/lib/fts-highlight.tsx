/**
 * Parse FTS query operands for safe visual highlighting without rewriting the query.
 */

import { useCallback, useMemo, type ReactNode } from 'react';
import { stopwords as englishStopwords } from '@zbsearch/stopwords/english';
import { stopwords as mandarinStopwords } from '@zbsearch/stopwords/mandarin';
import * as stylex from '@stylexjs/stylex';
import { colors } from '@/lib/theme.stylex';

/**
 * Describes how one extracted FTS operand should match article text.
 */
export type FtsHighlightTerm = Readonly<{
  value: string;
  matchMode: 'exact' | 'prefix';
}>;

/**
 * Represents a lightweight token from the FTS query syntax.
 */
type FtsQueryToken = Readonly<{
  kind: 'word' | 'phrase' | 'symbol';
  value: string;
}>;

/**
 * Tracks whether a parenthesized group belongs to a NEAR expression.
 */
type ParenthesisFrame = {
  isNear: boolean;
  isAfterComma: boolean;
};

/** Recognized boolean and proximity operators. */
const FTS_OPERATORS = new Set(['AND', 'OR', 'NOT', 'NEAR']);

/** Suppress common words only in visual highlights for multi-operand searches. */
const HIGHLIGHT_STOP_WORDS = new Set([...englishStopwords, ...mandarinStopwords]);

/** Syntax characters that affect operand extraction. */
const FTS_SYMBOLS = new Set(['(', ')', '{', '}', ':', ',', '*']);

/** Finds the next Unicode word token at a fixed query offset. */
const WORD_TOKEN_PATTERN = /[\p{L}\p{N}_]+/uy;

/** Identifies CJK values, which need fewer characters before they are highlighted. */
const CJK_PATTERN = /[\u3400-\u9fff]/u;

/**
 * Character runs the index tokenizer keeps together as one token. It splits ASCII letters from
 * ASCII digits and makes every other non-space character, including `_`, CJK and accented
 * letters, a token of its own.
 */
const INDEX_TOKEN_RUN_CLASSES = ['[A-Za-z]', '[0-9]'] as const;

/** Escapes regular expression syntax in an extracted operand. */
const REGEX_SPECIAL_CHARACTER_PATTERN = /[.*+?^${}()|[\]\\]/g;

/**
 * Read a quoted phrase, including FTS doubled-quote escapes.
 *
 * @param query - Complete FTS query.
 * @param startIndex - Offset of the opening quote.
 * @returns Phrase token and the offset immediately after its consumed text.
 */
function readQuotedPhrase(query: string, startIndex: number) {
  let cursor = startIndex + 1;
  let value = '';

  while (cursor < query.length) {
    if (query[cursor] !== '"') {
      value += query[cursor];
      cursor += 1;
      continue;
    }

    if (query[cursor + 1] === '"') {
      value += '"';
      cursor += 2;
      continue;
    }

    return {
      token: { kind: 'phrase', value } satisfies FtsQueryToken,
      nextIndex: cursor + 1,
    };
  }

  return {
    token: { kind: 'phrase', value } satisfies FtsQueryToken,
    nextIndex: cursor,
  };
}

/**
 * Tokenize only the FTS syntax needed to identify visual highlight operands.
 *
 * @param query - FTS query submitted to article search.
 * @returns Ordered word, phrase, and syntax tokens.
 */
function tokenizeFtsQuery(query: string): FtsQueryToken[] {
  const tokens: FtsQueryToken[] = [];
  let cursor = 0;

  while (cursor < query.length) {
    const character = query[cursor];
    if (/\s/u.test(character)) {
      cursor += 1;
      continue;
    }

    if (character === '"') {
      const phrase = readQuotedPhrase(query, cursor);
      tokens.push(phrase.token);
      cursor = phrase.nextIndex;
      continue;
    }

    WORD_TOKEN_PATTERN.lastIndex = cursor;
    const wordMatch = WORD_TOKEN_PATTERN.exec(query);
    if (wordMatch) {
      tokens.push({ kind: 'word', value: wordMatch[0] });
      cursor = WORD_TOKEN_PATTERN.lastIndex;
      continue;
    }

    if (FTS_SYMBOLS.has(character)) {
      tokens.push({ kind: 'symbol', value: character });
    }
    cursor += 1;
  }

  return tokens;
}

/**
 * Normalize whitespace inside a quoted or bare operand.
 *
 * @param value - Raw token value.
 * @returns Trimmed value with internal whitespace collapsed.
 */
function normalizeHighlightValue(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

/**
 * Check whether an operand is long enough to highlight.
 *
 * @param value - Normalized operand value.
 * @returns True when the value meets the CJK-aware minimum length.
 */
function meetsHighlightLength(value: string): boolean {
  return CJK_PATTERN.test(value) ? value.length >= 2 : value.length > 2;
}

/**
 * Check whether a numeric token is the distance argument of an active NEAR group.
 *
 * @param token - Candidate query token.
 * @param frames - Active parenthesis frames.
 * @returns True when the token is syntax rather than a searchable operand.
 */
function isNearDistance(token: FtsQueryToken, frames: readonly ParenthesisFrame[]): boolean {
  if (token.kind !== 'word' || !/^\d+$/u.test(token.value)) {
    return false;
  }

  for (let index = frames.length - 1; index >= 0; index -= 1) {
    if (frames[index].isNear) {
      return frames[index].isAfterComma;
    }
  }

  return false;
}

/**
 * Mark the closest active NEAR group as having reached its distance separator.
 *
 * @param frames - Active mutable parenthesis frames.
 */
function markNearDistanceSeparator(frames: ParenthesisFrame[]): void {
  for (let index = frames.length - 1; index >= 0; index -= 1) {
    if (frames[index].isNear) {
      frames[index].isAfterComma = true;
      return;
    }
  }
}
/**
 * Apply braces, parentheses and nearest NEAR separators before operand admission.
 */
function updateFtsHighlightSyntax(
  token: FtsQueryToken,
  tokens: readonly FtsQueryToken[],
  index: number,
  parenthesisFrames: ParenthesisFrame[],
  braceDepth: number,
): number {
  if (token.value === '{') {
    braceDepth += 1;
  } else if (token.value === '}') {
    braceDepth = Math.max(0, braceDepth - 1);
  } else if (token.value === '(') {
    const previousToken = tokens[index - 1];
    parenthesisFrames.push({
      isNear: previousToken?.kind === 'word' && previousToken.value.toUpperCase() === 'NEAR',
      isAfterComma: false,
    });
  } else if (token.value === ')') {
    parenthesisFrames.pop();
  } else if (token.value === ',') {
    markNearDistanceSeparator(parenthesisFrames);
  }
  return braceDepth;
}

/**
 * Identify a following column selector without admitting its preceding operand.
 */
function isFtsColumnSelector(token: FtsQueryToken | undefined): boolean {
  return token?.kind === 'symbol' && token?.value === ':';
}

/**
 * Admit searchable operands outside column lists, operators and NEAR distances.
 */
function isFtsHighlightOperand(
  token: FtsQueryToken,
  nextToken: FtsQueryToken | undefined,
  parenthesisFrames: readonly ParenthesisFrame[],
  braceDepth: number,
): boolean {
  if (braceDepth > 0) {
    return false;
  }
  if (token.kind === 'word' && FTS_OPERATORS.has(token.value.toUpperCase())) {
    return false;
  }
  if (isFtsColumnSelector(nextToken)) {
    return false;
  }
  if (isNearDistance(token, parenthesisFrames)) {
    return false;
  }
  return true;
}

/**
 * Publish long-enough operands once per matching mode while retaining first spelling.
 */
function appendFtsHighlightTerm(
  token: FtsQueryToken,
  nextToken: FtsQueryToken | undefined,
  terms: FtsHighlightTerm[],
  seenTerms: Set<string>,
): void {
  const value = normalizeHighlightValue(token.value);
  if (!meetsHighlightLength(value)) {
    return;
  }
  const matchMode = nextToken?.kind === 'symbol' && nextToken?.value === '*' ? 'prefix' : 'exact';
  const deduplicationKey = `${matchMode}:${value.toLowerCase()}`;
  if (seenTerms.has(deduplicationKey)) {
    return;
  }
  seenTerms.add(deduplicationKey);
  terms.push({ value, matchMode });
}

/**
 * Extract highlight operands, keeping common words when searched alone, quoted or prefixed.
 *
 * The original query is never rewritten or interpreted as an executable search expression.
 *
 * @param query - FTS query submitted to article search.
 * @returns Ordered, case-insensitively deduplicated highlight terms.
 */
export function parseFtsHighlightTerms(query: string | null | undefined): FtsHighlightTerm[] {
  if (!query?.trim()) {
    return [];
  }

  const tokens = tokenizeFtsQuery(query);
  const operandIndexes: number[] = [];
  const parenthesisFrames: ParenthesisFrame[] = [];
  let braceDepth = 0;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.kind === 'symbol') {
      braceDepth = updateFtsHighlightSyntax(token, tokens, index, parenthesisFrames, braceDepth);
      continue;
    }
    const nextToken = tokens[index + 1];
    if (isFtsHighlightOperand(token, nextToken, parenthesisFrames, braceDepth)) {
      operandIndexes.push(index);
    }
  }

  const terms: FtsHighlightTerm[] = [];
  const seenTerms = new Set<string>();
  for (const index of operandIndexes) {
    const token = tokens[index];
    const nextToken = tokens[index + 1];
    if (
      operandIndexes.length > 1 &&
      token.kind === 'word' &&
      !(nextToken?.kind === 'symbol' && nextToken.value === '*') &&
      HIGHLIGHT_STOP_WORDS.has(token.value.toLowerCase())
    )
      continue;
    appendFtsHighlightTerm(token, nextToken, terms, seenTerms);
  }
  return terms;
}

/**
 * Escape an operand while allowing flexible whitespace inside phrases.
 *
 * @param value - Normalized operand value.
 * @returns Safe regular expression source.
 */
function escapeHighlightValue(value: string): string {
  const parts = value.split(/\s+/u);
  const escapedParts: string[] = [];
  for (const part of parts) {
    escapedParts.push(part.replace(REGEX_SPECIAL_CHARACTER_PATTERN, '\\$&'));
  }
  return escapedParts.join('\\s+');
}

/**
 * Find the run of characters the index tokenizer would join to one edge of a term.
 *
 * @param character - First or last character of the term.
 * @returns Regular expression source of that run, or null when the character is a token alone.
 */
function findTokenRunSource(character: string | undefined): string | null {
  return (
    INDEX_TOKEN_RUN_CLASSES.find((runClass) =>
      new RegExp(`^${runClass}$`, 'u').test(character ?? ''),
    ) ?? null
  );
}

/**
 * Build one exact or prefix alternative bounded where the index tokenizer splits tokens, so a
 * highlight marks exactly the text the search matched.
 *
 * @param term - Extracted highlight term.
 * @returns Regular expression source for the term.
 */
function buildHighlightAlternative(term: FtsHighlightTerm): string {
  const characters = Array.from(term.value);
  const leadingRun = findTokenRunSource(characters[0]);
  const trailingRun = findTokenRunSource(characters.at(-1));
  const prefix = leadingRun ? `(?<!${leadingRun})` : '';
  const suffix = term.matchMode === 'exact' && trailingRun ? `(?!${trailingRun})` : '';
  return `${prefix}${escapeHighlightValue(term.value)}${suffix}`;
}

/**
 * Order longer operands before overlapping shorter operands.
 *
 * @param left - First extracted term.
 * @param right - Second extracted term.
 * @returns Standard array sort comparison value.
 */
function compareHighlightTerms(left: FtsHighlightTerm, right: FtsHighlightTerm): number {
  const lengthDifference = right.value.length - left.value.length;
  if (lengthDifference !== 0) {
    return lengthDifference;
  }
  if (left.matchMode !== right.matchMode) {
    return left.matchMode === 'prefix' ? -1 : 1;
  }
  const leftValue = left.value.toLowerCase();
  const rightValue = right.value.toLowerCase();
  if (leftValue === rightValue) {
    return 0;
  }
  return leftValue < rightValue ? -1 : 1;
}

/**
 * Join hits separated by whitespace or touching at a Han character boundary.
 *
 * @param terms - Terms returned by the highlight parser.
 * @returns A case-insensitive Unicode matcher, or null when construction is not possible.
 */
export function createFtsHighlightPattern(terms: readonly FtsHighlightTerm[]): RegExp | null {
  const usableTerms = terms.filter((term) => term.value.length > 0).sort(compareHighlightTerms);
  if (usableTerms.length === 0) {
    return null;
  }

  try {
    const operand = `(?:${usableTerms.map(buildHighlightAlternative).join('|')})`;
    const separator = `(?:\\s+|(?<=${CJK_PATTERN.source})(?=${CJK_PATTERN.source}))`;
    const adjacent = usableTerms.length > 1 ? `(?:${separator}${operand})*` : '';
    return new RegExp(`(${operand}${adjacent})`, 'giu');
  } catch {
    return null;
  }
}

/**
 * Build a renderer that marks the operands of an FTS query inside article text.
 *
 * @param query - FTS query submitted to article search.
 * @returns Render text matches or highlight a whole replacement when its source matches.
 */
export function useFtsHighlighter(
  query: string | null | undefined,
): (text: string | null | undefined, replacement?: ReactNode) => ReactNode {
  const highlightPattern = useMemo(
    () => createFtsHighlightPattern(parseFtsHighlightTerms(query)),
    [query],
  );

  return useCallback(
    (text: string | null | undefined, replacement?: ReactNode) => {
      if (!text) return null;
      if (!highlightPattern) return replacement ?? text;
      if (replacement !== undefined) {
        return text.search(highlightPattern) < 0 ? (
          replacement
        ) : (
          <span data-slot="search-highlight" {...stylex.props(styles.useFtsHighlighterSpan)}>
            {replacement}
          </span>
        );
      }

      return text.split(highlightPattern).map((part, index) =>
        index % 2 === 1 ? (
          <span
            key={index}
            data-slot="search-highlight"
            {...stylex.props(styles.useFtsHighlighterSpan)}
          >
            {part}
          </span>
        ) : (
          part
        ),
      );
    },
    [highlightPattern],
  );
}

const styles = stylex.create({
  useFtsHighlighterSpan: {
    borderRadius: '3px',
    backgroundColor: colors.info,
    paddingInline: '0.125rem',
    fontWeight: 700,
    color: colors.infoForeground,
  },
});
