/** Check that account and database boundaries survive batching and mutation. */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { expect, test, vi } from 'vite-plus/test';
import { useReading, useReadingBasket } from '@/lib/reading';
import { createArticlePageScenario } from '@/tests/mocks/scenarios';
import { server } from '@/tests/mocks/server';
import { renderWithQuery } from '@/tests/render';

const ACCOUNT = vi.hoisted(() => ({ id: 1 }));
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ user: ACCOUNT }) }));

/** Exercise three mounted rows, including identical IDs in distinct databases. */
function Reader() {
  const article = createArticlePageScenario().items[0];
  const first = useReading({ ...article, article_id: '41' }, 'first.sqlite');
  const second = useReading({ ...article, article_id: '42' }, 'first.sqlite');
  const other = useReading({ ...article, article_id: '41' }, 'other.sqlite');
  const basket = useReadingBasket();
  return (
    <>
      <button
        type="button"
        disabled={first.isPending || second.isPending || other.isPending || basket.isLoading}
        onClick={() => first.setSaved(true)}
      >
        Save
      </button>
      <output>
        {[first.isSaved, second.isRead, other.isSaved].map(Number).join('')}/{basket.items.length}
      </output>
    </>
  );
}

test('batches by database, refreshes the basket and clears flags on account change', async () => {
  const batches: string[] = [];
  const saved = { article_id: '41', db_name: 'first.sqlite', is_saved: true, is_read: false };
  let isSaved = false;
  server.use(
    http.post('http://localhost/api/reading/check', async ({ request }) => {
      const body = (await request.json()) as { db_name: string; article_ids: string[] };
      batches.push(body.db_name + ':' + body.article_ids.join(','));
      return HttpResponse.json(
        ACCOUNT.id === 1 && body.db_name === 'first.sqlite'
          ? [{ ...saved, article_id: '42', is_saved: false, is_read: true }]
          : [],
      );
    }),
    http.put('http://localhost/api/reading', async ({ request }) => {
      expect(await request.json()).toEqual({
        article_id: '41',
        db_name: 'first.sqlite',
        is_saved: true,
      });
      isSaved = true;
      return HttpResponse.json(saved);
    }),
    http.get('http://localhost/api/reading/basket', () =>
      HttpResponse.json(ACCOUNT.id === 1 && isSaved ? [saved] : []),
    ),
  );
  const view = await renderWithQuery(<Reader />);
  await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  expect(batches.sort()).toEqual(['first.sqlite:41,42', 'other.sqlite:41']);
  expect(screen.getByRole('status')).toHaveTextContent('010/0');
  await userEvent.setup().click(screen.getByRole('button'));
  await screen.findByText('110/1');
  ACCOUNT.id = 2;
  view.rerender(<Reader />);
  expect(screen.getByRole('status')).toHaveTextContent('000/0');
  await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
  expect(batches).toHaveLength(4);
});
