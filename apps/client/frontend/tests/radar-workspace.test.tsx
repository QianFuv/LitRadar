/** Exercise saved delivery results, cross-index reading, and the no-inference landing page. */

import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, test, vi } from 'vite-plus/test';

import { ReadingBasket } from '@/components/reading/reading-basket';
import { RadarWorkspaceView } from '@/components/radar/radar-workspace-view';
import type { RecommendationBatch } from '@/lib/api/radar';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { createAuthUserScenario } from '@/tests/mocks/scenarios';
import { server } from '@/tests/mocks/server';
import { openSelectFromKeyboard, renderWithQuery } from '@/tests/render';

const LATEST: RecommendationBatch = {
  id: '71',
  article_ids: ['150'],
  db_name: 'first.sqlite',
  trigger: 'scheduled',
  finished_at: 1_790_000_100,
  summary: '已生成的 <b>批次综述</b>',
  folder_synced_count: 0,
  pushplus_status: 'sent',
};

/** Mount at the same authenticated boundary as the application. */
function AuthenticatedRadar() {
  const { user } = useAuth();
  return user ? (
    <ReadingBasket>
      <RadarWorkspaceView />
    </ReadingBasket>
  ) : null;
}

/** Track all article queries and forbid any dispatch or model work. */
function installRadar(batches: RecommendationBatch[]) {
  const requested: string[] = [];
  const dispatch = vi.fn();
  server.use(
    http.get('http://localhost/api/auth/me', () => HttpResponse.json(createAuthUserScenario())),
    http.get('http://localhost/api/tracking/status', () =>
      HttpResponse.json({
        tracking_folder: { id: 4, name: 'Tracking' },
        total_folders: 1,
        weekly_articles_available: 12,
        notification_configured: true,
      }),
    ),
    http.get('http://localhost/api/tracking/recommendations', () => HttpResponse.json(batches)),
    http.post('http://localhost/api/tracking/push-weekly', () => {
      dispatch();
      return new HttpResponse(null, { status: 500 });
    }),
    http.get('http://localhost/api/reading/basket', () =>
      HttpResponse.json([
        { db_name: 'basket.sqlite', article_id: '150', is_saved: true, is_read: false },
      ]),
    ),
    http.post('http://localhost/api/reading/check', () => HttpResponse.json([])),
    http.get('http://localhost/api/favorites/check', () => HttpResponse.json([])),
    http.get('http://localhost/api/articles/:id', ({ request, params }) => {
      const db = new URL(request.url).searchParams.get('db');
      const title = `${db} / ${String(params.id)}`;
      requested.push(title);
      return HttpResponse.json({
        article_id: params.id,
        title,
        authors: [],
        journal_id: '17',
        journal_title: 'Journal of Tests',
        retraction_dois: [],
      });
    }),
  );
  return { requested, dispatch };
}

beforeEach(() => {
  for (const method of ['scrollIntoView', 'scrollTo']) {
    Object.defineProperty(HTMLElement.prototype, method, { configurable: true, value: vi.fn() });
  }
});

/** Switch batches sharing the same article id without crossing database boundaries. */
async function readsOnlyActiveBatch() {
  const { requested, dispatch } = installRadar([
    LATEST,
    {
      ...LATEST,
      id: '70',
      db_name: 'second.sqlite',
      trigger: 'manual',
      summary: '',
      folder_synced_count: 1,
      pushplus_status: 'unknown',
    },
  ]);
  const user = userEvent.setup();
  await renderWithQuery(
    <AuthProvider>
      <AuthenticatedRadar />
    </AuthProvider>,
  );
  expect(await screen.findByText('first.sqlite / 150')).toBeInTheDocument();
  expect(screen.getByText(LATEST.summary)).toBeInTheDocument();
  expect(screen.getByText('写入文件夹 0 篇')).toBeInTheDocument();
  expect(screen.getByText('已发送至 PushPlus')).toBeInTheDocument();
  expect(requested).toEqual(['first.sqlite / 150']);
  expect(screen.getByRole('link', { name: '追踪设置' })).toHaveAttribute(
    'href',
    '/?view=radar&settings=tracking',
  );
  expect(screen.getByRole('button', { name: /管理暂存/ })).toBeVisible();
  const more = screen.getByRole('button', { name: '更多雷达操作' });
  await user.click(more);
  expect(await screen.findByRole('menuitem', { name: '通知与推送' })).toHaveAttribute(
    'href',
    '/?view=radar&settings=notifications',
  );
  expect(screen.getByRole('menuitem', { name: '期刊周报' })).toHaveAttribute(
    'href',
    '/?view=weekly-updates',
  );
  expect(screen.getByRole('menuitem', { name: '追踪文件夹' })).toHaveAttribute(
    'href',
    '/?view=favorites&folder=4',
  );
  await user.keyboard('{Escape}');
  expect(more).toHaveFocus();
  screen.getByRole('combobox', { name: '切换推荐批次' }).focus();
  await openSelectFromKeyboard(user);
  await user.keyboard('{End}{Enter}');
  expect(await screen.findByText('second.sqlite / 150')).toBeInTheDocument();
  expect(screen.queryByText(LATEST.summary)).not.toBeInTheDocument();
  expect(screen.getByText('写入文件夹 1 篇')).toBeInTheDocument();
  expect(screen.getByText('PushPlus 结果待核实')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: /暂存/ }));
  expect(await screen.findByText('basket.sqlite / 150')).toBeInTheDocument();
  expect(requested).toEqual(['first.sqlite / 150', 'second.sqlite / 150', 'basket.sqlite / 150']);
  expect(dispatch).not.toHaveBeenCalled();
}

/** An empty feed should lead to tracking setup without creating a recommendation job. */
async function offersSetupWithoutSending() {
  const { requested, dispatch } = installRadar([]);
  await renderWithQuery(
    <AuthProvider>
      <AuthenticatedRadar />
    </AuthProvider>,
  );
  expect(await screen.findByRole('link', { name: '设置研究方向' })).toHaveAttribute(
    'href',
    '/?view=radar&settings=tracking',
  );
  expect(requested).toHaveLength(0);
  expect(dispatch).not.toHaveBeenCalled();
}

test('shows only the selected saved batch and its actual delivery status', readsOnlyActiveBatch);
test('offers tracking setup when the radar has no results', offersSetupWithoutSending);
