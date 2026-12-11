/** Database navigation and unadapted-journal behavior for CFP tracking. */

import type { InfiniteData } from '@tanstack/react-query';
import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { READER_DOCK_MEDIA_QUERY } from '@/lib/use-media-query';

import { CfpTrackingView } from '@/components/cfp/cfp-tracking-view';
import { cfpFollowId, useCfpFollowing } from '@/components/cfp/cfp-following';
import { cfpNoticesQuery, type CfpJournalSummary, type CfpNoticePage } from '@/lib/api';
import { findCfpFixturePage } from '@/tests/fixtures/cfp-pages';
import { SELECTED_DATABASE_KEY } from '@/lib/api/client';
import { server } from '@/tests/mocks/server';
import { readRouterUrl, renderWithQuery } from '@/tests/render';

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({ user: { id: 31, username: 'cfp_user', is_admin: false } }),
}));

const DATABASES = [
  'ccf_computer_journals.sqlite',
  'chinese_journals.sqlite',
  'english_journals.sqlite',
];

/** Build an API journal summary, keeping unknown sources explicitly unadapted. */
function journal(catalogId: string, title: string): CfpJournalSummary {
  return (
    findCfpFixturePage(catalogId)?.journal ?? {
      catalogId,
      catalogAliases: [],
      title,
      allIssns: [],
      titleAliases: [],
      coverage: 'unadapted',
      noticeCount: 0,
      currentCount: 0,
      stateCounts: {},
      canRefresh: false,
      refreshStatus: 'unadapted',
    }
  );
}

const JOURNALS = new Map<string, CfpJournalSummary[]>(
  Object.entries({
    [DATABASES[0]]: [
      journal('issn-1949-3045', 'IEEE Transactions on Affective Computing'),
      journal('issn-unadapted', '未适配示例期刊'),
    ],
    [DATABASES[1]]: [journal('issn-1004-4833', '审计与经济研究')],
    [DATABASES[2]]: [journal('issn-0022-2429', 'Journal of Marketing')],
  }),
);

/** Return one complete lightweight catalog response. */
function catalog(items: CfpJournalSummary[], database: string) {
  return {
    database,
    evaluatedAt: 1789473600,
    items,
    summary: {
      journals: items.length,
      adaptedJournals: items.filter((item) => item.coverage === 'adapted').length,
      notices: items.reduce((count, item) => count + item.noticeCount, 0),
      currentNotices: items.reduce((count, item) => count + item.currentCount, 0),
    },
  };
}

/** Provide an explicitly server-filtered notice page for the request. */
function noticePage(catalogId: string, includeClosed: boolean): CfpNoticePage {
  const base = findCfpFixturePage(catalogId);
  const selected = base?.journal ?? journal(catalogId, '未适配示例期刊');
  const items = (base?.items ?? []).filter(
    (notice) => includeClosed || !['closed', 'historical'].includes(notice.state),
  );
  return {
    journal: selected,
    evaluatedAt: 1789473600,
    items,
    page: { total: items.length, limit: 50, offset: 0, next_cursor: null, has_more: false },
  };
}

/** Use a single metadata entry to exercise one source state. */
function mockSingleJournal(catalogId: string, title: string) {
  server.use(
    http.get('http://localhost/api/cfp/journals', ({ request }) =>
      HttpResponse.json(
        catalog([journal(catalogId, title)], new URL(request.url).searchParams.get('db')!),
      ),
    ),
  );
}

/** Render the CFP page under isolated URL and query state. */
function renderCfp(searchParams = '?view=cfp-tracking') {
  return renderWithQuery(<CfpTrackingView />, { url: `/${searchParams}` });
}

/**
 * Resolve a queried element once its panel entrance has finished and it is visible.
 *
 * @param query - Pending Testing Library query.
 * @returns The visible element.
 */
async function findVisible(query: Promise<HTMLElement>): Promise<HTMLElement> {
  const element = await query;
  await waitFor(() => expect(element).toBeVisible());
  return element;
}

const originalMatchMedia = window.matchMedia;

/**
 * Report the docked reading-desk layout so selected journal details render inline.
 *
 * @param query - Browser media query string.
 * @returns Static media-query result.
 */
function dockedMediaQuery(query: string): MediaQueryList {
  return {
    matches: query === READER_DOCK_MEDIA_QUERY,
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    addListener: () => undefined,
    dispatchEvent: () => false,
    removeEventListener: () => undefined,
    removeListener: () => undefined,
  };
}

afterEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  });
});

beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: dockedMediaQuery,
  });
  window.localStorage.clear();
  server.use(
    http.get('http://localhost/api/meta/databases', () => HttpResponse.json(DATABASES)),
    http.get('http://localhost/api/cfp/journals', ({ request }) => {
      const database = new URL(request.url).searchParams.get('db')!;
      return HttpResponse.json(catalog(JOURNALS.get(database) ?? [], database));
    }),
    http.get('http://localhost/api/cfp/journals/:catalogId/notices', ({ request, params }) =>
      HttpResponse.json(
        noticePage(
          String(params.catalogId),
          new URL(request.url).searchParams.get('include_closed') === 'true',
        ),
      ),
    ),
  );
});

afterEach(() => vi.useRealTimers());

/** Keep notice projections stable during sidebar search while refreshing changed stored notices. */
async function reusesUnchangedNoticePages(): Promise<void> {
  const user = userEvent.setup();
  const { queryClient } = await renderCfp(
    `?view=cfp-tracking&cfp_db=${DATABASES[0]}&cfp_journal=issn-1949-3045`,
  );
  const title = noticePage('issn-1949-3045', false).items[0].title;
  await screen.findByRole('heading', { name: title }, { timeout: 3000 });
  const queryKey = cfpNoticesQuery({
    dbName: DATABASES[0],
    catalogId: 'issn-1949-3045',
    includeClosed: false,
  }).queryKey;
  const data = queryClient.getQueryData<InfiniteData<CfpNoticePage>>(queryKey)!;
  const flatten = vi.spyOn(data.pages, 'flatMap');
  try {
    await user.type(screen.getByRole('textbox', { name: '搜索征稿期刊' }), 'IEEE');
    expect(screen.getByRole('heading', { name: title })).toBeVisible();
    expect(flatten).not.toHaveBeenCalled();
  } finally {
    flatten.mockRestore();
  }
  await act(async () => {
    queryClient.setQueryData<InfiniteData<CfpNoticePage>>(queryKey, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.map((notice) => ({ ...notice, title: `${notice.title} updated` })),
      })),
    });
  });
  await findVisible(screen.findByRole('heading', { name: `${title} updated` }));
  expect(screen.queryByRole('heading', { name: title })).toBeNull();
}

/** Exercise an exclusive gate, a missing cutoff and a contradictory date from the same journal. */
async function navigatesDeadlineAndFollowedCalls() {
  const user = userEvent.setup();
  const base = noticePage('issn-1949-3045', false);
  const original = base.items[0];
  const selected = {
    ...original,
    id: 'proposal',
    title: 'Proposal gate',
    entryDeadline: {
      ...original.entryDeadline!,
      date: '2026-09-23',
      stage: 'proposal',
      isExclusive: true,
    },
  };
  const requests: (string | null)[] = [];
  server.use(
    http.get('http://localhost/api/cfp/journals', () =>
      HttpResponse.json({
        ...catalog([base.journal], DATABASES[0]),
        deadlines: [
          original,
          { ...original, id: 'unknown', title: 'No date', entryDeadline: null, state: 'undated' },
          { ...original, id: 'conflict', title: 'Conflict', state: 'uncertain' },
          selected,
        ].map((item) => ({ ...item, catalogId: base.journal.catalogId })),
      }),
    ),
    http.get('http://localhost/api/cfp/journals/:catalogId/notices', ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      requests.push(cursor);
      return HttpResponse.json({
        ...base,
        items: cursor ? [selected] : [original],
        page: {
          total: 2,
          limit: 1,
          offset: cursor ? 1 : 0,
          next_cursor: cursor ? null : 'next',
          has_more: !cursor,
        },
      });
    }),
  );
  await renderCfp();
  await screen.findByRole('heading', { name: original.title }, { timeout: 3000 });
  await user.click(screen.getByRole('radio', { name: '截止日' }));
  const sidebar = within(screen.getByRole('region', { name: '征稿期刊' }));
  expect(sidebar.getAllByRole('heading', { level: 2 }).map((item) => item.textContent)).toEqual([
    '7 天内',
    '90 天后',
    '未注明截止日',
    '时间待确认',
  ]);
  expect(sidebar.getByRole('button', { name: /提案截止 2026-09-23 前/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await screen.findByRole('heading', { name: selected.title }, { timeout: 3000 });
  expect(requests).toEqual([null, 'next']);
  await user.click(screen.getByRole('button', { name: '关注征稿' }));
  await user.click(screen.getByRole('radio', { name: '关注' }));
  expect(sidebar.getByRole('button', { name: /Proposal gate/ })).toBeVisible();
  expect(sidebar.queryByRole('button', { name: /No date/ })).toBeNull();
  await user.click(screen.getByRole('button', { name: '取消关注征稿' }));
  expect(sidebar.queryByRole('button', { name: /Proposal gate/ })).toBeNull();
}

/** Narrow layouts load the directory only until a specific notice is requested. */
async function defersMobileNoticeRequests() {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
  const user = userEvent.setup();
  const requests: string[] = [];
  server.use(
    http.get('http://localhost/api/cfp/journals/:catalogId/notices', ({ params }) => {
      requests.push(String(params.catalogId));
      return HttpResponse.json(noticePage(String(params.catalogId), false));
    }),
  );
  await renderCfp();
  const journalButton = await screen.findByRole('button', { name: /IEEE Transactions/ });
  expect(requests).toEqual([]);
  await user.click(journalButton);
  await screen.findByRole('heading', { name: /When Affective Computing/ });
  expect(requests).toEqual(['issn-1949-3045']);
}

/** Opening from a paper on a phone goes straight to the journal and consumes the open flag. */
async function opensJournalLinkOnMobile() {
  Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
  const { router } = await renderCfp(
    `?view=cfp-tracking&cfp_db=${DATABASES[0]}&cfp_journal=issn-1949-3045&cfp_open=1`,
  );
  const reader = await screen.findByRole('dialog');
  await within(reader).findByRole('heading', { name: /When Affective Computing/ });
  expect(readRouterUrl(router)).toContain('cfp_journal=issn-1949-3045');
  expect(readRouterUrl(router)).not.toContain('cfp_open');
}

/** Removing a local reference to an expired call needs confirmation. */
async function confirmsMissingCallCleanup() {
  const user = userEvent.setup();
  const { result } = renderHook(() => useCfpFollowing(31, DATABASES[0]));
  const key = cfpFollowId('journal', 'removed');
  act(() => {
    result.current.update([key], true);
  });
  await renderCfp();
  await screen.findByRole('heading', { name: /When Affective Computing/ });
  await user.click(screen.getByRole('radio', { name: '关注' }));
  await user.click(screen.getByRole('button', { name: /清理已结束或移除的关注/ }));
  expect(result.current.ids.has(key)).toBe(true);
  await user.click(await screen.findByRole('button', { name: '移除关注' }));
  expect(result.current.ids.has(key)).toBe(false);
}

/** Verify local follows never leak into another database or signed-in account. */
function isolatesFollowedCalls() {
  const { result, rerender } = renderHook(({ database, id }) => useCfpFollowing(id, database), {
    initialProps: { database: DATABASES[0], id: 31 },
  });
  const key = cfpFollowId('journal', 'notice');
  act(() => {
    result.current.update([key], true);
  });
  expect(result.current.ids.has(key)).toBe(true);
  rerender({ database: DATABASES[1], id: 31 });
  expect(result.current.ids.size).toBe(0);
  rerender({ database: DATABASES[0], id: 32 });
  expect(result.current.ids.size).toBe(0);
  rerender({ database: DATABASES[0], id: 31 });
  expect(result.current.ids.has(key)).toBe(true);
}

describe('CFP tracking', () => {
  test(
    'opens a later page by gate and follows only the selected call',
    navigatesDeadlineAndFollowedCalls,
  );
  test('defers notice requests until the reader opens on phones', defersMobileNoticeRequests);
  test('opens an article link in the mobile reading sheet once', opensJournalLinkOnMobile);
  test('removes expired follows only after confirmation', confirmsMissingCallCleanup);
  test('keeps local follows private to each account and database', isolatesFollowedCalls);
  test('reuses notice pages while searching journals', reusesUnchangedNoticePages);
  test('defaults to current calls and alphabetizes independently expandable groups', async () => {
    const user = userEvent.setup();
    const base = journal('issn-1949-3045', 'IEEE Transactions on Affective Computing');
    const items: CfpJournalSummary[] = [
      { ...base, catalogId: 'z-inactive', title: 'Zulu Inactive', currentCount: 0 },
      journal('z-unadapted', 'Zulu Unadapted'),
      { ...base, catalogId: 'z-current', title: 'Zulu Current' },
      { ...base, catalogId: 'a-current', title: 'Alpha Current' },
      { ...base, catalogId: 'a-inactive', title: 'Alpha Inactive', currentCount: 0 },
      journal('a-unadapted', 'Alpha Unadapted'),
    ];
    server.use(
      http.get('http://localhost/api/cfp/journals', () =>
        HttpResponse.json(catalog(items, DATABASES[0])),
      ),
    );
    await renderCfp();
    const current = await screen.findByRole('button', { name: /^正在征稿/ });
    const inactive = screen.getByRole('button', { name: /^当前未征稿/ });
    const unadapted = screen.getByRole('button', { name: /^暂未适配/ });
    expect(current).toHaveAttribute('aria-expanded', 'true');
    expect(inactive).toHaveAttribute('aria-expanded', 'false');
    expect(unadapted).toHaveAttribute('aria-expanded', 'false');
    expect(
      within(screen.getByRole('region', { name: '正在征稿期刊' }))
        .getAllByRole('button')
        .map((button) => button.title),
    ).toEqual(['Alpha Current', 'Zulu Current']);
    await user.click(inactive);
    expect(
      within(screen.getByRole('region', { name: '当前未征稿期刊' }))
        .getAllByRole('button')
        .map((button) => button.title),
    ).toEqual(['Alpha Inactive', 'Zulu Inactive']);
    await user.click(unadapted);
    expect(
      within(screen.getByRole('region', { name: '暂未适配期刊' }))
        .getAllByRole('button')
        .map((button) => button.title),
    ).toEqual(['Alpha Unadapted', 'Zulu Unadapted']);
    await user.click(current);
    expect(current).toHaveAttribute('aria-expanded', 'false');
    expect(inactive).toHaveAttribute('aria-expanded', 'true');
  });

  test('shows structured requirements for a maintained journal with no articles', async () => {
    await renderCfp();
    await findVisible(
      screen.findByRole(
        'heading',
        { name: /When Affective Computing Meets Multimodal/ },
        { timeout: 3000 },
      ),
    );
    expect(screen.getByText('2026/12/30')).toBeVisible();
    expect(screen.getByText('论文截止')).toBeVisible();
    expect(screen.getByRole('region', { name: '投稿要求' })).toBeVisible();
    expect(screen.getByText(/Manuscripts should not be published/)).toBeVisible();
    expect(screen.getByRole('link', { name: '查看征稿原文' })).toHaveAttribute('target', '_blank');
  });

  test('renders English source excerpts when browsing the English database', async () => {
    await renderCfp('?view=cfp-tracking&cfp_db=english_journals.sqlite');
    await findVisible(
      screen.findByRole('heading', {
        name: 'Call for Papers | Journal of Marketing: Special Issue on Organic Marketing Theory',
      }),
    );
    expect(screen.getByText(/What is material is that the theory/)).toBeVisible();
    expect(screen.getByText(/All submissions will go through Journal of Marketing/)).toBeVisible();
    expect(screen.queryByText('营销领域原创理论')).toBeNull();
  });

  test('leaves unavailable excerpts absent while keeping a confirmed call and its dates', async () => {
    mockSingleJournal('issn-0022-2380', 'Journal of Management Studies');
    await renderCfp('?view=cfp-tracking&cfp_db=english_journals.sqlite');
    const heading = await findVisible(
      screen.findByRole('heading', {
        name: 'Special Issue Call for Papers: The Dark Sides of Digital Communication',
      }),
    );
    const card = within(heading.closest('article')!);
    expect(card.queryByRole('region', { name: '投稿范围' })).toBeNull();
    expect(card.queryByRole('region', { name: '投稿要求' })).toBeNull();
    expect(card.getByRole('link', { name: '查看征稿原文' })).toBeVisible();
  });

  test('shows invitation restrictions for newly adapted collection calls', async () => {
    mockSingleJournal('issn-0001-5903', 'Acta Informatica');
    await renderCfp();
    const heading = await findVisible(
      screen.findByRole('heading', { name: 'By Invite Only - RF70' }),
    );
    expect(within(heading.closest('article')!).getByText('仅限受邀投稿')).toBeVisible();
  });

  test('shows a verified empty source without implying that regular submissions are closed', async () => {
    mockSingleJournal('issn-1067-5027', 'Journal of the American Medical Informatics Association');
    await renderCfp('?view=cfp-tracking&cfp_db=english_journals.sqlite');
    await findVisible(screen.findByRole('heading', { name: '暂无已收录的征稿公告' }));
    expect(screen.getByText(/General submissions are still open/)).toBeVisible();
    expect(screen.queryByRole('heading', { name: '暂未适配' })).toBeNull();
    expect(screen.getByRole('link', { name: '查看期刊说明' })).toHaveAttribute('target', '_blank');
    expect(document.querySelectorAll('[data-slot="cfp-notice"]')).toHaveLength(0);
  });

  test('keeps archived calls hidden until the user includes historical results', async () => {
    const user = userEvent.setup();
    mockSingleJournal('issn-1004-3306', '保险研究');
    await renderCfp('?view=cfp-tracking&cfp_db=chinese_journals.sqlite');
    await findVisible(screen.findByRole('heading', { name: '暂无已收录的进行中征稿' }));
    await user.click(screen.getByRole('checkbox', { name: '显示已结束及历史' }));
    await findVisible(
      screen.findByRole('heading', { name: '“保险在普惠金融中的作用”选题讨论会征稿启事' }),
    );
    expect(screen.getByText('已结束')).toBeVisible();
  });

  test('retains conflicting source timelines for inspection without inventing a cutoff', async () => {
    const user = userEvent.setup();
    mockSingleJournal('issn-0024-6301', 'Long Range Planning');
    await renderCfp('?view=cfp-tracking&cfp_db=english_journals.sqlite');
    await findVisible(screen.findByText('投稿时间待确认'));
    expect(screen.queryByText('征稿中')).toBeNull();
    const trigger = screen.getByRole('button', { name: '查看原文时间说明' });
    await user.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const timeline = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
    expect(timeline).toHaveTextContent('October 1st 2026');
    expect(timeline).toHaveTextContent('November 1, 2026');
  });

  test('leaves an unadapted journal empty and does not show guessed calls or external links', async () => {
    const user = userEvent.setup();
    await renderCfp();
    await user.click(await screen.findByRole('button', { name: /^暂未适配/ }));
    await user.click(await screen.findByRole('button', { name: /未适配示例期刊/ }));
    await findVisible(screen.findByRole('heading', { name: '暂未适配' }));
    expect(document.querySelectorAll('[data-slot="cfp-notice"]')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: '查看征稿原文' })).toBeNull();
  });

  test('uses database-scoped journal selection without changing article-search preferences', async () => {
    window.localStorage.setItem(SELECTED_DATABASE_KEY, 'article-search.sqlite');
    await renderCfp('?view=cfp-tracking&cfp_db=chinese_journals.sqlite&cfp_journal=issn-1949-3045');
    await findVisible(screen.findByRole('heading', { name: '审计与经济研究' }));
    expect(
      screen.queryByRole('heading', { name: /When Affective Computing Meets Multimodal/ }),
    ).toBeNull();
    expect(window.localStorage.getItem(SELECTED_DATABASE_KEY)).toBe('article-search.sqlite');
  });

  test('supports journal search and recovers invalid database and journal URL values', async () => {
    const user = userEvent.setup();
    await renderCfp('?view=cfp-tracking&cfp_db=missing.sqlite&cfp_journal=missing');
    await screen.findByRole('heading', { name: /When Affective Computing Meets Multimodal/ });
    await user.type(screen.getByRole('textbox', { name: '搜索征稿期刊' }), '未适配');
    const sidebar = screen.getByRole('region', { name: '征稿期刊' });
    expect(within(sidebar).queryByRole('button', { name: /Affective/ })).toBeNull();
    expect(within(sidebar).getByRole('button', { name: /未适配示例期刊/ })).toBeVisible();
  });

  test('reports metadata errors separately from unsupported adaptation', async () => {
    server.use(
      http.get('http://localhost/api/cfp/journals', () =>
        HttpResponse.json({ detail: '目录读取失败' }, { status: 503 }),
      ),
    );
    await renderCfp();
    await findVisible(screen.findByRole('heading', { name: '加载征稿期刊失败' }));
    expect(screen.queryByRole('heading', { name: '暂未适配' })).toBeNull();
    expect(screen.getByRole('button', { name: '重试' })).toBeVisible();
  });

  test('renders server state even when the browser clock is wrong', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2100-01-01T12:00:00Z'));
    await renderCfp();
    await findVisible(screen.findByText('征稿中'));
  });

  test('loads more original notices and uses server totals instead of loaded item counts', async () => {
    const user = userEvent.setup();
    const base = noticePage('issn-1949-3045', false);
    const requests: (string | null)[] = [];
    server.use(
      http.get('http://localhost/api/cfp/journals/:catalogId/notices', ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        requests.push(cursor);
        return HttpResponse.json({
          ...base,
          journal: { ...base.journal, currentCount: 17 },
          items: cursor
            ? [{ ...base.items[0], id: 'second', title: 'Second original notice' }]
            : base.items,
          page: {
            total: 17,
            limit: 1,
            offset: cursor ? 1 : 0,
            next_cursor: cursor ? null : 'next-page',
            has_more: !cursor,
          },
        });
      }),
    );
    await renderCfp();
    await findVisible(screen.findByText('17 条已收录征稿'));
    await user.click(screen.getByRole('button', { name: '加载更多征稿' }));
    await findVisible(screen.findByRole('heading', { name: 'Second original notice' }));
    expect(document.querySelectorAll('[data-slot="cfp-notice"]')).toHaveLength(2);
    expect(requests).toEqual([null, 'next-page']);
  });

  test('discards stale cursor pages and reads the new first page after a 409', async () => {
    const user = userEvent.setup();
    const base = noticePage('issn-1949-3045', false);
    let hasChanged = false;
    const requests: (string | null)[] = [];
    server.use(
      http.get('http://localhost/api/cfp/journals/:catalogId/notices', ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        requests.push(cursor);
        if (cursor) {
          hasChanged = true;
          return HttpResponse.json({ detail: 'CFP page changed' }, { status: 409 });
        }
        return HttpResponse.json({
          ...base,
          items: [
            {
              ...base.items[0],
              id: hasChanged ? 'new' : 'old',
              title: hasChanged ? 'New server snapshot' : 'Old server snapshot',
            },
          ],
          page: {
            total: hasChanged ? 1 : 2,
            limit: 1,
            offset: 0,
            next_cursor: hasChanged ? null : 'stale-page',
            has_more: !hasChanged,
          },
        });
      }),
    );
    await renderCfp();
    await user.click(await screen.findByRole('button', { name: '加载更多征稿' }));
    await findVisible(screen.findByRole('heading', { name: 'New server snapshot' }));
    expect(screen.queryByRole('heading', { name: 'Old server snapshot' })).toBeNull();
    expect(requests).toEqual([null, 'stale-page', null]);
  });

  test('shows notice API failures without bundled data and preserves journal navigation', async () => {
    const user = userEvent.setup();
    server.use(
      http.get('http://localhost/api/cfp/journals/:catalogId/notices', () =>
        HttpResponse.json({ detail: 'Stored notice read failed' }, { status: 503 }),
      ),
    );
    await renderCfp();
    await findVisible(screen.findByRole('heading', { name: '加载征稿需求失败' }));
    expect(document.querySelectorAll('[data-slot="cfp-notice"]')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: /^暂未适配/ }));
    expect(screen.getByRole('button', { name: /未适配示例期刊/ })).toBeVisible();
  });

  test('starts from the first cursor when the historical filter changes', async () => {
    const user = userEvent.setup();
    const base = noticePage('issn-1949-3045', false);
    const requests: [boolean, string | null][] = [];
    server.use(
      http.get('http://localhost/api/cfp/journals/:catalogId/notices', ({ request }) => {
        const url = new URL(request.url);
        const includeClosed = url.searchParams.get('include_closed') === 'true';
        const cursor = url.searchParams.get('cursor');
        requests.push([includeClosed, cursor]);
        return HttpResponse.json({
          ...base,
          items: [
            {
              ...base.items[0],
              id: includeClosed ? 'history' : (cursor ?? 'first'),
              title: includeClosed
                ? 'Historical response'
                : cursor
                  ? 'Second current response'
                  : 'First current response',
            },
          ],
          page: {
            total: includeClosed ? 1 : 2,
            limit: 1,
            offset: cursor ? 1 : 0,
            next_cursor: includeClosed || cursor ? null : 'next',
            has_more: !includeClosed && !cursor,
          },
        });
      }),
    );
    await renderCfp();
    await user.click(await screen.findByRole('button', { name: '加载更多征稿' }));
    await screen.findByRole('heading', { name: 'Second current response' });
    await user.click(screen.getByRole('checkbox', { name: '显示已结束及历史' }));
    await findVisible(screen.findByRole('heading', { name: 'Historical response' }));
    expect(screen.queryByRole('heading', { name: 'Second current response' })).toBeNull();
    expect(requests).toEqual([
      [false, null],
      [false, 'next'],
      [true, null],
    ]);
  });

  test('ignores a late response for a previously selected journal', async () => {
    const user = userEvent.setup();
    let releaseResponse = () => {};
    let markStarted = () => {};
    let didFinish = false;
    const delayed = new Promise<void>((resolve) => {
      releaseResponse = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    server.use(
      http.get('http://localhost/api/cfp/journals/issn-1949-3045/notices', async () => {
        markStarted();
        await delayed;
        didFinish = true;
        return HttpResponse.json(noticePage('issn-1949-3045', false));
      }),
    );
    await renderCfp();
    await started;
    await user.click(await screen.findByRole('button', { name: /^暂未适配/ }));
    await user.click(screen.getByRole('button', { name: /未适配示例期刊/ }));
    await findVisible(screen.findByRole('heading', { name: '暂未适配' }));
    releaseResponse();
    await waitFor(() => expect(didFinish).toBe(true));
    expect(
      screen.queryByRole('heading', { name: /When Affective Computing Meets Multimodal/ }),
    ).toBeNull();
    expect(screen.getByRole('button', { name: /未适配示例期刊/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });
});
