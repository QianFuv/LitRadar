/**
 * URL-backed search form with keyboard history, an advanced-syntax assistant, and restrained motion.
 */

import { useSearch } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { databasesQuery, journalOptionsQuery } from '@/lib/api';
import { setSelectedDatabase, useSelectedDatabase } from '@/lib/selected-database';
import { Input } from '@/components/ui/input';
import { Search, X, Clock, SlidersHorizontal, Wand2 } from '@/components/ui/animated-icons';
import { Button } from '@/components/ui/button';
import { Autocomplete } from '@base-ui/react/autocomplete';
import { Highlight, HighlightItem } from '@animate-ui/react/primitives/effects/highlight';
import { SearchBuilderDialog } from '@/components/feature/search-builder-dialog';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  articleSearchEntry,
  clearSearchHistory,
  getSearchHistory,
  historyKey,
  historyLabels,
  saveSearchHistory,
  searchFacets,
  type SearchEntry,
} from '@/components/feature/search-history';
import { useUpdateWorkspaceSearch, WORKSPACE_ROUTE_ID } from '@/lib/search-params';
import { WORKSPACE_SEARCH_ATTRIBUTE } from '@/components/feature/article-reader-context';
import {
  compileSearchConditions,
  describeSearchCondition,
  describeSearchConnector,
  readStoredSearchBuilder,
  writeStoredSearchBuilder,
  type SearchBuilderCondition,
  type StoredSearchBuilder,
} from '@/lib/search-builder';
import {
  buildRewriteSuggestions,
  isAdvancedSearchQuery,
  type SearchRewriteSuggestion,
} from '@/lib/search-syntax';
import {
  MotionDiv,
  MotionPresence,
  POPOVER_VARIANTS,
  PresenceBoundary,
  SWAP_VARIANTS,
} from '@/components/ui/motion';
import { RevealScope } from '@/components/ui/reveal';
import * as stylex from '@stylexjs/stylex';
import { searchMarker } from '@/lib/markers.stylex';
import { colors, lineHeights, shadows } from '@/lib/theme.stylex';

const SEARCH_HISTORY_OPTION_ID_PREFIX = 'search-history-listbox';

type SearchBarProps = {
  xstyle?: stylex.StyleXStyles;
  placeholder?: string;
  /** Workspace search parameter that holds the submitted query. */
  queryParam?: 'q' | 'weekly_q';
  /** Offer advanced-syntax rewrites and templates next to the search history. */
  hasSyntaxAssist?: boolean;
};

type SearchAssistOption =
  | { kind: 'history'; id: string; entry: SearchEntry }
  | { kind: 'rewrite'; id: string; suggestion: SearchRewriteSuggestion }
  | { kind: 'builder'; id: string };

const MAX_ASSIST_HISTORY_ITEMS = 5;
const ASSIST_OPTION_ID_PREFIX = 'search-assist-option';

/**
 * Name an option for Base UI, which writes it into the input when an option is chosen; the search
 * bar applies options itself, so the name only identifies the option.
 *
 * @param option - Panel option.
 * @returns Stable option id.
 */
function getAssistOptionId(option: SearchAssistOption): string {
  return option.id;
}

/**
 * Build the ordered option list shown in the search panel.
 *
 * @param draft - Current input text.
 * @param history - Loaded search history.
 * @param hasSyntaxAssist - Whether syntax suggestions are enabled.
 * @returns Options grouped as rewrites, history, then the builder entry.
 */
function buildAssistOptions(
  draft: string,
  history: readonly SearchEntry[],
  hasSyntaxAssist: boolean,
): SearchAssistOption[] {
  const text = draft.trim();
  if (!hasSyntaxAssist) {
    return history.map((entry, index) => ({
      kind: 'history',
      id: `${SEARCH_HISTORY_OPTION_ID_PREFIX}-option-${index}`,
      entry,
    }));
  }
  const rewrites: SearchAssistOption[] = buildRewriteSuggestions(text)
    .slice(0, 6)
    .map((suggestion) => ({
      kind: 'rewrite',
      id: `${ASSIST_OPTION_ID_PREFIX}-rewrite-${suggestion.id}`,
      suggestion,
    }));
  const needle = text.toLocaleLowerCase();
  const matchingHistory = text
    ? history.filter(({ query }) => query.toLocaleLowerCase().includes(needle))
    : history;
  const historyOptions: SearchAssistOption[] = matchingHistory
    .slice(0, text ? MAX_ASSIST_HISTORY_ITEMS : undefined)
    .map((entry, index) => ({
      kind: 'history',
      id: `${SEARCH_HISTORY_OPTION_ID_PREFIX}-option-${index}`,
      entry,
    }));
  const builder: SearchAssistOption = { kind: 'builder', id: `${ASSIST_OPTION_ID_PREFIX}-builder` };
  return [...rewrites, ...historyOptions, builder];
}

/**
 * Render a submitted search query with a separate draft, search history, and syntax assistant.
 *
 * The suggestions are a Base UI Autocomplete. Its automatic highlight stays on only from the moment
 * the panel closes until an option is highlighted or the user types, so ArrowDown and ArrowUp open
 * the panel on the first and last option, while typing never highlights an option and Enter keeps
 * searching the typed draft. The clear button submits an empty query, so it returns the list to
 * its unsearched state rather than only emptying the draft.
 *
 * @param props - Optional styles, URL query parameter override, and syntax assistant flag.
 * @returns Search form and syntax-help popover.
 */
export function SearchBar({
  xstyle,
  placeholder = '搜索文章…',
  queryParam = 'q',
  hasSyntaxAssist = false,
}: SearchBarProps) {
  const search = useSearch({ from: WORKSPACE_ROUTE_ID });
  const q = search[queryParam] ?? '';
  const isWeekly = queryParam === 'weekly_q';
  const database = useSelectedDatabase();
  const queryClient = useQueryClient();
  const updateSearch = useUpdateWorkspaceSearch();
  const [inputValue, setInputValue] = useState(q);
  const [previousQuery, setPreviousQuery] = useState(q);
  const [searchHistory, setSearchHistory] = useState<SearchEntry[]>([]);
  const [isDatabaseUnavailable, setIsDatabaseUnavailable] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [canHighlightOnOpen, setCanHighlightOnOpen] = useState(true);
  const [highlightedOptionId, setHighlightedOptionId] = useState<string | null>(null);
  const [isBuilderOpen, setIsBuilderOpen] = useState(false);
  const [storedBuilder, setStoredBuilder] = useState<StoredSearchBuilder | null>(() =>
    hasSyntaxAssist ? readStoredSearchBuilder() : null,
  );
  const inputRef = useRef<HTMLInputElement>(null);

  if (q !== previousQuery) {
    setPreviousQuery(q);
    setInputValue(q);
    setIsDatabaseUnavailable(false);
    if (hasSyntaxAssist) {
      setStoredBuilder(readStoredSearchBuilder());
    }
  }
  const appliedConditions =
    hasSyntaxAssist && storedBuilder && q && storedBuilder.query === q
      ? storedBuilder.conditions
      : [];

  const options = buildAssistOptions(inputValue, searchHistory, hasSyntaxAssist);
  const historyOptions = options.filter(
    (option): option is Extract<SearchAssistOption, { kind: 'history' }> =>
      option.kind === 'history',
  );
  const rewriteOptions = options.filter(
    (option): option is Extract<SearchAssistOption, { kind: 'rewrite' }> =>
      option.kind === 'rewrite',
  );
  const builderOption = options.find((option) => option.kind === 'builder');
  const isPanelOpen = showHistory && options.length > 0;
  const isAdvancedDraft = hasSyntaxAssist && isAdvancedSearchQuery(inputValue);

  /**
   * Close the search panel.
   */
  const closeHistory = () => {
    setShowHistory(false);
    setCanHighlightOnOpen(true);
    setHighlightedOptionId(null);
  };

  /**
   * Move the caret after React commits a programmatic draft change.
   *
   * @param caret - Caret index in the next draft.
   */
  const placeCaret = (caret: number) => {
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(caret, caret);
    });
  };

  /**
   * Commit a supplied query or the current draft, including an empty value.
   *
   * @param query - Optional supplied text.
   * @param entry - Previously submitted search to restore.
   */
  const handleSearch = (query?: string, entry?: SearchEntry) => {
    const searchQuery = (query ?? inputValue).trim();
    setInputValue(searchQuery);
    const restored = !isWeekly && entry?.database && entry.filters ? entry : undefined;
    if (restored?.database && restored.database !== database) {
      if (!queryClient.getQueryData(databasesQuery().queryKey)?.includes(restored.database)) {
        setIsDatabaseUnavailable(true);
        closeHistory();
        return;
      }
      setSelectedDatabase(restored.database);
    }
    setIsDatabaseUnavailable(false);
    const filters = restored?.filters && searchFacets(restored.filters);
    void updateSearch((current) => ({
      ...current,
      ...filters,
      [queryParam]: searchQuery || undefined,
    }));
    if (searchQuery) {
      const submitted = isWeekly
        ? { query: searchQuery }
        : (restored ??
          articleSearchEntry(
            searchQuery,
            search,
            database,
            queryClient.getQueryData(journalOptionsQuery(database).queryKey),
          ));
      setSearchHistory(saveSearchHistory(submitted, isWeekly, entry && historyKey(entry)));
    }
    closeHistory();
  };

  /**
   * Apply one panel option: search history, rewrite the draft, or open the builder. A rewrite
   * reopens the panel on the next frame so the new suggestions start without a highlighted option,
   * which lets Enter search the rewritten draft.
   *
   * @param option - Selected option.
   */
  const applyOption = (option: SearchAssistOption) => {
    if (option.kind === 'history') {
      handleSearch(option.entry.query, option.entry);
      return;
    }
    if (option.kind === 'rewrite') {
      setInputValue(option.suggestion.value);
      setShowHistory(false);
      requestAnimationFrame(() => setShowHistory(true));
      placeCaret(option.suggestion.value.length);
      return;
    }
    closeHistory();
    setIsBuilderOpen(true);
  };

  /**
   * Run a builder query and remember the rows that produced it.
   *
   * @param query - Compiled expression.
   * @param conditions - Rows that produced the expression.
   */
  const handleBuilderSearch = (query: string, conditions: SearchBuilderCondition[]) => {
    const snapshot = { query, conditions };
    writeStoredSearchBuilder(snapshot);
    setStoredBuilder(snapshot);
    setIsBuilderOpen(false);
    handleSearch(query);
  };

  /**
   * Remove one applied builder condition and search again.
   *
   * @param id - Condition id.
   */
  const removeAppliedCondition = (id: string) => {
    const conditions = appliedConditions.filter((condition) => condition.id !== id);
    const result = compileSearchConditions(conditions);
    const snapshot = { query: result.error ? '' : result.query, conditions };
    writeStoredSearchBuilder(snapshot);
    setStoredBuilder(snapshot);
    handleSearch(snapshot.query);
  };

  /**
   * Submit the current search draft.
   *
   * @param event - Search form submission event.
   */
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    handleSearch();
  };

  /**
   * Open the panel with freshly loaded history when it has options, and close it unless an option
   * press closes it: options decide themselves whether the panel stays open.
   *
   * @param isOpen - Requested panel state.
   * @param eventDetails - Base UI change details naming what requested the change.
   */
  const handleOpenChange = (
    isOpen: boolean,
    eventDetails: Autocomplete.Root.ChangeEventDetails,
  ) => {
    if (!isOpen) {
      if (eventDetails.reason !== 'item-press') closeHistory();
      return;
    }
    if (eventDetails.reason === 'input-change' && !hasSyntaxAssist) return;
    const loadedHistory = getSearchHistory(isWeekly);
    setSearchHistory(loadedHistory);
    if (buildAssistOptions(inputValue, loadedHistory, hasSyntaxAssist).length > 0) {
      setShowHistory(true);
    }
  };

  /**
   * Follow typing and Escape in the input; option presses apply their own value.
   *
   * @param value - Next input value.
   * @param eventDetails - Base UI change details naming what changed the value.
   */
  const handleInputValueChange = (
    value: string,
    eventDetails: Autocomplete.Root.ChangeEventDetails,
  ) => {
    if (eventDetails.reason === 'item-press') return;
    setIsDatabaseUnavailable(false);
    setInputValue(value);
    if (eventDetails.reason === 'input-change') {
      setCanHighlightOnOpen(false);
      if (hasSyntaxAssist) setShowHistory(true);
    }
  };

  /**
   * Clear persisted search history and retain focus in the search input.
   */
  const handleClearHistory = () => {
    clearSearchHistory(isWeekly);
    setSearchHistory([]);
    if (!hasSyntaxAssist) {
      closeHistory();
    }
    inputRef.current?.focus();
  };

  /**
   * Render one option row; Base UI highlights it on hover and arrow keys and presses it on click
   * or Enter. One Animate UI highlight surface, in parent mode so a fast sweep never leaves a copy
   * behind, slides to whichever row Base UI highlights; rows are positioned so their labels paint
   * above it.
   *
   * @param option - Option to render.
   * @param content - Row content.
   * @param optionXstyle - Additional row styles.
   * @returns Option row.
   */
  const renderOptionButton = (
    option: SearchAssistOption,
    content: ReactNode,
    optionXstyle?: stylex.StyleXStyles,
  ) => (
    <HighlightItem key={option.id} value={option.id}>
      <Autocomplete.Item
        value={option}
        aria-label={
          option.kind === 'history'
            ? [option.entry.query, ...historyLabels(option.entry)].join(' ')
            : undefined
        }
        {...stylex.props(styles.renderOptionButtonButton, stylex.defaultMarker(), optionXstyle)}
        onClick={() => applyOption(option)}
      >
        {content}
      </Autocomplete.Item>
    </HighlightItem>
  );

  return (
    <div {...stylex.props(styles.searchBarDiv, xstyle)}>
      <search>
        <form {...stylex.props(styles.searchBarForm)} onSubmit={handleSubmit}>
          <div {...stylex.props(styles.searchBarDiv2, searchMarker)}>
            <Search xstyle={styles.searchBarSearch} aria-hidden="true" />
            <Autocomplete.Root
              value={inputValue}
              onValueChange={handleInputValueChange}
              open={isPanelOpen}
              onOpenChange={handleOpenChange}
              mode="none"
              filter={null}
              openOnInputClick
              autoHighlight={canHighlightOnOpen}
              onItemHighlighted={(option) => {
                if (option !== undefined) setCanHighlightOnOpen(false);
                setHighlightedOptionId(option?.id ?? null);
              }}
              loopFocus={false}
              itemToStringValue={getAssistOptionId}
            >
              <Autocomplete.Input
                ref={inputRef}
                render={
                  <Input
                    type="search"
                    aria-label="搜索文章"
                    name="article_search"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={placeholder}
                    {...{ [WORKSPACE_SEARCH_ATTRIBUTE]: '' }}
                    xstyle={[styles.searchBarInput, isAdvancedDraft && styles.advancedSyntaxText]}
                  />
                }
              />
              <PresenceBoundary>
                <MotionPresence>
                  {isPanelOpen && (
                    <Autocomplete.Portal keepMounted>
                      <Autocomplete.Positioner
                        align="start"
                        sideOffset={4}
                        collisionPadding={0}
                        collisionAvoidance={{ align: 'shift', fallbackAxisSide: 'none' }}
                        {...stylex.props(styles.searchBarPositioner)}
                      >
                        <RevealScope>
                          <Autocomplete.Popup
                            render={
                              <MotionDiv
                                variants={POPOVER_VARIANTS}
                                initial="hidden"
                                animate="visible"
                                exit="exit"
                              />
                            }
                            {...stylex.props(styles.searchBarPopoverContent)}
                          >
                            <Autocomplete.List
                              aria-label="搜索建议"
                              {...stylex.props(styles.searchBarDiv3)}
                            >
                              <Highlight
                                mode="parent"
                                controlledItems
                                value={highlightedOptionId}
                                click={false}
                                {...stylex.props(styles.optionHighlight)}
                              >
                                {rewriteOptions.length > 0 && (
                                  <Autocomplete.Group {...stylex.props(styles.searchBarSection)}>
                                    <Autocomplete.GroupLabel {...stylex.props(styles.searchBarP)}>
                                      改写当前输入
                                    </Autocomplete.GroupLabel>
                                    {rewriteOptions.map((option) =>
                                      renderOptionButton(
                                        option,
                                        <>
                                          <Wand2
                                            xstyle={styles.searchBarWand2}
                                            aria-hidden="true"
                                          />
                                          <span {...stylex.props(styles.searchBarSpan)}>
                                            {option.suggestion.value}
                                          </span>
                                          <span {...stylex.props(styles.searchBarSpan2)}>
                                            {option.suggestion.label}
                                          </span>
                                        </>,
                                      ),
                                    )}
                                  </Autocomplete.Group>
                                )}
                                {historyOptions.length > 0 && (
                                  <Autocomplete.Group
                                    {...stylex.props(
                                      rewriteOptions.length > 0 && styles.searchBarSectionDivided,
                                      styles.searchBarSection,
                                    )}
                                  >
                                    <div {...stylex.props(styles.searchBarDiv4)}>
                                      <Autocomplete.GroupLabel
                                        {...stylex.props(styles.searchBarSpan3)}
                                      >
                                        <Clock xstyle={styles.searchBarClock} aria-hidden="true" />
                                        最近搜索
                                      </Autocomplete.GroupLabel>
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        static
                                        xstyle={styles.searchBarButton}
                                        onMouseDown={(event) => event.preventDefault()}
                                        onClick={handleClearHistory}
                                      >
                                        清空
                                      </Button>
                                    </div>
                                    <MotionPresence>
                                      {historyOptions.map((option) => (
                                        <MotionDiv
                                          key={historyKey(option.entry)}
                                          data-motion-history-key={option.entry.query}
                                          variants={SWAP_VARIANTS}
                                          initial="hidden"
                                          animate="visible"
                                          exit="exit"
                                        >
                                          {renderOptionButton(
                                            option,
                                            <>
                                              <span {...stylex.props(styles.historyEntry)}>
                                                <span {...stylex.props(styles.searchBarSpan4)}>
                                                  {option.entry.query}
                                                </span>
                                                {option.entry.database && (
                                                  <span {...stylex.props(styles.historyLabels)}>
                                                    {historyLabels(option.entry).map(
                                                      (label, index) => (
                                                        <span
                                                          key={index}
                                                          title={label}
                                                          {...stylex.props(styles.historyTag)}
                                                        >
                                                          {label}
                                                        </span>
                                                      ),
                                                    )}
                                                  </span>
                                                )}
                                              </span>
                                              <Search
                                                aria-hidden="true"
                                                xstyle={styles.searchBarSearch2}
                                              />
                                            </>,
                                            styles.optionButtonSpread,
                                          )}
                                        </MotionDiv>
                                      ))}
                                    </MotionPresence>
                                  </Autocomplete.Group>
                                )}
                                {builderOption && (
                                  <Autocomplete.Group
                                    aria-label="高级检索构建器"
                                    {...stylex.props(
                                      options.length > 1 && styles.searchBarSectionDivided,
                                    )}
                                  >
                                    {renderOptionButton(
                                      builderOption,
                                      <>
                                        <SlidersHorizontal
                                          xstyle={styles.searchBarSlidersHorizontal}
                                          aria-hidden="true"
                                        />
                                        <span {...stylex.props(styles.searchBarSpan5)}>
                                          使用高级检索构建器
                                        </span>
                                        <span {...stylex.props(styles.searchBarSpan6)}>
                                          按字段组合条件，无需手写语法
                                        </span>
                                      </>,
                                    )}
                                  </Autocomplete.Group>
                                )}
                              </Highlight>
                            </Autocomplete.List>
                            {hasSyntaxAssist && (
                              <div {...stylex.props(styles.searchBarDiv5)}>
                                <span {...stylex.props(styles.searchBarSpan7)}>
                                  <i
                                    aria-hidden="true"
                                    {...stylex.props(
                                      styles.searchBarI,
                                      isAdvancedDraft
                                        ? styles.searchBarIAdvancedDraft
                                        : styles.searchBarINotAdvancedDraft,
                                    )}
                                  />
                                  {isAdvancedDraft ? '将按高级语法检索' : '普通关键词检索'}
                                </span>
                                <span {...stylex.props(styles.searchBarSpan8)}>
                                  ↑↓ 选择 · Enter 确认 · Esc 关闭
                                </span>
                              </div>
                            )}
                          </Autocomplete.Popup>
                        </RevealScope>
                      </Autocomplete.Positioner>
                    </Autocomplete.Portal>
                  )}
                </MotionPresence>
              </PresenceBoundary>
            </Autocomplete.Root>
            {!inputValue && (
              <kbd aria-hidden="true" {...stylex.props(styles.searchBarKbd)}>
                /
              </kbd>
            )}
            {inputValue && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                static
                aria-label="清空搜索输入"
                onClick={() => {
                  handleSearch('');
                  inputRef.current?.focus();
                }}
                xstyle={styles.searchBarButton2}
              >
                <X xstyle={styles.searchBarX} aria-hidden="true" />
              </Button>
            )}
          </div>

          <Button type="submit" xstyle={styles.searchBarButton3}>
            搜索
          </Button>
          {hasSyntaxAssist && (
            <Button
              type="button"
              variant="ghost"
              xstyle={styles.searchBarButton4}
              aria-label="高级检索"
              title="高级检索"
              onClick={() => {
                closeHistory();
                setIsBuilderOpen(true);
              }}
            >
              <SlidersHorizontal xstyle={styles.searchBarX} aria-hidden="true" />
              <span {...stylex.props(styles.searchBarSpan9)}>高级</span>
            </Button>
          )}
        </form>
        {isDatabaseUnavailable && (
          <output {...stylex.props(styles.searchBarP)}>
            原数据库暂不可用，已填入检索词。点击搜索可在当前数据库检索。
          </output>
        )}
      </search>
      {appliedConditions.length > 0 && (
        <ul aria-label="已应用的检索条件" {...stylex.props(styles.searchBarUl)}>
          {appliedConditions.map((condition, index) => {
            const remaining = appliedConditions.filter((item) => item.id !== condition.id);
            const canRemove = remaining.length === 0 || !compileSearchConditions(remaining).error;
            return (
              <li key={condition.id} {...stylex.props(styles.searchBarSpan7)}>
                {index > 0 && (
                  <span
                    {...stylex.props(
                      styles.searchBarSpan10,
                      condition.connector === 'NOT'
                        ? styles.searchBarSpanNOT
                        : styles.advancedSyntaxText,
                    )}
                  >
                    {describeSearchConnector(condition.connector)}
                  </span>
                )}
                <span {...stylex.props(styles.searchBarSpan11)}>
                  <button
                    type="button"
                    {...stylex.props(styles.searchBarButton5)}
                    title="在高级检索中编辑"
                    onClick={() => setIsBuilderOpen(true)}
                  >
                    {describeSearchCondition(condition)}
                  </button>
                  <button
                    type="button"
                    {...stylex.props(styles.searchBarButton6)}
                    aria-label={`移除条件：${describeSearchCondition(condition)}`}
                    title={canRemove ? '移除条件' : '“不含”条件前至少需要一个包含条件'}
                    disabled={!canRemove}
                    onClick={() => removeAppliedCondition(condition.id)}
                  >
                    <X xstyle={styles.searchBarX2} aria-hidden="true" />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {hasSyntaxAssist && (
        <SearchBuilderDialog
          currentQuery={q}
          open={isBuilderOpen}
          onOpenChange={setIsBuilderOpen}
          onSearch={handleBuilderSearch}
        />
      )}
    </div>
  );
}

const styles = stylex.create({
  optionButtonSpread: {
    justifyContent: 'space-between',
  },
  renderOptionButtonButton: {
    position: 'relative',
    display: 'flex',
    minHeight: {
      default: '2.75rem',
      '@media (min-width: 48rem)': '2.25rem',
    },
    width: '100%',
    minWidth: '0px',
    alignItems: 'center',
    gap: '0.75rem',
    borderRadius: '6px',
    paddingInline: '0.625rem',
    paddingBlock: '0.375rem',
    textAlign: 'left',
    fontSize: '0.875rem',
    lineHeight: lineHeights.textSm,
    transitionProperty: 'color',
    transitionTimingFunction: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
    transitionDuration: '200ms',
    outlineStyle: 'none',
    cursor: 'default',
    userSelect: 'none',
  },
  optionHighlight: {
    borderRadius: '6px',
    backgroundColor: colors.accent,
  },
  searchBarDiv: {
    width: '100%',
    minWidth: '0px',
  },
  searchBarForm: {
    display: 'flex',
    width: '100%',
    minWidth: '0px',
    alignItems: 'center',
    gap: '0.5rem',
  },
  searchBarDiv2: {
    position: 'relative',
    minWidth: '0px',
    flex: '1',
    borderRadius: '12px',
    backgroundColor: {
      default: colors.muted,
      ':focus-within': colors.background,
    },
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.border}`,
      ':focus-within': {
        default: `inset 0 0 0 1px ${colors.ring}, 0 0 0 3px color-mix(in oklab,${colors.ring} 18%,transparent)`,
        ':hover': {
          default: null,
          '@media (hover: hover)': `inset 0 0 0 1px ${colors.inputHover}`,
        },
      },
      ':hover': {
        default: null,
        '@media (hover: hover)': `inset 0 0 0 1px ${colors.inputHover}`,
        ':focus-within': {
          default: null,
          '@media (hover: hover)': `inset 0 0 0 1px ${colors.inputHover}`,
        },
      },
    },
    transitionProperty: 'background-color, box-shadow',
    transitionTimingFunction: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
    transitionDuration: '200ms',
  },
  searchBarSearch: {
    pointerEvents: 'none',
    position: 'absolute',
    top: 'calc(1 / 2 * 100%)',
    left: '0.875rem',
    width: '1rem',
    height: '1rem',
    translate: '0 calc(calc(1 / 2 * 100%) * -1)',
    color: colors.mutedForeground,
  },
  searchBarInput: {
    height: '2.75rem',
    borderRadius: '12px',
    backgroundColor: {
      default: 'transparent',
      ':hover': {
        default: null,
        '@media (hover: hover)': 'transparent',
      },
    },
    paddingRight: '2.75rem',
    paddingLeft: '2.5rem',
    boxShadow: {
      default: 'none',
      ':focus-visible': {
        default: '0 0 0 0px currentcolor',
        ':hover': {
          default: null,
          '@media (hover: hover)': '0 0 0 0px currentcolor',
        },
      },
      ':hover': {
        default: null,
        '@media (hover: hover)': 'none',
        ':focus-visible': {
          default: null,
          '@media (hover: hover)': '0 0 0 0px currentcolor',
        },
      },
    },
    '::-webkit-search-cancel-button': {
      display: 'none',
      appearance: 'none',
    },
  },
  advancedSyntaxText: {
    color: colors.primary,
  },
  searchBarPositioner: {
    zIndex: 50,
  },
  searchBarPopoverContent: {
    width: 'var(--anchor-width)',
    minWidth: '18rem',
    transformOrigin: 'var(--transform-origin)',
    borderRadius: '12px',
    backgroundColor: colors.popover,
    padding: '0px',
    color: colors.popoverForeground,
    boxShadow: shadows.overlay,
    outlineStyle: {
      default: 'none',
      '@media (forced-colors: active)': 'solid',
    },
    outlineWidth: {
      default: null,
      '@media (forced-colors: active)': '2px',
    },
    outlineColor: {
      default: null,
      '@media (forced-colors: active)': 'transparent',
    },
    outlineOffset: {
      default: null,
      '@media (forced-colors: active)': '2px',
    },
  },
  searchBarDiv3: {
    maxHeight: 'min(28rem, 70dvh)',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    padding: '0.375rem',
  },
  searchBarSection: {
    paddingBottom: '0.25rem',
  },
  searchBarP: {
    paddingInline: '0.625rem',
    paddingTop: '0.375rem',
    paddingBottom: '0.25rem',
    fontSize: '11px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    color: colors.mutedForeground,
  },
  searchBarWand2: {
    width: '0.875rem',
    height: '0.875rem',
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  searchBarSpan: {
    minWidth: '0px',
    flex: '1',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: colors.foreground,
  },
  searchBarSpan2: {
    flexShrink: 0,
    fontSize: '0.75rem',
    lineHeight: lineHeights.textXs,
    color: colors.mutedForeground,
  },
  searchBarSectionDivided: {
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    paddingTop: '0.25rem',
  },
  searchBarDiv4: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingInline: '0.625rem',
    paddingTop: '0.25rem',
  },
  searchBarSpan3: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.375rem',
    fontSize: '11px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    color: colors.mutedForeground,
  },
  searchBarClock: {
    width: '0.75rem',
    height: '0.75rem',
  },
  searchBarButton: {
    minHeight: {
      default: '2.75rem',
      '@media (min-width: 48rem)': '2rem',
    },
    paddingInline: {
      default: '0.5rem',
      ':has( > svg)': '0.625rem',
    },
    fontSize: '0.75rem',
    lineHeight: lineHeights.textXs,
    color: {
      default: colors.mutedForeground,
      ':hover': {
        default: null,
        '@media (hover: hover)': colors.accentForeground,
      },
    },
  },
  historyEntry: {
    display: 'grid',
    gap: '0.25rem',
    flex: '1',
    minWidth: '0px',
  },
  historyLabels: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: '0.25rem',
    minWidth: '0px',
    fontSize: '11.5px',
    color: colors.mutedForeground,
  },
  historyTag: {
    backgroundColor: colors.muted,
    borderRadius: '4px',
    paddingInline: '0.375rem',
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
  },
  searchBarSpan4: {
    minWidth: '0px',
    flex: '1',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  searchBarSearch2: {
    width: '1rem',
    height: '1rem',
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: 'opacity',
    transitionTimingFunction: 'cubic-bezier(0.25, 0.1, 0.25, 1)',
    transitionDuration: '200ms',
    opacity: {
      default: '0%',
      [stylex.when.ancestor('[data-highlighted]')]: '100%',
      '@media (hover: hover)': {
        default: null,
        [stylex.when.ancestor('[data-highlighted]')]: '100%',
        [stylex.when.ancestor(':hover')]: '100%',
      },
    },
  },
  searchBarSlidersHorizontal: {
    width: '0.875rem',
    height: '0.875rem',
    flexShrink: 0,
    color: colors.primary,
  },
  searchBarSpan5: {
    minWidth: '0px',
    flex: '1',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 700,
  },
  searchBarSpan6: {
    display: {
      default: 'none',
      '@media (min-width: 40rem)': 'inline',
    },
    flexShrink: 0,
    fontSize: '0.75rem',
    lineHeight: lineHeights.textXs,
    color: colors.mutedForeground,
  },
  searchBarDiv5: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '0.75rem',
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    paddingInline: '1rem',
    paddingBlock: '0.5rem',
    fontSize: '11px',
    color: colors.mutedForeground,
  },
  searchBarSpan7: {
    display: 'flex',
    alignItems: 'center',
    gap: '0.375rem',
  },
  searchBarI: {
    width: '0.375rem',
    height: '0.375rem',
    borderRadius: 'calc(infinity * 1px)',
  },
  searchBarIAdvancedDraft: {
    backgroundColor: colors.primary,
  },
  searchBarINotAdvancedDraft: {
    backgroundColor: `color-mix(in oklab, ${colors.mutedForeground} 40%, transparent)`,
  },
  searchBarSpan8: {
    display: {
      default: 'none',
      '@media (min-width: 40rem)': 'inline',
    },
  },
  searchBarKbd: {
    pointerEvents: 'none',
    position: 'absolute',
    top: 'calc(1 / 2 * 100%)',
    right: '0.75rem',
    display: {
      default: 'none',
      [stylex.when.ancestor(':focus-within', searchMarker)]: 'none',
      '@media (min-width: 64rem)': 'inline-flex',
    },
    height: '1.5rem',
    minWidth: '1.5rem',
    translate: '0 calc(calc(1 / 2 * 100%) * -1)',
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: '6px',
    backgroundColor: colors.background,
    paddingInline: '0.375rem',
    fontSize: '11px',
    color: colors.mutedForeground,
    boxShadow: shadows.vercelRing,
  },
  searchBarButton2: {
    position: 'absolute',
    top: '0px',
    right: '0px',
    width: '2.75rem',
    height: '2.75rem',
    borderRadius: '12px',
    color: {
      default: colors.mutedForeground,
      ':hover': {
        default: null,
        '@media (hover: hover)': colors.foreground,
      },
    },
    backgroundColor: {
      default: null,
      ':hover': {
        default: null,
        '@media (hover: hover)': 'transparent',
      },
    },
  },
  searchBarX: {
    width: '1rem',
    height: '1rem',
  },
  searchBarButton3: {
    height: '2.75rem',
    minWidth: '2.75rem',
    flexShrink: 0,
    borderRadius: '12px',
    backgroundColor: {
      default: colors.foreground,
      ':active': {
        default: `color-mix(in oklab, ${colors.foreground} 75%, transparent)`,
        ':hover': {
          default: null,
          '@media (hover: hover)': `color-mix(in oklab, ${colors.foreground} 75%, transparent)`,
        },
      },
      ':hover': {
        default: null,
        '@media (hover: hover)': `color-mix(in oklab, ${colors.foreground} 85%, transparent)`,
      },
    },
    paddingInline: {
      default: '1rem',
      ':has( > svg)': '0.75rem',
    },
    color: colors.background,
  },
  searchBarButton4: {
    height: '2.75rem',
    minWidth: '2.75rem',
    flexShrink: 0,
    gap: '0.375rem',
    borderRadius: '12px',
    paddingInline: {
      default: '0px',
      ':has( > svg)': '0.75rem',
      '@media (min-width: 64rem)': '0.75rem',
    },
    color: {
      default: colors.mutedForeground,
      ':hover': {
        default: null,
        '@media (hover: hover)': colors.foreground,
      },
    },
  },
  searchBarSpan9: {
    display: {
      default: 'none',
      '@media (min-width: 64rem)': 'inline',
    },
    fontSize: '13px',
  },
  searchBarUl: {
    marginTop: '0.625rem',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '0.375rem',
  },
  searchBarSpan10: {
    fontSize: '11px',
    fontWeight: 700,
  },
  searchBarSpanNOT: {
    color: colors.destructive,
  },
  searchBarSpan11: {
    display: 'inline-flex',
    height: '1.75rem',
    maxWidth: '16rem',
    alignItems: 'center',
    borderRadius: '6px',
    backgroundColor: colors.muted,
    fontSize: '0.75rem',
    lineHeight: lineHeights.textXs,
  },
  searchBarButton5: {
    minWidth: '0px',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    borderTopLeftRadius: '6px',
    borderBottomLeftRadius: '6px',
    paddingRight: '0.25rem',
    paddingLeft: '0.625rem',
    outlineStyle: 'none',
    color: {
      default: null,
      ':hover': {
        default: null,
        '@media (hover: hover)': colors.foreground,
      },
    },
    boxShadow: {
      default: null,
      ':focus-visible': `0 0 0 2px ${colors.ring}`,
    },
  },
  searchBarButton6: {
    display: 'flex',
    width: '1.75rem',
    height: '1.75rem',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopRightRadius: '6px',
    borderBottomRightRadius: '6px',
    color: {
      default: colors.mutedForeground,
      ':hover': {
        default: null,
        '@media (hover: hover)': colors.foreground,
      },
    },
    outlineStyle: 'none',
    backgroundColor: {
      default: null,
      ':hover': {
        default: null,
        '@media (hover: hover)': colors.accentPressed,
      },
    },
    boxShadow: {
      default: null,
      ':focus-visible': `0 0 0 2px ${colors.ring}`,
    },
    pointerEvents: {
      default: null,
      ':disabled': 'none',
    },
    opacity: {
      default: null,
      ':disabled': '40%',
    },
  },
  searchBarX2: {
    width: '0.875rem',
    height: '0.875rem',
  },
});
