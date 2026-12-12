/**
 * Verify cross-database basket identity, comparison, partial saves and selection-only export.
 */

import type { ReactNode } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, test, vi } from 'vite-plus/test';

import { BasketSlot, ReadingBasket } from '@/components/reading/reading-basket';
import { SelectionExport } from '@/components/reading/selection-export';
import { FavoritesPageContent } from '@/components/favorites/favorites-page-content';
import { CLIENT_PLATFORM } from '@/lib/platform';
import { favoriteArticlePageResponse } from '@/tests/mocks/handlers/favorites';
import { hashedId } from '@/tests/mocks/ids';
import { server } from '@/tests/mocks/server';
import { renderWithQuery } from '@/tests/render';

const BASKET = vi.hoisted(() => ({
  items: [] as { articleId: string; dbName: string }[],
  remove: vi.fn(),
  download: vi.fn(),
}));

vi.mock('@/lib/reading', () => ({
  useReadingBasket: () => ({
    items: BASKET.items,
    isError: false,
    isLoading: false,
    remove: BASKET.remove,
  }),
  downloadReadingExport: BASKET.download,
}));

vi.mock('@/components/feature/article-dialog-card', () => ({
  ArticleDialogCard: ({ leading }: { leading?: ReactNode }) => <div>{leading}</div>,
}));

vi.mock('@/components/feature/use-visible-page-list', () => ({
  useVisiblePageList: () => ({ visiblePages: 1 }),
}));

/** Install articles with colliding IDs and journal-specific ratings. */
function installBasketFixtures() {
  BASKET.items = ['alpha', 'beta', 'gamma'].map((name) => ({
    dbName: `${name}.sqlite`,
    articleId: hashedId(1001),
  }));
  BASKET.remove.mockClear();
  BASKET.download.mockResolvedValue({ blob: new Blob(['data']), filename: 'selection.ris' });
  BASKET.download.mockClear();
  server.use(
    http.get('http://localhost/api/favorites/folders', () =>
      HttpResponse.json([
        { id: 3, name: 'Reading', is_tracking: false, article_count: 3, created_at: 1 },
      ]),
    ),
    http.get('http://localhost/api/articles/:articleId', ({ request, params }) => {
      const database = new URL(request.url).searchParams.get('db');
      return HttpResponse.json({
        article_id: params.articleId,
        journal_id: hashedId(123),
        journal_title: 'Journal One',
        title: `Study ${database}`,
        authors: ['Jane Smith'],
        abstract:
          database === 'gamma.sqlite'
            ? 'Maps on $\\mathbb{P}^1$'
            : database === 'alpha.sqlite'
              ? null
              : `Original abstract from ${database}`,
        date: '2025-01-01',
        date_precision: 'year',
        retraction_dois: database === 'alpha.sqlite' ? ['10.0000/retracted'] : [],
      });
    }),
    http.get('http://localhost/api/journals/:journalId', ({ request }) =>
      HttpResponse.json({
        utd_rating: 'UTD24',
        abs_rating: new URL(request.url).searchParams.get('db') === 'alpha.sqlite' ? '4*' : '3',
      }),
    ),
  );
}

beforeEach(installBasketFixtures);

/** Open a basket and wait for its first article. */
async function openBasket() {
  const user = userEvent.setup();
  await renderWithQuery(<ReadingBasket />);
  await user.click(screen.getByRole('button', { name: `已暂存 ${BASKET.items.length} 篇` }));
  await screen.findByRole('checkbox', { name: /选择 Study beta/ });
  return user;
}

test('moves the basket trigger into the active header without losing selection', async () => {
  const user = userEvent.setup();
  const view = await renderWithQuery(
    <ReadingBasket>
      <BasketSlot label="暂存篮" />
    </ReadingBasket>,
  );
  const trigger = screen.getByRole('button', { name: '暂存篮，已暂存 3 篇' });
  expect(trigger.closest('[data-basket-slot]')).toHaveAttribute('data-basket-slot', '暂存篮');
  await user.click(trigger);
  await user.click(await screen.findByRole('checkbox', { name: /选择 Study beta/ }));
  await user.keyboard('{Escape}');
  view.rerender(
    <ReadingBasket>
      <BasketSlot key="another" label="管理暂存" />
    </ReadingBasket>,
  );
  await user.click(await screen.findByRole('button', { name: '管理暂存，已暂存 3 篇' }));
  expect(await screen.findByRole('checkbox', { name: /选择 Study beta/ })).toBeChecked();
});

test('keeps the two-paper comparison focused without selection help or an empty pager', async () => {
  BASKET.items = BASKET.items.slice(0, 2);
  const user = await openBasket();
  await user.click(screen.getByRole('button', { name: '全选' }));
  await user.click(screen.getByRole('button', { name: '对比 2 篇' }));
  expect(screen.getByRole('dialog', { name: '双篇对比' })).toBeVisible();
  expect(screen.queryByText(/勾选两篇/)).toBeNull();
  expect(screen.queryByRole('button', { name: '下一篇' })).toBeNull();
  expect(screen.queryByRole('button', { name: '上一篇' })).toBeNull();
  await user.click(screen.getByRole('button', { name: '返回暂存篮' }));
  expect(screen.getByText(/勾选两篇/)).toBeVisible();
});

/** Keep the first checked item fixed through candidate changes and mark missing values. */
async function comparesAcrossDatabases() {
  const user = await openBasket();
  await user.click(await screen.findByRole('checkbox', { name: /选择 Study beta/ }));
  await user.click(await screen.findByRole('checkbox', { name: /选择 Study alpha/ }));
  await user.click(screen.getByRole('button', { name: '对比 2 篇' }));
  const fixed = screen.getByRole('article', { name: '固定基准' });
  const second = screen.getByRole('article', { name: '候选文献' });
  expect(await within(fixed).findByText('ABS 3')).toBeInTheDocument();
  expect(within(fixed).getByText('UTD24')).toBeVisible();
  expect(within(fixed).getByText('Original abstract from beta.sqlite')).toBeInTheDocument();
  expect(await within(second).findByText('ABS 4*')).toBeInTheDocument();
  expect(within(second).getByText('摘要未收录')).toBeInTheDocument();
  expect(within(second).getByText(/已撤稿/)).toHaveTextContent('10.0000/retracted');
  expect(within(second).getByText('开放状态未知')).toBeInTheDocument();
  expect(second).not.toHaveTextContent('2025-01-01');
  await user.click(screen.getByRole('button', { name: '下一篇' }));
  expect(screen.getByRole('article', { name: '固定基准' })).toHaveTextContent('Study beta.sqlite');
  expect(screen.getByRole('article', { name: '候选文献' })).toHaveTextContent('Study gamma.sqlite');
  await waitFor(() =>
    expect(
      screen.getByRole('article', { name: '候选文献' }).querySelector('math msup'),
    ).not.toBeNull(),
  );
  await user.click(screen.getByRole('button', { name: '交换基准' }));
  expect(screen.getByRole('article', { name: '固定基准' })).toHaveTextContent('Study gamma.sqlite');
  await user.click(screen.getByRole('button', { name: '返回暂存篮' }));
  await user.click(screen.getByRole('button', { name: /移出暂存篮 Study beta/ }));
  expect(BASKET.remove).toHaveBeenCalledWith('beta.sqlite', hashedId(1001));
}

/** Preserve cross-database selection order when exporting from the basket. */
async function exportsBasketReferences() {
  const save = vi.spyOn(CLIENT_PLATFORM, 'saveDownload').mockResolvedValue(true);
  try {
    const user = await openBasket();
    await user.click(screen.getByRole('checkbox', { name: /选择 Study beta/ }));
    await user.click(await screen.findByRole('checkbox', { name: /选择 Study alpha/ }));
    await user.click(screen.getByRole('button', { name: '导出所选' }));
    await user.click(await screen.findByRole('button', { name: 'RIS' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(BASKET.download).toHaveBeenCalledWith(
      [
        { article_id: hashedId(1001), db_name: 'beta.sqlite' },
        { article_id: hashedId(1001), db_name: 'alpha.sqlite' },
      ],
      'ris',
    );
    expect(BASKET.remove).not.toHaveBeenCalled();
  } finally {
    save.mockRestore();
  }
}

/** Reattempt only failed items and keep the queue even after successful filing. */
async function retriesPartialSaves() {
  BASKET.items.push(
    ...Array.from({ length: 498 }, (_, index) => ({
      dbName: 'alpha.sqlite',
      articleId: hashedId(2000 + index),
    })),
  );
  const writes: unknown[] = [];
  server.use(
    http.post('http://localhost/api/favorites/folders/3/articles/bulk', async ({ request }) => {
      const body = await request.json();
      writes.push(body);
      if (writes.length === 2) return HttpResponse.json({ detail: 'Busy' }, { status: 503 });
      return HttpResponse.json({ added: writes.length === 1 ? 499 : 1 });
    }),
  );
  const user = await openBasket();
  await user.click(screen.getByRole('button', { name: '全选' }));
  const folder = screen.getByRole('combobox', { name: '暂存文献的目标收藏夹' });
  folder.focus();
  await user.keyboard('{ArrowDown}');
  await screen.findByRole('option', { name: 'Reading' });
  await user.keyboard('{Enter}');
  await user.click(screen.getByRole('button', { name: '加入收藏' }));
  expect(await screen.findByText(/1 篇未确认收藏/)).toHaveTextContent('已新增 499 篇');
  expect(screen.getByText('已选 1 篇')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', { name: /选择 Study beta/ })).not.toBeChecked();
  await user.click(screen.getByRole('button', { name: '加入收藏' }));
  expect(await screen.findByText(/已收藏 1 篇/)).toBeInTheDocument();
  expect(writes).toHaveLength(3);
  expect(writes[0]).toEqual({
    articles: BASKET.items
      .slice(0, 500)
      .map((item) => ({ db_name: item.dbName, article_id: item.articleId })),
  });
  expect(writes[1]).toEqual({
    articles: [{ db_name: 'alpha.sqlite', article_id: hashedId(2497) }],
  });
  expect(writes[2]).toEqual(writes[1]);
  expect(BASKET.remove).not.toHaveBeenCalled();
}

/** Exercise mobile selection mode and ensure a subset never downloads a full folder. */
async function exportsOnlyCheckedFavorites() {
  const originalMatch = window.matchMedia;
  const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    Object.assign(originalMatch(query), {
      matches: query === '(max-width: 47.999rem)',
    }),
  );
  const save = vi.spyOn(CLIENT_PLATFORM, 'saveDownload').mockResolvedValue(true);
  try {
    server.use(
      http.get('http://localhost/api/favorites/folders/3/articles/page', () =>
        favoriteArticlePageResponse(
          BASKET.items.map((item, index) => ({
            folder_id: 3,
            id: index + 1,
            title: item.dbName,
            db_name: item.dbName,
            article_id: item.articleId,
          })),
        ),
      ),
    );
    const user = userEvent.setup();
    await renderWithQuery(<FavoritesPageContent />);
    await user.click(await screen.findByRole('button', { name: '选择' }));
    await user.click(screen.getByRole('checkbox', { name: '选择文章 beta.sqlite' }));
    await user.click(screen.getByRole('button', { name: '导出所选' }));
    await user.click(await screen.findByRole('button', { name: 'RIS' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(BASKET.download).toHaveBeenCalledWith(
      [{ article_id: hashedId(1001), db_name: 'beta.sqlite' }],
      'ris',
    );
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: '完成' }));
    expect(
      screen.queryByRole('checkbox', { name: '选择文章 beta.sqlite' }),
    ).not.toBeInTheDocument();
  } finally {
    media.mockRestore();
    save.mockRestore();
  }
}

/** An oversized selection must be visible to users instead of being silently truncated. */
async function blocksOversizedExports() {
  const user = userEvent.setup();
  await renderWithQuery(
    <SelectionExport
      articles={Array.from({ length: 501 }, (_, index) => ({
        article_id: hashedId(index),
        db_name: 'fixture.sqlite',
      }))}
    />,
  );
  await user.click(screen.getByRole('button', { name: '导出所选' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('500');
  expect(screen.getByRole('button', { name: 'BibTeX' })).toBeDisabled();
  expect(BASKET.download).not.toHaveBeenCalled();
}

describe('reading basket', () => {
  test(
    'compares matching IDs across databases and keeps the first choice pinned',
    comparesAcrossDatabases,
  );
  test('keeps failed folder additions selected for retry', retriesPartialSaves);
  test('preserves checked order across databases in basket exports', exportsBasketReferences);
  test('exports only the chosen favorites on mobile', exportsOnlyCheckedFavorites);
  test('does not silently truncate a large export', blocksOversizedExports);
});
