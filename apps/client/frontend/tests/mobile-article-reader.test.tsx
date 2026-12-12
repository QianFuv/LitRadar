/** Touch triage and continuity of the narrow-screen reading sheet. */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test, vi } from 'vite-plus/test';
import { ArticleDialogCard } from '@/components/feature/article-dialog-card';
import { MobileArticleReader } from '@/components/feature/mobile-article-reader';
import { AuthProvider } from '@/lib/auth-context';
import { createArticlePageScenario, createAuthUserScenario } from '@/tests/mocks/scenarios';
import { server } from '@/tests/mocks/server';
import { renderWithQuery } from '@/tests/render';

const READING = vi.hoisted(() => ({
  isRead: false,
  isSaved: false,
  isError: false,
  isPending: false,
  setRead: vi.fn(),
  setSaved: vi.fn(),
}));

vi.mock('@/lib/reading', () => ({ useReading: () => READING }));

beforeEach(() => {
  READING.isRead = false;
  READING.isSaved = false;
  READING.isError = false;
  READING.setRead.mockClear().mockImplementation((value: boolean) => {
    READING.isRead = value;
  });
  READING.setSaved.mockClear().mockImplementation((value: boolean) => {
    READING.isSaved = value;
  });
  server.use(
    http.get('http://localhost/api/auth/me', () => HttpResponse.json(createAuthUserScenario())),
    http.get('http://localhost/api/articles/:articleId/access', () =>
      HttpResponse.json({
        abstract_page: {
          available: false,
          label: '查看摘要页',
          requires_login: false,
          message: null,
        },
        fulltext: { available: false, label: '获取全文', requires_login: false, message: null },
      }),
    ),
  );
});

/** Render two different databases with overlapping article IDs in one reading list. */
function ReadingList({ count = 2 }: { count?: number }) {
  const article = createArticlePageScenario().items[0];
  return (
    <AuthProvider>
      <section data-slot="workspace-list">
        <MobileArticleReader enabled>
          {['Alpha', 'Beta'].slice(0, count).map((title) => (
            <ArticleDialogCard
              key={title}
              article={{ ...article, title }}
              dbName={`${title}.sqlite`}
            />
          ))}
          <div data-reader-more={count === 1 ? 'true' : 'false'} />
        </MobileArticleReader>
      </section>
    </AuthProvider>
  );
}

/** Swipe on article text, including the click some touch stacks synthesize afterwards. */
function swipe(row: HTMLElement, startX: number, endX: number, drift = 0) {
  fireEvent.touchStart(row, { touches: [{ clientX: startX, clientY: 100 }] });
  fireEvent.touchMove(row, { touches: [{ clientX: endX, clientY: 100 + drift }] });
  fireEvent.touchEnd(row, { touches: [], changedTouches: [{ clientX: endX, clientY: 100 }] });
}

test('swipes save and mark as read without opening details, and offer undo', async () => {
  await renderWithQuery(<ReadingList />);
  const row = await screen.findByRole('button', { name: /查看文章详情：.*Alpha/ });
  swipe(row, 180, 65);
  fireEvent.click(row, { detail: 1 });
  expect(READING.setSaved).toHaveBeenCalledWith(true);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: '撤销' }));
  expect(READING.setSaved).toHaveBeenLastCalledWith(false);
  swipe(row, 65, 200);
  expect(READING.setRead).toHaveBeenCalledWith(true);
  fireEvent.click(await screen.findByRole('button', { name: '撤销' }));
  expect(READING.setRead).toHaveBeenLastCalledWith(false);
});

test('keeps only the newest undo even when the earlier save finishes late', async () => {
  let finishSave: () => void = () => {};
  READING.setSaved.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finishSave = resolve;
      }),
  );
  const view = await renderWithQuery(<ReadingList />);
  fireEvent.click((await screen.findAllByRole('button', { name: '暂存' }))[0]);
  fireEvent.click(screen.getAllByRole('button', { name: '标为已读' })[1]);
  await screen.findByText('已标为已读');
  await act(async () => finishSave());
  view.rerender(<ReadingList count={1} />);
  fireEvent.click(screen.getByRole('button', { name: '撤销' }));
  expect(READING.setRead).toHaveBeenLastCalledWith(false);
  expect(READING.setSaved).toHaveBeenCalledTimes(1);
});

test('a failed save reports the failure without presenting success or undo', async () => {
  READING.setSaved.mockImplementationOnce(() => {
    READING.isError = true;
    throw new Error('offline');
  });
  await renderWithQuery(<ReadingList count={1} />);
  fireEvent.click(await screen.findByRole('button', { name: '暂存' }));
  expect(await screen.findByText('同步失败')).toBeVisible();
  expect(screen.getByRole('button', { name: '暂存' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('button', { name: '撤销' })).not.toBeInTheDocument();
});

test('edge gestures, selected text and scrolling leave reading state alone', async () => {
  await renderWithQuery(<ReadingList />);
  const row = await screen.findByRole('button', { name: /查看文章详情：.*Alpha/ });
  swipe(row, 5, 160);
  swipe(row, 140, 55, 55);
  swipe(row, 100, 130);
  const range = document.createRange();
  range.selectNodeContents(row);
  const selection = window.getSelection();
  selection?.addRange(range);
  try {
    swipe(row, 150, 60);
  } finally {
    selection?.removeAllRanges();
  }
  expect(READING.setRead).not.toHaveBeenCalled();
  expect(READING.setSaved).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole('button', { name: '暂存' })[0]);
  fireEvent.click(screen.getAllByRole('button', { name: '标为已读' })[0]);
  expect(READING.setRead).toHaveBeenCalledWith(true);
  expect(READING.setSaved).toHaveBeenCalledWith(true);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

test('the sheet stays mounted across pages, offers favorites and follows the current row on close', async () => {
  const user = userEvent.setup();
  const view = await renderWithQuery(<ReadingList count={1} />);
  const more = view.container.querySelector('[data-reader-more]')!;
  const load = vi.fn();
  more.addEventListener('reader-load-more', load);
  await user.click(await screen.findByRole('button', { name: /查看文章详情：.*Alpha/ }));
  const sheet = await screen.findByRole('dialog', { name: /Alpha/ });
  const footer = within(sheet).getByRole('group', { name: '连续阅读' });
  expect(await within(footer).findByRole('button', { name: '收藏' })).toBeEnabled();
  expect(within(footer).getByRole('button', { name: '上一篇' })).toBeDisabled();
  expect(load).toHaveBeenCalledOnce();
  view.rerender(<ReadingList />);
  await user.click(await within(footer).findByRole('button', { name: '下一篇' }));
  expect(await screen.findByRole('dialog', { name: /Beta/ })).toBe(sheet);
  expect(within(footer).getByRole('button', { name: '下一篇' })).toBeDisabled();
  await user.click(within(footer).getByRole('button', { name: '上一篇' }));
  expect(await screen.findByRole('dialog', { name: /Alpha/ })).toBe(sheet);
  await user.click(within(footer).getByRole('button', { name: '下一篇' }));
  await user.click(within(sheet).getByRole('button', { name: '关闭' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /查看文章详情：.*Beta/ })).toHaveFocus(),
  );
  expect(READING.setRead).not.toHaveBeenCalled();
});
