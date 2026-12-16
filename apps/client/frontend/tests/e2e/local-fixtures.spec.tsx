/**
 * Browser flows backed exclusively by Playwright route fixtures.
 */

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Locator, type Page, type Route } from '@playwright/test';

import { CFP_FIXTURE_PAGES, findCfpFixturePage } from '../fixtures/cfp-pages';
import type { CfpJournalSummary } from '../../lib/api';
import { hashedId } from '../mocks/ids';

/**
 * Read the horizontal scale an element currently renders with from its computed transform.
 *
 * @param locator - Element to measure.
 * @returns Rendered horizontal scale, 1 when untransformed.
 */
async function readRenderedScale(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const transform = getComputedStyle(element).transform;
    return transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a;
  });
}

/** Whether review screenshots are written to output/ui; set LITRADAR_CAPTURE_UI=1 to keep them. */
const SHOULD_CAPTURE_UI = process.env.LITRADAR_CAPTURE_UI === '1';

/**
 * Save a UI review screenshot under output/ui only when LITRADAR_CAPTURE_UI=1.
 * A skipped `animations: 'disabled'` capture still fast-forwards finite animations to their end,
 * as Playwright's screenshot does, so the assertions that follow see the same settled styles.
 *
 * @param page - Page to capture.
 * @param options - Playwright screenshot options with the output/ui path.
 */
async function captureUi(
  page: Page,
  options: NonNullable<Parameters<Page['screenshot']>[0]>,
): Promise<void> {
  if (SHOULD_CAPTURE_UI) {
    await page.screenshot(options);
  } else if (options.animations === 'disabled') {
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) {
        if (animation.effect?.getComputedTiming().endTime !== Infinity) {
          animation.finish();
        }
      }
    });
  }
}

type ChromeColorProperty = 'backgroundColor' | 'borderColor' | 'color';

/**
 * Fulfill one route with a JSON response.
 *
 * @param route - Intercepted browser route.
 * @param payload - JSON-serializable response body.
 * @param status - HTTP status code.
 */
async function fulfillJson(route: Route, payload: unknown, status = 200): Promise<void> {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(payload),
  });
}

/**
 * Parse the visible RGB channels from a computed CSS color.
 *
 * @param value - Computed color in hex or rgb/rgba notation.
 * @param context - Assertion context for failures.
 * @returns Red, green, and blue channel values.
 */
function parseColorChannels(value: string, context: string): readonly [number, number, number] {
  const hexMatch = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hexMatch) {
    return [
      Number.parseInt(hexMatch[1].slice(0, 2), 16),
      Number.parseInt(hexMatch[1].slice(2, 4), 16),
      Number.parseInt(hexMatch[1].slice(4, 6), 16),
    ];
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)(?:,\s*|\s+)([\d.]+)(?:,\s*|\s+)([\d.]+)/i.exec(
    value.trim(),
  );
  if (rgbMatch) {
    return [Number(rgbMatch[1]), Number(rgbMatch[2]), Number(rgbMatch[3])];
  }

  throw new Error(`${context} is not a supported computed color: ${value}`);
}

/**
 * Assert that one computed color is a near-neutral gray whose tint stays far below any real hue.
 *
 * @param value - Computed CSS color.
 * @param context - Assertion context for failures.
 */
function expectColorToBeGrayscale(value: string, context: string): void {
  const oklabMatch = /^oklab\(\s*[\d.]+\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s*\/[^)]+)?\)$/i.exec(
    value.trim(),
  );
  if (oklabMatch) {
    expect(Math.abs(Number(oklabMatch[1]))).toBeLessThan(0.02);
    expect(Math.abs(Number(oklabMatch[2]))).toBeLessThan(0.02);
    return;
  }

  const channels = parseColorChannels(value, context);
  expect(Math.max(...channels) - Math.min(...channels), context).toBeLessThanOrEqual(12);
}

/**
 * Assert selected computed chrome colors are grayscale for one element.
 *
 * @param locator - Element whose computed styles are inspected.
 * @param properties - Computed color properties to inspect.
 */
async function expectElementChromeToBeGrayscale(
  locator: Locator,
  properties: readonly ChromeColorProperty[],
): Promise<void> {
  const values = await locator.evaluate((element, colorProperties) => {
    const styles = window.getComputedStyle(element);
    return colorProperties.map((property) => styles[property]);
  }, properties);

  for (const [index, value] of values.entries()) {
    expectColorToBeGrayscale(value, properties[index]);
  }
}

/**
 * Assert the active theme draws keyboard focus rings in its approved blue.
 *
 * @param page - Playwright browser page.
 * @param control - Control whose keyboard focus ring is inspected.
 */
async function expectThemeFocusRingToUseBlue(page: Page, control: Locator): Promise<void> {
  const isDark = await page
    .locator('html')
    .evaluate((element) => element.classList.contains('dark'));
  const wasFocused = await control.evaluate((element) => element === document.activeElement);
  await control.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(control).toBeFocused();
  await expect(control).toHaveCSS(
    'box-shadow',
    isDark ? /rgb\(52, 107, 241\)/ : /rgb\(27, 78, 216\)/,
  );
  if (!wasFocused) {
    await control.blur();
  }
}

/**
 * Verify exact totals stay omitted while the filter header remains pinned above results.
 *
 * @param page - Playwright browser page.
 */
async function expectExactTotalsOmitted(page: Page): Promise<void> {
  const resultCount = page.getByText(/共找到 \d+ 条结果/);
  const header = page.locator('[data-slot="workspace-list-header"]');
  const scrollContainer = page.locator('#results-scroll-container');

  await expect(resultCount).toHaveCount(0);
  await expect(header).toBeVisible();
  const pinnedTop = Math.round((await header.boundingBox())?.y ?? -1);
  await scrollContainer.evaluate((element) => {
    element.scrollTop = 700;
  });
  await expect.poll(async () => Math.round((await header.boundingBox())?.y ?? -1)).toBe(pinnedTop);
  await expect(resultCount).toHaveCount(0);
  await captureUi(page, { path: '../../../output/ui/active-filter-sticky.png', fullPage: true });

  await scrollContainer.evaluate((element) => {
    element.scrollTop = 0;
  });
}

/**
 * Serve unauthenticated bootstrap-state API fixtures.
 *
 * @param route - Intercepted API route.
 */
async function serveBootstrapApi(route: Route): Promise<void> {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname === '/api/auth/me') {
    await fulfillJson(route, { detail: 'Authentication required' }, 401);
    return;
  }
  if (pathname === '/api/auth/invite-required') {
    await fulfillJson(route, { required: true, bootstrap_required: true });
    return;
  }
  await fulfillJson(route, { detail: `Unhandled fixture route: ${pathname}` }, 404);
}

/**
 * Serve identity, tracking status and metadata fixtures
 *
 * @param route - Intercepted API route.
 * @param requestUrl - Parsed original URL.
 */
async function serveTrackingMetadata(route: Route, requestUrl: URL): Promise<boolean> {
  if (
    ['/api/reading/basket', '/api/reading/check', '/api/tracking/recommendations'].includes(
      requestUrl.pathname,
    )
  ) {
    await fulfillJson(route, []);
    return true;
  }
  const pathname = requestUrl.pathname;
  if (pathname === '/api/auth/me') {
    await fulfillJson(route, {
      id: 41,
      username: 'browser_user',
      is_admin: false,
      email: null,
      auth_kind: 'local',
      is_oidc_linked: false,
    });
    return true;
  }
  if (pathname === '/api/tracking/status') {
    await fulfillJson(route, {
      tracking_folder: { id: 4, name: 'Tracking' },
      total_folders: 1,
      weekly_articles_available: 2,
      notification_configured: false,
    });
    return true;
  }
  if (pathname === '/api/meta/databases') {
    await fulfillJson(route, ['fixture.sqlite']);
    return true;
  }
  if (pathname === '/api/meta/areas' || pathname === '/api/meta/journals') {
    await fulfillJson(route, []);
    return true;
  }
  if (pathname === '/api/meta/ratings') {
    await fulfillJson(route, { utd_rating: [], abs_rating: [], fms_rating: [], fmscn_rating: [] });
    return true;
  }
  if (pathname === '/api/years') {
    await fulfillJson(route, []);
    return true;
  }
  return false;
}

/**
 * Serve weekly, search and favorite fixtures
 *
 * @param route - Intercepted API route.
 * @param request - Original request.
 * @param requestUrl - Parsed original URL.
 */
async function serveTrackingArticles(
  route: Route,
  request: ReturnType<Route['request']>,
  requestUrl: URL,
): Promise<boolean> {
  const pathname = requestUrl.pathname;
  if (pathname === '/api/weekly-updates/summary') {
    await fulfillJson(route, {
      generated_at: '2026-07-17T09:00:00Z',
      window_start: '2026-07-10T00:00:00Z',
      window_end: '2026-07-17T23:59:59Z',
      databases: [
        {
          db_name: 'fixture.sqlite',
          run_id: 'weekly-fixture-run',
          generated_at: '2026-07-17T09:00:00Z',
          new_article_count: 2,
          journals: [
            {
              journal_id: '9223361829786300001',
              journal_title: 'Journal of Reproducible Literature',
              new_article_count: 2,
            },
          ],
        },
      ],
    });
    return true;
  }
  if (pathname === '/api/weekly-updates/articles') {
    await fulfillJson(route, {
      items: [
        {
          article_id: '9223361829786307001',
          journal_id: '9223361829786300001',
          journal_title: 'Journal of Reproducible Literature',
          title: 'Reliable Evidence Synthesis for Living Reviews',
          authors: ['Lin Chen', 'Maya Patel'],
          date: '2026-07-16',
          abstract:
            'A fixture article demonstrating the shared weekly workspace and article detail surface.',
        },
        {
          article_id: '9223361829786307002',
          journal_id: '9223361829786300001',
          journal_title: 'Journal of Reproducible Literature',
          title: 'Transparent Search Strategies in Rapid Reviews',
          authors: ['Noah Williams', 'Rui Zhang'],
          date: '2026-07-14',
          abstract:
            'A second fixture article used to verify stable ordering and responsive layout.',
        },
      ],
      page: {
        total: null,
        limit: 50,
        offset: 0,
        next_cursor: null,
        has_more: false,
      },
    });
    return true;
  }
  if (pathname === '/api/articles') {
    const items = requestUrl.searchParams.has('q')
      ? Array.from({ length: 30 }, (_, index) => ({
          article_id: hashedId(8000 + index + 1),
          journal_id: '9223361829786300001',
          journal_title: 'Journal of Reproducible Literature',
          title: `Graph evidence fixture ${index + 1}`,
          authors: ['Browser Fixture'],
          date: '2026-07-15',
          abstract: `Graph result ${index + 1} provides enough content for sticky result scrolling.`,
        }))
      : [];
    await fulfillJson(route, {
      items,
      page: {
        total: items.length,
        limit: 50,
        offset: 0,
        next_cursor: null,
        has_more: false,
      },
    });
    return true;
  }
  if (pathname === '/api/favorites/folders') {
    await fulfillJson(route, [
      { id: 4, name: 'Tracking', is_tracking: true, article_count: 1, created_at: 1 },
    ]);
    return true;
  }
  if (pathname === '/api/favorites/folders/4/articles/page') {
    await fulfillJson(route, {
      items: [
        {
          id: 1,
          folder_id: 4,
          article_id: '9223361829786307101',
          db_name: 'fixture.sqlite',
          note: '',
          created_at: 1,
          journal_id: '9223361829786300001',
          journal_title: 'Journal of Reproducible Literature',
          title: 'A Unified Workspace for Literature Monitoring',
          authors: ['Jia Liu', 'Alex Morgan'],
          date: '2026-07-15',
          abstract:
            'A browser fixture illustrating folder management, citation export, and shared article presentation.',
        },
      ],
      page: { total: null, limit: 50, offset: 0, next_cursor: null, has_more: false },
    });
    return true;
  }
  if (pathname === '/api/favorites/check/batch' && request.method() === 'POST') {
    await fulfillJson(route, [
      { article_id: '9223361829786307001', folders: [{ folder_id: 4, folder_name: 'Tracking' }] },
      { article_id: '9223361829786307002', folders: [] },
    ]);
    return true;
  }
  return false;
}

/**
 * Serve invitation, notification and manual-push fixtures
 *
 * @param route - Intercepted API route.
 * @param request - Original request.
 * @param requestUrl - Parsed original URL.
 */
async function serveTrackingNotifications(
  route: Route,
  request: ReturnType<Route['request']>,
  requestUrl: URL,
): Promise<boolean> {
  const pathname = requestUrl.pathname;
  if (pathname === '/api/auth/invite-code') {
    await fulfillJson(route, null);
    return true;
  }
  if (pathname === '/api/tracking/notification-settings') {
    await fulfillJson(route, null);
    return true;
  }
  if (pathname === '/api/tracking/ai-endpoints') {
    await fulfillJson(route, []);
    return true;
  }
  if (pathname === '/api/tracking/push-weekly/status' && request.method() === 'GET') {
    await fulfillJson(route, {
      job_id: null,
      status: 'idle',
      message: 'No manual push task is available',
      started_at: null,
      finished_at: null,
      deadline_at: null,
      cancellation_requested: false,
      can_cancel: false,
      can_retry: false,
      pushed: 0,
      selected: 0,
      total_candidates: null,
      summary: '',
      folder_id: null,
      folder_name: null,
    });
    return true;
  }
  if (pathname === '/api/tracking/push-weekly' && request.method() === 'POST') {
    await fulfillJson(route, {
      job_id: 'browser-job',
      status: 'completed',
      message: '本地 fixture 推送完成',
      started_at: 1,
      finished_at: 2,
      deadline_at: 600,
      cancellation_requested: false,
      can_cancel: false,
      can_retry: true,
      pushed: 2,
      selected: 2,
      total_candidates: 2,
      summary: 'fixture summary',
      folder_id: 4,
      folder_name: 'Tracking',
    });
    return true;
  }
  return false;
}

/**
 * Serve authenticated tracking-page API fixtures.
 *
 * @param route - Intercepted API route.
 */
async function serveTrackingApi(route: Route): Promise<void> {
  const request = route.request();
  const requestUrl = new URL(request.url());
  const pathname = requestUrl.pathname;
  if (await serveTrackingMetadata(route, requestUrl)) return;
  if (await serveTrackingArticles(route, request, requestUrl)) return;
  if (await serveTrackingNotifications(route, request, requestUrl)) return;
  await fulfillJson(route, { detail: `Unhandled fixture route: ${pathname}` }, 404);
}

/**
 * Serve an authenticated administrator together with the existing workspace fixtures.
 *
 * @param route - Intercepted API route.
 */
async function serveAdministratorApi(route: Route): Promise<void> {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname === '/api/auth/me') {
    await fulfillJson(route, {
      id: 42,
      username: 'browser_admin',
      is_admin: true,
      email: null,
      auth_kind: 'local',
      is_oidc_linked: false,
    });
    return;
  }
  if (pathname === '/api/admin/stats') {
    await fulfillJson(route, {
      auth: {
        total_users: 2,
        admin_count: 1,
        total_folders: 1,
        total_favorites: 1,
        total_invite_codes: 1,
        used_invite_codes: 0,
        unused_invite_codes: 1,
        active_tokens: 0,
        notification_subscribers: 0,
        scheduled_tasks: 0,
        active_announcements: 0,
      },
      index: {
        databases: [],
        total_articles: 30,
        total_journals: 1,
      },
      push: [],
    });
    return;
  }
  if (pathname === '/api/admin/scheduled-tasks') {
    await fulfillJson(route, [
      {
        id: 8,
        name: 'Weekly index',
        job: { kind: 'index', notify: false, push: false },
        legacy_command: null,
        cron: '0 8 * * *',
        timezone: 'UTC',
        timeout_seconds: 3600,
        coalesce: true,
        enabled: true,
        last_run_at: null,
        last_status: 'idle',
        created_at: 1,
        updated_at: 2,
      },
    ]);
    return;
  }
  if (
    pathname === '/api/admin/users' ||
    pathname === '/api/admin/invite-codes' ||
    pathname === '/api/admin/runtime-settings' ||
    pathname === '/api/admin/announcements'
  ) {
    await fulfillJson(route, []);
    return;
  }
  if (pathname === '/api/admin/telemetry') {
    await fulfillJson(route, {
      enabled: true,
      from: '2026-11-09T12:00:00Z',
      to: '2026-11-10T12:00:00Z',
      series: [
        {
          kind: 'http',
          name: '/api/articles',
          method: 'GET',
          status_class: '2xx',
          is_error: false,
          uses_prefix: false,
          uses_boolean: false,
          calls: 12,
          errors: 0,
          error_rate: 0,
          p50_ms: 4.096,
          p95_ms: 8.192,
          p99_ms: 16.384,
        },
      ],
      hourly: [{ hour: '2026-11-10T11:00:00Z', kind: 'http', calls: 12, errors: 0 }],
      search_shapes: [],
    });
    return;
  }
  if (pathname === '/api/admin/provider-catalog') {
    await fulfillJson(route, { catalogs: [], providers: [] });
    return;
  }
  if (pathname === '/api/admin/scheduler/status') {
    await fulfillJson(route, {
      last_checked_at: 1_700_000_000,
      recent_runs: [
        {
          id: 12,
          task_id: 8,
          task_name: 'Weekly index',
          scheduled_for: 1_699_999_800,
          status: 'success',
          worker_id: 'worker-fixture',
          claimed_at: 1_699_999_801,
          started_at: 1_699_999_802,
          finished_at: 1_699_999_803,
        },
      ],
      workers: [
        {
          worker_id: 'worker-fixture',
          started_at: 1_699_999_000,
          heartbeat_at: 1_700_000_000,
          is_healthy: true,
        },
      ],
    });
    return;
  }
  await serveTrackingApi(route);
}

/**
 * Verify an uninitialized deployment disables public registration.
 *
 * @param page - Playwright browser page.
 */
async function showsBootstrapBoundary(page: Page): Promise<void> {
  await page.route('**/api/**', serveBootstrapApi);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/login');

  const usernameInput = page.getByLabel('用户名');
  const passwordInput = page.getByLabel('密码', { exact: true });
  await expect(usernameInput).toBeFocused();
  await passwordInput.fill('browser-password');
  await page.getByRole('button', { name: '显示密码' }).click();
  await expect(passwordInput).toHaveAttribute('type', 'text');
  await expect(passwordInput).toHaveValue('browser-password');

  await page.getByRole('button', { name: '注册' }).last().click();

  await expect(page.getByRole('status')).toContainText('系统管理员尚未完成本机初始化');
  await expect(passwordInput).toHaveAttribute('minlength', '12');
  await expect(passwordInput).toHaveAttribute('autocomplete', 'new-password');
  await expect(page.getByLabel('邀请码')).toBeVisible();
  await expect(page.getByRole('button', { name: '注册' }).first()).toBeDisabled();
  await expect(page.locator('[data-auth-header-mode="register"]')).toBeVisible();
  await captureUi(page, { path: '../../../output/ui/login-desktop.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-auth-state="form"]')).toBeVisible();
  expect(
    await page
      .locator('#main-content')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await captureUi(page, { path: '../../../output/ui/login-mobile.png', fullPage: true });
}

/**
 * Verify an authenticated login visit redirects without exposing the editable form.
 *
 * @param page - Playwright browser page.
 */
async function redirectsAuthenticatedLogin(page: Page): Promise<void> {
  const maliciousRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).hostname === 'malicious.example') {
      maliciousRequests.push(request.url());
    }
  });
  await page.route('**/api/**', serveTrackingApi);
  await page.goto('/login?next=%2F%5Cmalicious.example');

  await expect(page).toHaveURL(/\/$/);
  expect(new URL(page.url()).hostname).not.toBe('malicious.example');
  expect(maliciousRequests).toEqual([]);

  await page.goto('/login?next=%2F%3Fview%3Dfavorites%26settings%3Dtracking');

  await expect(page).toHaveURL(/\/\?view=favorites&settings=tracking$/);
  await expect(page.getByRole('dialog', { name: '设置中心' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '文献追踪', exact: true })).toBeVisible();
  await expect(page.getByLabel('用户名')).toHaveCount(0);
}

/**
 * Verify an unknown route receives the SPA document and renders the custom not-found page.
 *
 * @param page - Playwright browser page.
 */
async function showsCustomNotFoundPage(page: Page): Promise<void> {
  await page.route('**/api/**', serveBootstrapApi);
  for (const missingPath of [
    '/missing-browser-fixture',
    '/favorites',
    '/weekly-updates',
  ] as const) {
    const response = await page.goto(missingPath);

    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle('页面未找到 | LitRadar');
    await expect(page.getByRole('heading', { name: '页面未找到' })).toBeVisible();
    await expect(page.getByRole('link', { name: '返回首页' })).toHaveAttribute('href', '/');
  }
}

/**
 * Verify an authenticated tracking flow can complete with local API fixtures.
 *
 * @param page - Playwright browser page.
 */
async function completesFixtureTrackingPush(page: Page): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.goto('/?view=favorites&settings=notifications');

  await expect(page.getByRole('dialog', { name: '设置中心' })).toBeVisible();
  await expect(
    page.getByLabel('通知与推送设置内容').getByRole('heading', { name: '推送方式', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: '推送到追踪文件夹' }).click();
  await expect(page.locator('[data-motion-feedback="manual-push"]')).toContainText(
    '本地 fixture 推送完成',
  );
}

/** Verify the overflowing category strip fades at its trailing edge without blocking input. */
async function expectMobileCategoryFadeCoverage(dialog: Locator): Promise<void> {
  const cue = await dialog
    .locator('[data-mobile-overflow-cue="true"] [role="tablist"]')
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        maskImage: style.maskImage || style.getPropertyValue('-webkit-mask-image'),
        pointerEvents: style.pointerEvents,
      };
    });
  expect(cue.maskImage).toContain('linear-gradient');
  expect(cue.pointerEvents).not.toBe('none');
}

/**
 * Verify desktop and mobile settings layouts, guarded history, and query preservation.
 *
 * @param page - Playwright browser page.
 */
async function verifiesAggregatedSettingsCenter(page: Page): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?view=favorites&folder=4');
  const settingsInitiator = page.getByRole('button', { name: '新建收藏夹' });
  await settingsInitiator.focus();
  await page.evaluate(() => {
    window.history.pushState(null, '', '/?view=favorites&folder=4&settings=general');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

  const settingsDialog = page.getByRole('dialog', { name: '设置中心' });
  await expect(settingsDialog).toBeVisible();
  await expect(page.getByRole('heading', { name: '常规', exact: true })).toBeVisible();
  await expect(settingsDialog.locator('[data-motion-section-header="general"]')).toBeVisible();
  await expect(settingsDialog).toHaveCSS('width', '1600px');
  await captureUi(page, {
    path: '../../../output/ui/settings-center-desktop.png',
    fullPage: true,
  });

  const desktopCategories = settingsDialog.getByRole('tablist', { name: '设置分类' });
  await desktopCategories.getByRole('tab', { name: '文献追踪' }).click();
  await expect(page).toHaveURL('/?view=favorites&folder=4&settings=tracking');
  await page.getByRole('switch', { name: '启用推荐' }).click();

  await page.goBack();
  await expect(page.getByRole('alertdialog', { name: '放弃未保存的配置？' })).toBeVisible();
  await page.getByRole('button', { name: '继续编辑' }).click();
  await expect(page).toHaveURL('/?view=favorites&folder=4&settings=tracking');
  await expect(page.getByRole('switch', { name: '启用推荐' })).not.toBeChecked();

  await desktopCategories.getByRole('tab', { name: '账号与安全' }).click();
  await page.getByRole('button', { name: '放弃更改' }).click();
  await expect(page).toHaveURL('/?view=favorites&folder=4&settings=account');
  await expect(page.getByRole('heading', { name: '账号与安全', exact: true })).toBeVisible();

  await settingsDialog.getByRole('button', { name: '返回' }).click();
  await expect(page).toHaveURL('/?view=favorites&folder=4');
  await expect(settingsDialog).toHaveCount(0);
  await expect(settingsInitiator).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=favorites&folder=4&settings=general');
  const mobileDialog = page.getByRole('dialog', { name: '设置中心' });
  await expect(mobileDialog).toBeVisible();
  await expect(mobileDialog).toHaveCSS('width', '390px');
  await expect(mobileDialog).toHaveCSS('height', '844px');
  const mobileCategories = mobileDialog
    .locator('[data-slot="sectioned-dialog-sidebar"]')
    .getByRole('tablist', { name: '设置分类' });
  const navigationInsets = await mobileCategories.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { left: Math.round(bounds.left), right: Math.round(innerWidth - bounds.right) };
  });
  expect(navigationInsets.right).toBe(navigationInsets.left);
  await expect(mobileDialog.locator('[data-mobile-overflow-cue="true"]')).toBeVisible();
  await expectMobileCategoryFadeCoverage(mobileDialog);
  await expect(mobileCategories.getByRole('tab', { name: '常规' })).toHaveAttribute(
    'data-section-active',
    'true',
  );
  expect(
    await mobileCategories.evaluate((element) => element.scrollWidth > element.clientWidth),
  ).toBe(true);
  await captureUi(page, {
    path: '../../../output/ui/settings-center-mobile.png',
    fullPage: true,
  });
  const mobileTokensButton = mobileCategories.getByRole('tab', { name: '访问令牌' });
  await mobileTokensButton.scrollIntoViewIfNeeded();
  await expect(mobileTokensButton).toBeInViewport();
}

/**
 * Verify hidden delivery panels stay non-focusable and keep their entered values across switches.
 *
 * @param page - Playwright browser page.
 */
async function verifiesDynamicSettings(page: Page): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?view=favorites&folder=4&settings=notifications');

  const settingsDialog = page.getByRole('dialog', { name: '设置中心' });
  const deliveryMethods = settingsDialog.getByRole('radiogroup', { name: '推送方式' });
  const deliveryPanel = settingsDialog.locator('[data-motion-delivery-panel="pushplus"]');
  await expect(deliveryPanel).toHaveAttribute('inert', '');
  await expect(deliveryPanel).toHaveAttribute('aria-hidden', 'true');

  await deliveryMethods.getByRole('radio', { name: 'PushPlus 外部推送' }).click();
  await expect(deliveryPanel).not.toHaveAttribute('inert');
  const pushplusToken = settingsDialog.getByLabel('PushPlus 令牌');
  await pushplusToken.fill('browser-pushplus-token');

  await deliveryMethods.getByRole('radio', { name: '追踪文件夹推送' }).click();
  await expect(deliveryPanel).toHaveAttribute('inert', '');
  await pushplusToken.evaluate((element) => (element as HTMLInputElement).focus());
  await expect(pushplusToken).not.toBeFocused();
  await expect(pushplusToken).toHaveValue('browser-pushplus-token');

  await deliveryMethods.getByRole('radio', { name: 'PushPlus 外部推送' }).click();
  await expect(deliveryPanel).not.toHaveAttribute('inert');
  await expect(pushplusToken).toHaveValue('browser-pushplus-token');
  expect(
    await settingsDialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await captureUi(page, {
    path: '../../../output/ui/settings-dynamic-dark-desktop.png',
    fullPage: true,
  });

  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(settingsDialog).toHaveCSS('width', '390px');
  expect(
    await settingsDialog.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await captureUi(page, {
    path: '../../../output/ui/settings-dynamic-light-mobile.png',
    fullPage: true,
  });
}

/**
 * Verify administrator menu entry, responsive center, query preservation, and focus return.
 *
 * @param page - Playwright browser page.
 */
async function verifiesAdministratorCenter(page: Page): Promise<void> {
  await page.route('**/api/**', serveAdministratorApi);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?q=graph');

  const accountTrigger = page.getByRole('button', {
    name: '打开账号菜单：browser_admin',
  });
  await accountTrigger.click();
  const adminEntry = page.getByRole('menuitem', { name: '管理面板' });
  await expect(adminEntry).toHaveAttribute('href', '/?q=graph&admin=overview');
  await adminEntry.click();

  await expect(page).toHaveURL('/?q=graph&admin=overview');
  const adminDialog = page.getByRole('dialog', { name: '管理面板' });
  await expect(adminDialog).toBeVisible();
  await expectTakeoverClose(adminDialog, 40);
  await expect(adminDialog).toHaveCSS('width', '1600px');
  await expect(page.getByRole('heading', { name: '概览', exact: true })).toBeVisible();
  await expect(adminDialog.locator('[data-motion-section-header="overview"]')).toBeVisible();
  const desktopCategories = adminDialog.getByRole('tablist', { name: '管理分类' });
  await expect(desktopCategories.getByRole('tab')).toHaveCount(7);
  await captureUi(page, { path: '../../../output/ui/admin-center-desktop.png', fullPage: true });

  await desktopCategories.getByRole('tab', { name: '负载' }).click();
  await expect(page).toHaveURL('/?q=graph&admin=load');
  await expect(adminDialog.getByRole('table', { name: /调用排行/ })).toContainText('/api/articles');
  await expect(adminDialog.locator('[data-telemetry-trend="http"]')).toBeVisible();
  await captureUi(page, { path: '../../../output/ui/admin-load-desktop.png', fullPage: true });

  await desktopCategories.getByRole('tab', { name: '用户' }).click();
  await expect(page).toHaveURL('/?q=graph&admin=users');
  await expect(page.getByRole('heading', { name: '用户', exact: true })).toBeVisible();

  await desktopCategories.getByRole('tab', { name: '计划任务' }).click();
  await expect(page).toHaveURL('/?q=graph&admin=scheduled-tasks');
  await expect(adminDialog.locator('[data-motion-scheduled-task-key="8"]')).toBeVisible();
  await expect(adminDialog.locator('[data-motion-scheduler-state="workers-1-1"]')).toBeVisible();
  await adminDialog.getByRole('button', { name: '新建任务' }).click();
  const taskDialog = page.getByRole('dialog', { name: '新建定时任务' });
  await expectConsistentDialogClose(taskDialog, 40);
  const indexFields = taskDialog.locator('[data-motion-scheduled-fields="index"]');
  const deliveryFields = taskDialog.locator('[data-motion-scheduled-fields="delivery"]');
  await expect(indexFields).not.toHaveAttribute('inert');
  await expect(deliveryFields).toHaveAttribute('inert', '');
  await taskDialog.getByLabel('元数据 CSV 文件名（可选）').fill('journals.csv');
  const presetSelect = taskDialog.getByRole('combobox', { name: '任务预设' });
  await presetSelect.click();
  await page.getByRole('option', { name: '仅文件夹推送' }).click();
  await expect(indexFields).toHaveAttribute('inert', '');
  await expect(deliveryFields).not.toHaveAttribute('inert');
  await taskDialog.getByLabel('索引数据库（可选）').fill('journals.sqlite');
  await presetSelect.click();
  await page.getByRole('option', { name: '索引更新', exact: true }).click();
  await expect(deliveryFields).toHaveAttribute('inert', '');
  await expect(taskDialog.getByLabel('索引数据库（可选）')).toHaveValue('journals.sqlite');
  await expect(taskDialog.getByLabel('元数据 CSV 文件名（可选）')).toHaveValue('journals.csv');
  await taskDialog.getByRole('button', { name: '取消' }).click();
  await expect(taskDialog).toHaveCount(0);
  await captureUi(page, { path: '../../../output/ui/admin-scheduled-desktop.png', fullPage: true });
  await adminDialog.getByRole('button', { name: '返回' }).click();
  await expect(page).toHaveURL('/?q=graph');
  await expect(adminDialog).toHaveCount(0);
  await expect(accountTrigger).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?q=graph&admin=overview');
  const mobileDialog = page.getByRole('dialog', { name: '管理面板' });
  await expect(mobileDialog).toBeVisible();
  await expectTakeoverClose(mobileDialog, 44);
  await expect(mobileDialog).toHaveCSS('width', '390px');
  await expect(mobileDialog).toHaveCSS('height', '844px');
  const mobileCategories = mobileDialog
    .locator('[data-slot="sectioned-dialog-sidebar"]')
    .getByRole('tablist', { name: '管理分类' });
  const navigationInsets = await mobileCategories.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { left: Math.round(bounds.left), right: Math.round(innerWidth - bounds.right) };
  });
  expect(navigationInsets.right).toBe(navigationInsets.left);
  await expect(mobileDialog.locator('[data-mobile-overflow-cue="true"]')).toBeVisible();
  await expectMobileCategoryFadeCoverage(mobileDialog);
  await expect(mobileCategories.getByRole('tab', { name: '概览' })).toHaveAttribute(
    'data-section-active',
    'true',
  );
  expect(
    await mobileCategories.evaluate((element) => element.scrollWidth > element.clientWidth),
  ).toBe(true);
  await captureUi(page, { path: '../../../output/ui/admin-center-mobile.png', fullPage: true });
  const mobileScheduledButton = mobileCategories.getByRole('tab', { name: '计划任务' });
  await mobileScheduledButton.scrollIntoViewIfNeeded();
  await mobileScheduledButton.click();
  await expect(mobileDialog.locator('[data-motion-scheduled-task-key="8"]')).toBeVisible();
  expect(await mobileDialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  await captureUi(page, { path: '../../../output/ui/admin-scheduled-mobile.png', fullPage: true });
}

/**
 * Verify the three root workspaces support direct links, history, canonical switches, and mobile drawers.
 *
 * @param page - Playwright browser page.
 */
async function verifiesUnifiedRootWorkspaces(page: Page): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?view=favorites');

  const desktopNavigation = page.getByRole('navigation', { name: '页面导航' });
  await expect(page.getByRole('heading', { name: '我的收藏', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: '收藏文章' })
      .getByText('A Unified Workspace for Literature Monitoring'),
  ).toBeVisible();
  await expect(desktopNavigation.getByRole('link', { name: '我的收藏' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await captureUi(page, {
    path: '../../../output/ui/workspace-favorites-desktop.png',
    fullPage: true,
  });

  await page.reload();
  await expect(page.getByRole('heading', { name: '我的收藏', exact: true })).toBeVisible();
  await desktopNavigation.getByRole('link', { name: '每周更新' }).click();
  await expect(page).toHaveURL('/?view=weekly-updates');
  await expect(page.getByRole('heading', { name: /期刊每周更新/ })).toBeVisible();
  await expect(
    page
      .getByRole('region', { name: '本周文章' })
      .getByText('Reliable Evidence Synthesis for Living Reviews'),
  ).toBeVisible();
  await expect(desktopNavigation.getByRole('link', { name: '每周更新' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await captureUi(page, {
    path: '../../../output/ui/workspace-weekly-desktop.png',
    fullPage: true,
  });

  await page.goto('/?view=favorites&folder=4');
  await desktopNavigation.getByRole('link', { name: '每周更新' }).click();
  await expect(page).toHaveURL('/?view=weekly-updates');
  await page.goBack();
  await expect(page).toHaveURL('/?view=favorites&folder=4');
  await expect(page.getByRole('heading', { name: '我的收藏', exact: true })).toBeVisible();

  await page.goto('/?view=unsupported');
  await expect(page.getByRole('combobox', { name: '搜索文章' })).toBeVisible();
  await expect(desktopNavigation.getByRole('link', { name: '文献检索' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=favorites&folder=4');
  const mobileNavigation = page.locator('nav[aria-label="页面导航"]:visible');
  await expect(mobileNavigation.getByRole('link', { name: '我的收藏' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.getByRole('group', { name: '收藏夹' })).toBeVisible();
  await captureUi(page, {
    path: '../../../output/ui/workspace-favorites-mobile.png',
    fullPage: true,
  });

  await mobileNavigation.getByRole('link', { name: '每周更新' }).click();
  await expect(page).toHaveURL('/?view=weekly-updates');
  await expect(page.getByRole('heading', { name: /期刊每周更新/ })).toBeVisible();
  await expect(mobileNavigation.getByRole('link', { name: '每周更新' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.getByRole('combobox', { name: /^期刊：/ }).click();
  const weeklyList = page.getByRole('listbox');
  await expect(weeklyList.getByRole('option', { selected: true })).toHaveCount(1);
  await captureUi(page, {
    path: '../../../output/ui/workspace-weekly-mobile.png',
    fullPage: true,
  });
}

/**
 * Verify desktop navigation and dark chrome
 *
 * @param page - Playwright browser page.
 */
async function verifiesDesktopNavigation(
  page: Page,
): Promise<{ currentNavigationLink: Locator; trigger: Locator }> {
  const pageNavigation = page.getByRole('navigation', { name: '页面导航' });
  const currentNavigationLink = pageNavigation.getByRole('link', { name: '文献检索' });
  await expect(pageNavigation.getByRole('link')).toHaveCount(6);
  await expect(currentNavigationLink).toHaveAttribute('aria-current', 'page');
  await expect(pageNavigation.getByRole('link', { name: '我的收藏' })).toHaveAttribute(
    'title',
    '我的收藏',
  );
  await expect(pageNavigation.getByRole('link', { name: '每周更新' })).toHaveAttribute(
    'href',
    '/?view=weekly-updates',
  );

  const trigger = page.getByRole('button', { name: '打开账号菜单：browser_user' });
  await expect(trigger).toContainText('browser_user');
  await expect(page.getByRole('button', { name: '重置筛选' })).toHaveCount(0);
  await expectElementChromeToBeGrayscale(currentNavigationLink, [
    'backgroundColor',
    'borderColor',
    'color',
  ]);
  await expectElementChromeToBeGrayscale(trigger, ['backgroundColor', 'borderColor', 'color']);
  await expectThemeFocusRingToUseBlue(page, trigger);
  await captureUi(page, { path: '../../../output/ui/default-chrome-dark.png', fullPage: true });
  return { currentNavigationLink, trigger };
}

/**
 * Verify account actions and theme controls that keep the menu open between choices
 *
 * @param page - Playwright browser page.
 * @param trigger - trigger retained from the preceding assertion phase.
 */
async function verifiesAccountThemeControls(page: Page, trigger: Locator): Promise<void> {
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: '打开设置中心' })).toHaveAttribute(
    'href',
    '/?q=graph&settings=general',
  );
  await expect(page.getByRole('menuitem', { name: '管理面板' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: '我的收藏' })).toHaveCount(0);
  await expectElementChromeToBeGrayscale(page.getByRole('menu'), [
    'backgroundColor',
    'borderColor',
    'color',
  ]);
  await captureUi(page, {
    path: '../../../output/ui/navigation-account-desktop.png',
    fullPage: true,
  });

  await expect(
    page.getByRole('group', { name: '外观主题' }).getByRole('menuitemradio'),
  ).toHaveCount(3);
  await expect(page.getByRole('menu')).toHaveCount(1);
  await page.getByRole('menuitemradio', { name: '深色' }).click();
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('theme'))).toBe('dark');
  await expect(page.locator('html')).toHaveClass(/dark/);

  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: '深色' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await page.getByRole('menuitemradio', { name: '跟随系统' }).click();
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('theme'))).toBe('system');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
}

/**
 * Verify settings closure, outside click and Escape restore menu focus
 *
 * @param page - Playwright browser page.
 * @param trigger - trigger retained from the preceding assertion phase.
 */
async function verifiesSettingsMenuFocus(page: Page, trigger: Locator): Promise<void> {
  await trigger.click();
  await page.getByRole('menuitem', { name: '打开设置中心' }).click();
  await expect(page).toHaveURL('/?q=graph&settings=general');
  const settingsDialog = page.getByRole('dialog', { name: '设置中心' });
  await expect(settingsDialog).toBeVisible();
  await expectTakeoverClose(settingsDialog, 40);
  await expectElementChromeToBeGrayscale(settingsDialog, [
    'backgroundColor',
    'borderColor',
    'color',
  ]);
  await settingsDialog.getByRole('button', { name: '返回' }).click();
  await expect(page).toHaveURL('/?q=graph');
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.mouse.click(8, 8);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(trigger).toBeFocused();
}

/**
 * Verify light chrome and restoration of the system theme
 *
 * @param page - Playwright browser page.
 * @param trigger - trigger retained from the preceding assertion phase.
 * @param currentNavigationLink - currentNavigationLink retained from the preceding assertion phase.
 */
async function verifiesLightAndSystemTheme(
  page: Page,
  trigger: Locator,
  currentNavigationLink: Locator,
): Promise<void> {
  await trigger.click();
  await page.getByRole('menuitemradio', { name: '浅色' }).click();
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('theme'))).toBe('light');
  await expect(page.locator('html')).not.toHaveClass(/dark/);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expectElementChromeToBeGrayscale(currentNavigationLink, [
    'backgroundColor',
    'borderColor',
    'color',
  ]);
  await expectElementChromeToBeGrayscale(trigger, ['backgroundColor', 'borderColor', 'color']);
  await expectThemeFocusRingToUseBlue(page, trigger);
  await captureUi(page, { path: '../../../output/ui/default-chrome-light.png', fullPage: true });

  await trigger.click();
  await page.getByRole('menuitemradio', { name: '跟随系统' }).click();
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem('theme'))).toBe('system');
  await expect(page.locator('html')).toHaveClass(/dark/);
}

/**
 * Verify compact filter navigation and safe-area setup
 *
 * @param page - Playwright browser page.
 */
async function verifiesMobileNavigation(page: Page): Promise<void> {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?q=graph');
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--safe-area-inset-bottom', '32px');
  });

  const mobileNavigation = page.locator('nav[aria-label="页面导航"]:visible');
  await expect(mobileNavigation.getByRole('link')).toHaveCount(6);
  await expect(mobileNavigation.getByRole('link', { name: '文献检索' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(page.locator('[data-slot="mobile-tab-bar"]')).toHaveCSS('padding-bottom', '32px');
  await captureUi(page, { path: '../../../output/ui/navigation-mobile.png', fullPage: true });
}

/**
 * Verify the entire mobile card remains the article action target
 *
 * @param page - Playwright browser page.
 */
async function verifiesMobileArticleTargets(page: Page): Promise<{
  articleCardBox: Awaited<ReturnType<Locator['boundingBox']>>;
  articleTitleBox: Awaited<ReturnType<Locator['boundingBox']>>;
}> {
  const firstArticleAction = page.getByRole('button', { name: /^查看文章详情：/ }).first();
  const firstArticleCard = firstArticleAction.locator('[data-slot="article-list-card"]');
  const firstArticleTitle = firstArticleCard.locator('[data-slot="article-list-title"]');
  await expect(firstArticleCard).toBeVisible();
  await expect(firstArticleTitle).toBeVisible();
  await expect(firstArticleAction).toBeVisible();
  const articleCardBox = await firstArticleCard.boundingBox();
  const articleTitleBox = await firstArticleTitle.boundingBox();
  const articleActionBox = await firstArticleAction.boundingBox();
  expect(articleCardBox).not.toBeNull();
  expect(articleTitleBox).not.toBeNull();
  expect(articleActionBox).not.toBeNull();
  await expect(firstArticleCard.locator('[data-slot="card-footer"]')).toHaveCount(0);
  expect(articleActionBox?.width).toBeCloseTo(articleCardBox?.width ?? 0, 2);
  expect(articleActionBox?.height).toBeCloseTo(articleCardBox?.height ?? 0, 2);
  return { articleCardBox, articleTitleBox };
}

/**
 * Verify mobile card and title geometry within the viewport
 *
 * @param page - Playwright browser page.
 * @param articleCardBox - articleCardBox retained from the preceding assertion phase.
 * @param articleTitleBox - articleTitleBox retained from the preceding assertion phase.
 */
async function verifiesMobileArticleBounds(
  page: Page,
  articleCardBox: Awaited<ReturnType<Locator['boundingBox']>>,
  articleTitleBox: Awaited<ReturnType<Locator['boundingBox']>>,
): Promise<void> {
  expectMobileArticleCardBounds(articleCardBox);
  expectMobileArticleTitleBounds(articleCardBox, articleTitleBox);
  await captureUi(page, { path: '../../../output/ui/search-results-mobile.png', fullPage: true });
}

/** Assert the original card bounds against the mobile viewport. */
function expectMobileArticleCardBounds(
  articleCardBox: Awaited<ReturnType<Locator['boundingBox']>>,
): void {
  expect(articleCardBox?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((articleCardBox?.x ?? 390) + (articleCardBox?.width ?? 1)).toBeLessThanOrEqual(390);
}

/** Assert the original title bounds against the containing card. */
function expectMobileArticleTitleBounds(
  articleCardBox: Awaited<ReturnType<Locator['boundingBox']>>,
  articleTitleBox: Awaited<ReturnType<Locator['boundingBox']>>,
): void {
  expect((articleTitleBox?.y ?? 844) + (articleTitleBox?.height ?? 1)).toBeLessThanOrEqual(
    (articleCardBox?.y ?? 0) + (articleCardBox?.height ?? 0),
  );
}

/**
 * Verify the mobile account trigger respects safe-area spacing
 *
 * @param page - Playwright browser page.
 */
async function verifiesMobileSafeArea(page: Page): Promise<Locator> {
  const mobileTrigger = page.getByRole('button', { name: '打开账号菜单：browser_user' });
  const resultsPaddingBottom = await page
    .locator('#results-scroll-container')
    .evaluate((element) => Number.parseFloat(window.getComputedStyle(element).paddingBottom));
  const triggerBox = await mobileTrigger.boundingBox();
  const tabBarBox = await page.locator('[data-slot="mobile-tab-bar"]').boundingBox();
  expect(tabBarBox).not.toBeNull();
  expect(resultsPaddingBottom).toBeGreaterThanOrEqual(tabBarBox!.height + 16);
  expect(triggerBox).not.toBeNull();
  expect((triggerBox?.y ?? 844) + (triggerBox?.height ?? 0)).toBeLessThanOrEqual(812);
  return mobileTrigger;
}

/**
 * Compare the original horizontal extents of the two fixture boxes
 *
 * @param lastInteractiveBox - Last article action box.
 * @param updatedTriggerBox - Account trigger box.
 */
function hasHorizontalFixtureOverlap(
  lastInteractiveBox: Awaited<ReturnType<Locator['boundingBox']>>,
  updatedTriggerBox: Awaited<ReturnType<Locator['boundingBox']>>,
): boolean {
  return (
    fixtureHorizontalStart(lastInteractiveBox) < fixtureHorizontalEnd(updatedTriggerBox) &&
    fixtureHorizontalEnd(lastInteractiveBox) > fixtureHorizontalStart(updatedTriggerBox)
  );
}

/**
 * Compare the original vertical extents of the two fixture boxes
 *
 * @param lastInteractiveBox - Last article action box.
 * @param updatedTriggerBox - Account trigger box.
 */
function hasVerticalFixtureOverlap(
  lastInteractiveBox: Awaited<ReturnType<Locator['boundingBox']>>,
  updatedTriggerBox: Awaited<ReturnType<Locator['boundingBox']>>,
): boolean {
  return (
    fixtureVerticalStart(lastInteractiveBox) < fixtureVerticalEnd(updatedTriggerBox) &&
    fixtureVerticalEnd(lastInteractiveBox) > fixtureVerticalStart(updatedTriggerBox)
  );
}

/** Read the original horizontal start, retaining the missing-box fallback. */
function fixtureHorizontalStart(box: Awaited<ReturnType<Locator['boundingBox']>>): number {
  return box?.x ?? 0;
}

/** Read the original horizontal end, retaining separate coordinate and size fallbacks. */
function fixtureHorizontalEnd(box: Awaited<ReturnType<Locator['boundingBox']>>): number {
  return (box?.x ?? 0) + (box?.width ?? 0);
}

/** Read the original vertical start, retaining the missing-box fallback. */
function fixtureVerticalStart(box: Awaited<ReturnType<Locator['boundingBox']>>): number {
  return box?.y ?? 0;
}

/** Read the original vertical end, retaining separate coordinate and size fallbacks. */
function fixtureVerticalEnd(box: Awaited<ReturnType<Locator['boundingBox']>>): number {
  return (box?.y ?? 0) + (box?.height ?? 0);
}

/**
 * Verify the last article action does not overlap account controls
 *
 * @param page - Playwright browser page.
 * @param mobileTrigger - mobileTrigger retained from the preceding assertion phase.
 */
async function verifiesMobileActionSeparation(page: Page, mobileTrigger: Locator): Promise<void> {
  const lastInteractive = page
    .locator('#main-content :is(button:not([disabled]), [role="button"])')
    .last();
  await lastInteractive.scrollIntoViewIfNeeded();
  const lastInteractiveBox = await lastInteractive.boundingBox();
  const updatedTriggerBox = await mobileTrigger.boundingBox();
  expect(lastInteractiveBox).not.toBeNull();
  expect(updatedTriggerBox).not.toBeNull();
  const doesOverlap =
    hasHorizontalFixtureOverlap(lastInteractiveBox, updatedTriggerBox) &&
    hasVerticalFixtureOverlap(lastInteractiveBox, updatedTriggerBox);
  expect(doesOverlap).toBe(false);
}

/**
 * Verify narrow theme controls fit and close after selection
 *
 * @param page - Playwright browser page.
 * @param mobileTrigger - mobileTrigger retained from the preceding assertion phase.
 */
async function verifiesNarrowThemeMenu(page: Page, mobileTrigger: Locator): Promise<void> {
  await page.setViewportSize({ width: 320, height: 740 });
  await mobileTrigger.click();
  const mobileMenu = page.getByRole('menu', { name: '账号菜单' });
  await expect(page.getByRole('menu')).toHaveCount(1);
  await expect(
    mobileMenu.getByRole('group', { name: '外观主题' }).getByRole('menuitemradio'),
  ).toHaveCount(3);
  await expect
    .poll(() => mobileMenu.evaluate((element) => element.scrollWidth <= element.clientWidth))
    .toBe(true);
  await captureUi(page, {
    path: '../../../output/ui/theme-controls-mobile.png',
    animations: 'disabled',
  });
  await mobileMenu.getByRole('menuitemradio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(mobileMenu).toBeVisible();
}

/**
 * Verify compact navigation, account actions, theme persistence, focus, and safe-area spacing.
 *
 * @param page - Playwright browser page.
 */
async function verifiesUserMenuNavigationAndTheme(page: Page): Promise<void> {
  const hydrationDiagnostics: string[] = [];

  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error' && /hydration|did not match|server rendered html/i.test(text)) {
      hydrationDiagnostics.push(text);
    }
  });
  page.on('pageerror', (error) => {
    if (/hydration|did not match|server rendered html/i.test(error.message)) {
      hydrationDiagnostics.push(error.message);
    }
  });

  await page.route('**/api/**', serveTrackingApi);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto('/?q=graph');
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expectExactTotalsOmitted(page);
  const { currentNavigationLink, trigger } = await verifiesDesktopNavigation(page);
  await verifiesAccountThemeControls(page, trigger);
  await verifiesSettingsMenuFocus(page, trigger);
  await verifiesLightAndSystemTheme(page, trigger, currentNavigationLink);
  await verifiesMobileNavigation(page);
  const { articleCardBox, articleTitleBox } = await verifiesMobileArticleTargets(page);
  await verifiesMobileArticleBounds(page, articleCardBox, articleTitleBox);
  const mobileTrigger = await verifiesMobileSafeArea(page);
  await verifiesMobileActionSeparation(page, mobileTrigger);
  await verifiesNarrowThemeMenu(page, mobileTrigger);
  expect(hydrationDiagnostics).toEqual([]);
}

/**
 * Run the bootstrap-boundary browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function bootstrapBoundaryTest({ page }: { page: Page }): Promise<void> {
  await showsBootstrapBoundary(page);
}

/**
 * Run the authenticated login redirect browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function authenticatedLoginRedirectTest({ page }: { page: Page }): Promise<void> {
  await redirectsAuthenticatedLogin(page);
}

/**
 * Run the custom not-found browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function customNotFoundTest({ page }: { page: Page }): Promise<void> {
  await showsCustomNotFoundPage(page);
}

/**
 * Run the authenticated tracking browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function fixtureTrackingTest({ page }: { page: Page }): Promise<void> {
  await completesFixtureTrackingPush(page);
}

/**
 * Run the aggregated settings-center browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function aggregatedSettingsCenterTest({ page }: { page: Page }): Promise<void> {
  await verifiesAggregatedSettingsCenter(page);
}

/**
 * Run the dynamic delivery settings browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function dynamicSettingsTest({ page }: { page: Page }): Promise<void> {
  await verifiesDynamicSettings(page);
}

/**
 * Verify a newly generated invite code unfolds straight to its own height instead of overshooting
 * to a reserved placeholder size and snapping back.
 *
 * @param fixtures - Playwright page fixture.
 */
async function inviteRowUnfoldTest({ page }: { page: Page }): Promise<void> {
  const inviteCodes: unknown[] = [];
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    if (new URL(request.url()).pathname !== '/api/admin/invite-codes') {
      await serveAdministratorApi(route);
      return;
    }
    if (request.method() === 'POST') {
      const created = {
        id: 42,
        code: 'INVITE-42',
        created_by: 1,
        created_by_name: 'admin',
        used_by: null,
        used_by_name: null,
        used_at: null,
        status: 'active',
        expires_at: 2_200_000_000,
        revoked_at: null,
        max_uses: 1,
        use_count: 0,
        created_at: 1_900_000_000,
      };
      inviteCodes.push(created);
      await fulfillJson(route, created);
      return;
    }
    await fulfillJson(route, inviteCodes);
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?q=graph&admin=invite-codes');
  const generateButton = page.getByRole('button', { name: '生成邀请码' });
  await expect(generateButton).toBeEnabled();

  await generateButton.click();
  const unfoldHeights = await page.evaluate(async () => {
    const heights: number[] = [];
    const start = performance.now();
    while (performance.now() - start < 1200) {
      const row = document.querySelector('[data-motion-invite-key]');
      if (row) heights.push(row.getBoundingClientRect().height);
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    return heights;
  });
  const settledHeight = unfoldHeights.at(-1) ?? 0;
  expect(settledHeight).toBeGreaterThan(0);
  expect(Math.max(...unfoldHeights)).toBeLessThanOrEqual(settledHeight + 1);
}

/**
 * Run the administrator-center browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function administratorCenterTest({ page }: { page: Page }): Promise<void> {
  await verifiesAdministratorCenter(page);
}

/**
 * Run the unified root-workspace browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function unifiedRootWorkspacesTest({ page }: { page: Page }): Promise<void> {
  await verifiesUnifiedRootWorkspaces(page);
}

/**
 * Run the authenticated user-menu browser test.
 *
 * @param fixtures - Playwright page fixture.
 */
async function userMenuNavigationTest({ page }: { page: Page }): Promise<void> {
  await verifiesUserMenuNavigationAndTheme(page);
}

/**
 * Serve a long, badged article and a successful favorite mutation for polish checks.
 *
 * @param route - Intercepted API route.
 */
async function serveInterfacePolishApi(route: Route): Promise<void> {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname === '/api/articles') {
    await fulfillJson(route, {
      items: [
        {
          article_id: '9223361829786306001',
          title:
            'Graph Evidence Synthesis for Transparent and Reproducible Living Literature Reviews',
          journal_title: 'Journal of Reproducible Literature',
          authors: ['Browser Fixture'],
          date: '2026-07-15',
          abstract:
            'A readable summary with clear metadata and explicit actions on a narrow screen.',
          open_access: 1,
          in_press: 1,
        },
      ],
      page: { total: null, limit: 50, offset: 0, next_cursor: null, has_more: false },
    });
    return;
  }
  if (pathname === '/api/favorites/check') {
    await fulfillJson(route, []);
    return;
  }
  if (pathname === '/api/articles/9223361829786306001/access') {
    await fulfillJson(route, {
      abstract_page: { available: true, label: '查看摘要页', requires_login: false, message: null },
      fulltext: { available: true, label: '获取全文', requires_login: false, message: null },
    });
    return;
  }
  if (pathname === '/api/favorites/folders/4/articles' && route.request().method() === 'POST') {
    await fulfillJson(route, {
      id: 2,
      folder_id: 4,
      article_id: '9223361829786306001',
      db_name: 'fixture.sqlite',
      note: '',
      created_at: 2,
    });
    return;
  }
  await serveTrackingApi(route);
}

/**
 * Verify a title never wraps early: wrapped titles fill their first line, and no title overflows.
 *
 * @param title - Article card or dialog heading with source text as its first child.
 */
async function expectArticleTitleToFillFirstLine(title: Locator): Promise<void> {
  const layout = await title.evaluate(async (element) => {
    await document.fonts.ready;
    const range = document.createRange();
    range.selectNodeContents(element.firstChild!);
    const lines = Array.from(range.getClientRects());
    return {
      lineCount: lines.length,
      firstLineWidth: lines[0].width,
      availableWidth: element.clientWidth,
      hasOverflow: element.scrollWidth > element.clientWidth,
    };
  });

  expect.soft(layout.lineCount).toBeGreaterThan(0);
  if (layout.lineCount > 1) {
    expect.soft(layout.firstLineWidth).toBeGreaterThan(layout.availableWidth * 0.85);
  }
  expect.soft(layout.hasOverflow).toBe(false);
}

/**
 * Check real article title layout on desktop and narrow screens.
 *
 * @param page - Browser page rendering the production article components.
 * @param titleText - English or Chinese source title to render unchanged.
 */
async function articleTitleWrappingTest(page: Page, titleText: string): Promise<void> {
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/articles') {
      await fulfillJson(route, {
        items: [
          {
            article_id: '9223361829786306001',
            title: titleText,
            journal_title: 'Statistica Sinica',
            date: '2027',
            authors: ['Bibi Cai', 'Mengya Liu', 'Shiqing Ling'],
            abstract: 'Article title wrapping regression fixture.',
            open_access: 1,
            in_press: 1,
          },
        ],
        page: { total: null, limit: 50, offset: 0, next_cursor: null, has_more: false },
      });
      return;
    }
    await serveInterfacePolishApi(route);
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  const card = page.getByRole('button', { name: articleTriggerName(titleText) });
  const cardTitle = card.getByRole('heading', { name: titleText, exact: true });
  await expect(cardTitle).toBeVisible();
  await expectArticleTitleToFillFirstLine(cardTitle);
  await card.click();

  const desk = page.getByRole('region', { name: '阅读台' });
  const deskTitle = desk.locator('[data-slot="article-detail-title"]');
  await expect(deskTitle).toBeVisible();
  await expect(deskTitle).toHaveText(titleText);
  await expectArticleTitleToFillFirstLine(deskTitle);
  expect(await desk.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('title-desktop.png') });

  const dialog = page.getByRole('dialog');
  const dialogTitle = dialog.locator('[data-slot="article-detail-title"]');
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(cardTitle).toBeVisible();
    expect(await cardTitle.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await card.click();
    await expect(dialogTitle).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    await expect(dialog.getByRole('button', { name: '复制文章标题' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`title-${width}.png`) });
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
  }
}

for (const [language, titleText] of [
  ['English', 'Statistical Inference for Heavy-tailed Vector Arma-gacrh/Igarch Models'],
  [
    'Chinese',
    '重尾向量自回归移动平均模型的统计推断方法及其在复杂金融时间序列波动性分析中的应用研究',
  ],
]) {
  test(`article titles use available width in ${language}`, async ({ page }) => {
    await articleTitleWrappingTest(page, titleText);
  });
}

/**
 * Verify an actual control box is large enough without relying on overlapping pseudo-elements.
 *
 * @param control - Interactive element to measure.
 * @param minimumSize - Minimum width and height in CSS pixels.
 */
async function expectComfortableTarget(control: Locator, minimumSize: number): Promise<void> {
  await expect(control).toBeVisible();
  await expect
    .poll(async () => {
      const box = await control.boundingBox();
      return Math.min(box?.width ?? 0, box?.height ?? 0);
    })
    .toBeGreaterThanOrEqual(minimumSize);
}

/**
 * Verify every dialog uses the same corner inset and the shared button radius.
 *
 * @param dialog - Visible dialog to inspect.
 * @param size - Expected touch target size for the active viewport.
 */
async function expectConsistentDialogClose(dialog: Locator, size: number): Promise<void> {
  await expect(dialog).toBeVisible();
  await expect
    .poll(() =>
      dialog.evaluate((element) => {
        const close = element.querySelector<HTMLElement>(':scope > [data-slot="dialog-close"]');
        if (!close) return null;
        const dialogBox = element.getBoundingClientRect();
        const closeBox = close.getBoundingClientRect();
        const dialogStyle = getComputedStyle(element);
        return {
          top: Math.round(
            closeBox.top - dialogBox.top - Number.parseFloat(dialogStyle.borderTopWidth),
          ),
          right: Math.round(
            dialogBox.right - closeBox.right - Number.parseFloat(dialogStyle.borderRightWidth),
          ),
          width: Math.round(closeBox.width),
          height: Math.round(closeBox.height),
          hasSharedRadius: getComputedStyle(close).borderTopLeftRadius === '8px',
        };
      }),
    )
    .toEqual({ top: 16, right: 16, width: size, height: size, hasSharedRadius: true });
}

/**
 * Verify a full-screen center keeps its close control at the top with a comfortable target.
 *
 * @param dialog - Full-screen sectioned dialog.
 * @param minimumSize - Minimum control width and height in CSS pixels.
 */
async function expectTakeoverClose(dialog: Locator, minimumSize: number): Promise<void> {
  const close = dialog.getByRole('button', { name: '返回', exact: true });
  await expect(close).toBeInViewport();
  await expect.poll(async () => (await close.boundingBox())?.y ?? Infinity).toBeLessThan(24);
  await expect
    .poll(async () => {
      const settled = await close.boundingBox();
      return Math.min(settled?.width ?? 0, settled?.height ?? 0);
    })
    .toBeGreaterThanOrEqual(minimumSize);
  const box = await close.boundingBox();
  const viewport = dialog.page().viewportSize();
  expect(box).not.toBeNull();
  expect(box!.y).toBeLessThan(24);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport?.width ?? Infinity);
}

/**
 * Verify a reader sheet keeps its close control at the top-leading edge with a 44 px target.
 *
 * @param dialog - Article or CFP reader sheet.
 */
async function expectSheetClose(dialog: Locator): Promise<void> {
  await dialog.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  const close = dialog.getByRole('button', { name: '关闭', exact: true });
  await expectComfortableTarget(close, 44);
  const closeBox = await close.boundingBox();
  const dialogBox = await dialog.boundingBox();
  expect(closeBox!.y - dialogBox!.y).toBeLessThan(16);
  expect(closeBox!.x - dialogBox!.x).toBeLessThan(24);
}

/**
 * Measure rendered text contrast after compositing a control over the active theme surface.
 *
 * @param control - Control whose text must remain readable in either theme.
 */
async function expectReadableControlText(control: Locator): Promise<void> {
  const contrast = await control.evaluate((element) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is required to resolve computed CSS colors');
    const styles = getComputedStyle(element);
    context.fillStyle = getComputedStyle(document.body).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    context.fillStyle = styles.backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const background = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    context.fillStyle = styles.color;
    context.fillRect(0, 0, 1, 1);
    const foreground = Array.from(context.getImageData(0, 0, 1, 1).data).slice(0, 3);
    const luminances = [background, foreground].map((channels) =>
      channels.reduce((luminance, channel, index) => {
        const value = channel / 255;
        const linearValue = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
        return luminance + linearValue * [0.2126, 0.7152, 0.0722][index];
      }, 0),
    );
    return (Math.max(...luminances) + 0.05) / (Math.min(...luminances) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
}

/**
 * Verify the search suggestions keep their keyboard contract in Chromium: arrow keys open the
 * list on its first or last option (the builder entry) and stop at both ends, Escape closes the list
 * and keeps focus, and Enter on a highlighted history entry searches it.
 *
 * @param fixtures - Playwright page fixture.
 */
async function searchSuggestionKeyboardTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveInterfacePolishApi);
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'litradar:v1:search_history',
      JSON.stringify(['first query', 'second query', 'third query']),
    );
  });
  await page.goto('/');
  const input = page.getByRole('combobox', { name: '搜索文章' });
  const history = page.getByRole('group', { name: '最近搜索' });
  const expectHighlighted = async (name: string) => {
    const option = history.getByRole('option', { name });
    await expect(option).toHaveAttribute('data-highlighted', '');
    await expect(input).toHaveAttribute(
      'aria-activedescendant',
      (await option.getAttribute('id')) ?? '',
    );
  };

  await input.focus();
  await page.keyboard.press('ArrowDown');
  await expectHighlighted('first query');
  await page.keyboard.press('ArrowUp');
  await expectHighlighted('first query');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox', { name: '搜索建议' })).toHaveCount(0);
  await expect(input).toBeFocused();

  await page.keyboard.press('ArrowUp');
  const builder = page.getByRole('option', { name: /使用高级检索构建器/ });
  await expect(builder).toHaveAttribute('data-highlighted', '');
  await page.keyboard.press('ArrowDown');
  await expect(builder).toHaveAttribute('data-highlighted', '');
  await page.keyboard.press('ArrowUp');
  await expectHighlighted('third query');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/[?&]q=third(\+|%20)query/);
  await expect(page.getByRole('listbox', { name: '搜索建议' })).toHaveCount(0);
  await expect(input).toHaveValue('third query');
}

/**
 * Verify touch targets, readable mobile titles, keyboard focus, and restrained press feedback.
 *
 * @param fixtures - Playwright page fixture.
 */
async function interfacePolishControlsTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveInterfacePolishApi);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?q=graph');

  const input = page.getByRole('combobox', { name: '搜索文章' });
  const clear = page.getByRole('button', { name: '清空搜索输入' });
  const submit = page.getByRole('button', { name: '搜索', exact: true });
  await expectComfortableTarget(clear, 44);
  await expectComfortableTarget(submit, 44);
  await expectComfortableTarget(page.getByRole('button', { name: '高级检索' }), 44);
  await expectComfortableTarget(page.getByRole('button', { name: /^筛选（/ }), 44);
  await expectComfortableTarget(page.getByRole('combobox', { name: '检索数据库' }), 44);

  const card = page
    .locator('[data-slot="article-list-card"]')
    .filter({ hasText: 'Graph Evidence' });
  const title = card.locator('[data-slot="article-list-title"]');
  const titleBox = await title.boundingBox();
  const badgeBox = await card.getByText('开放获取', { exact: true }).boundingBox();
  expect(badgeBox?.y ?? 0).toBeGreaterThanOrEqual((titleBox?.y ?? 0) + (titleBox?.height ?? 0));
  await expect(title).toHaveCSS('text-wrap-style', 'auto');
  await captureUi(page, { path: '../../../output/ui/polish-search-mobile.png', fullPage: true });

  const details = page.getByRole('button', { name: /^查看文章详情：/ });
  await expectComfortableTarget(details, 44);
  await expect(card.locator('[data-slot="card-footer"]')).toHaveCount(0);
  await title.click();
  const dialog = page.getByRole('dialog', { name: /Graph Evidence/ });
  await expect(dialog).toHaveAttribute('data-motion-placement', 'right');
  await expectSheetClose(dialog);
  const articleActions = dialog.getByRole('group', { name: '文章操作' });
  await expect(articleActions.getByRole('link', { name: '查看摘要页' })).toBeVisible();
  await expect(articleActions.getByRole('link', { name: '获取全文' })).toBeVisible();
  await expect(articleActions.getByRole('button', { name: '复制信息' })).toBeVisible();
  const footer = dialog.getByRole('group', { name: '连续阅读' });
  await expect(footer.getByRole('button', { name: '收藏', exact: true })).toBeVisible();
  await expect(articleActions.getByRole('link', { name: '查看关系图' })).toBeVisible();
  const actionControls = articleActions.locator('button, a');
  await expect(actionControls).toHaveCount(4);
  for (const control of await actionControls.all()) {
    await expectComfortableTarget(control, 44);
    await expect.poll(() => control.innerText()).toBe('');
  }
  await captureUi(page, {
    path: '../../../output/ui/article-dialog-mobile.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await articleActions.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await captureUi(page, {
    path: '../../../output/ui/article-dialog-narrow.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  await expect(details).toBeFocused();
  for (const key of ['Enter', 'Space']) {
    await details.press(key);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toBeFocused();
  }

  await page.setViewportSize({ width: 1280, height: 900 });
  await expectComfortableTarget(clear, 40);
  await submit.hover();
  await page.mouse.down();
  await expect.poll(() => readRenderedScale(submit)).toBeLessThan(0.99);
  expect(await readRenderedScale(submit)).toBeGreaterThanOrEqual(0.9);
  await captureUi(page, { path: '../../../output/ui/polish-press-desktop.png', fullPage: true });
  await page.mouse.up();
  await expect.poll(() => readRenderedScale(submit)).toBe(1);
  await clear.hover();
  await page.mouse.down();
  await page.waitForTimeout(200);
  expect(await readRenderedScale(clear)).toBe(1);
  await expect(clear).not.toHaveAttribute('static');
  await page.mouse.up();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('');
  await expect(page).toHaveURL('/');
  await submit.hover();
  await page.mouse.down();
  await expect(submit).toHaveCSS('scale', 'none');
  await page.mouse.move(1, 1);
  await page.mouse.up();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(await page.locator('body').evaluate((element) => element.scrollWidth <= innerWidth)).toBe(
    true,
  );
}

/**
 * Verify favorite state changes preserve control geometry and provide readable, semantic feedback.
 *
 * @param fixtures - Playwright page fixture.
 */
async function interfacePolishFavoriteTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveInterfacePolishApi);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?q=graph');
  await page.getByRole('button', { name: /^查看文章详情：/ }).click();
  const trigger = page.getByRole('button', { name: '收藏', exact: true });
  await expect(trigger).toBeVisible();
  await expect(trigger.getByText('收藏', { exact: true })).toBeVisible();
  await expect
    .poll(() => page.getByRole('link', { name: '查看摘要页' }).innerText())
    .toMatch(/摘要页/);
  await expect(
    page.getByRole('region', { name: '阅读台' }).getByRole('article', { name: /Graph Evidence/ }),
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const initialWidth = (await trigger.boundingBox())?.width ?? 0;
  await trigger.click();
  const folder = page.getByRole('button', { name: /^Tracking/ });
  await folder.click();
  const selectedTrigger = page.getByRole('button', { name: '已收藏', exact: true });
  await expect(selectedTrigger).toBeVisible();
  await expect.poll(async () => (await selectedTrigger.boundingBox())?.width).toBe(initialWidth);
  await expect(folder).toHaveAttribute('aria-pressed', 'true');
  await expectComfortableTarget(folder, 40);
  expect(
    await selectedTrigger.locator('svg').evaluate((element) => {
      const style = getComputedStyle(element);
      return style.fill === style.color;
    }),
  ).toBe(true);
  await expect(page.getByRole('link', { name: '查看摘要页' })).toBeVisible();
  await captureUi(page, {
    path: '../../../output/ui/polish-favorite-light.png',
    fullPage: true,
    animations: 'disabled',
  });
  await expectReadableControlText(selectedTrigger);
  await expectReadableControlText(folder);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/dark/);
  await captureUi(page, {
    path: '../../../output/ui/polish-favorite-dark.png',
    fullPage: true,
    animations: 'disabled',
  });
  await expectReadableControlText(selectedTrigger);
  await expectReadableControlText(folder);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-slot="popover-content"]')).toHaveCount(0);
  await expect(selectedTrigger).toBeFocused();
}

/**
 * Verify the server document opts out of extension theming before any client script can run.
 *
 * @param fixtures - Playwright browser and configured application URL.
 */
async function nativeThemeDocumentTest({
  browser,
  baseURL,
}: {
  browser: Browser;
  baseURL?: string;
}): Promise<void> {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto('/login');
    await expect(page.locator('head meta[name="darkreader-lock"]')).toHaveCount(1);
  } finally {
    await context.close();
  }
}

/**
 * Serve enough filters, folders, and journals to exercise independent sidebar scrolling.
 *
 * @param route - Intercepted fixture API request.
 */
async function serveLongSidebarApi(route: Route): Promise<void> {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname === '/api/meta/areas') {
    await fulfillJson(
      route,
      Array.from(Array<number>(24).keys(), (index) => ({
        value: `field_${index + 1}`,
        count: index + 1,
      })),
    );
    return;
  }
  if (pathname === '/api/favorites/folders') {
    await fulfillJson(
      route,
      Array.from({ length: 24 }, (_, index) => ({
        id: index + 4,
        name: `Folder ${index + 1}`,
        is_tracking: index === 0,
        article_count: 1,
        created_at: 1,
      })),
    );
    return;
  }
  if (pathname === '/api/weekly-updates/summary') {
    await fulfillJson(route, {
      generated_at: '2026-07-17T09:00:00Z',
      window_start: '2026-07-10T00:00:00Z',
      window_end: '2026-07-17T23:59:59Z',
      databases: [
        {
          db_name: 'fixture.sqlite',
          run_id: 'weekly-fixture-run',
          generated_at: '2026-07-17T09:00:00Z',
          new_article_count: 48,
          journals: Array.from({ length: 24 }, (_, index) => ({
            journal_id: hashedId(index + 1),
            journal_title: `Journal ${index + 1}`,
            new_article_count: 2,
          })),
        },
      ],
    });
    return;
  }
  await serveTrackingApi(route);
}

/** Keep outer focus rings and trailing counts inside the sidebar scroll viewport. */
async function expectSidebarScrollClearance(list: Locator): Promise<void> {
  const clearance = await list.evaluate((listElement) => {
    const element = listElement as HTMLElement;
    const isListOffsetParent = (child: HTMLElement) => child.offsetParent === element;
    const innerLeft = element.offsetLeft + element.clientLeft;
    const children = Array.from(element.children)
      .filter((child): child is HTMLElement => child instanceof HTMLElement)
      .filter((child) => child.offsetWidth > 0 && child.offsetHeight > 0)
      .map((child) => {
        const start = isListOffsetParent(child)
          ? child.offsetLeft - element.clientLeft
          : child.offsetLeft - innerLeft;
        return { left: start, right: element.clientWidth - start - child.offsetWidth };
      });
    return {
      childCount: children.length,
      left: Math.min(...children.map((child) => child.left)),
      right: Math.min(...children.map((child) => child.right)),
      hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
    };
  });
  expect(clearance.childCount).toBeGreaterThan(0);
  expect(clearance.left, 'leave room for the outer 3px focus ring').toBeGreaterThanOrEqual(3);
  expect(clearance.right, 'keep counts and actions away from the scrollbar').toBeGreaterThanOrEqual(
    8,
  );
  expect(clearance.hasHorizontalOverflow).toBe(false);
}

/**
 * Keep navigation and results stationary while a long filter or picker list scrolls on its own.
 *
 * @param page - Production workspace page backed by local API fixtures.
 * @param href - Workspace URL.
 * @param openLabel - Accessible name pattern of the pill that opens the list panel.
 * @param listSelector - Data-slot selector of the scrollable list.
 * @param lastLabel - Last list entry expected after scrolling to the bottom.
 */
async function independentListScrollTest(
  page: Page,
  href: string,
  openLabel: RegExp,
  listSelector: string,
  lastLabel: string,
): Promise<void> {
  await page.route('**/api/**', serveLongSidebarApi);
  await page.emulateMedia({ colorScheme: 'light' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(href);
    const results = page.locator('#results-scroll-container');
    const resultsScroll = await results.evaluate((element) => element.scrollTop);
    const navigation = page.locator('nav[aria-label="页面导航"]:visible');
    await expect(navigation.getByRole('link')).toHaveText([
      '检索',
      '雷达',
      '收藏',
      '周报',
      '征稿',
      '关系',
    ]);
    const navigationBefore = await navigation.boundingBox();
    if (width < 640 && href === '/') await page.getByRole('button', { name: /^筛选（/ }).click();
    await page.getByRole('combobox', { name: openLabel }).click();
    const list = page.locator(`${listSelector}:visible`);
    const lastEntry = list.getByText(lastLabel, { exact: true });
    await expect(lastEntry).toBeAttached();
    await expectSidebarScrollClearance(list);
    await list.hover();
    await page.mouse.wheel(0, 3000);
    await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await expect(lastEntry).toBeInViewport();
    await expect(navigation).toBeInViewport();
    const navigationAfter = await navigation.boundingBox();
    expect(Math.abs(navigationAfter!.y - navigationBefore!.y)).toBeLessThanOrEqual(1);
    expect(await results.evaluate((element) => element.scrollTop)).toBe(resultsScroll);
    await page.screenshot({ path: test.info().outputPath(`list-${width}.png`) });
    await page.keyboard.press('Escape');
  }
}

for (const [workspace, href, openLabel, listSelector, lastLabel] of [
  ['search areas', '/', /^领域/, '[data-slot="area-options"]', 'field_24'],
  ['weekly journals', '/?view=weekly-updates', /^期刊/, '[data-slot="select-list"]', 'Journal 24'],
] as const) {
  test(`keeps navigation fixed while the ${workspace} list scrolls`, async ({ page }) => {
    await independentListScrollTest(page, href, openLabel, listSelector, lastLabel);
  });
}

/** Keep page navigation and the list header fixed while many folder tabs scroll horizontally. */
test('scrolls many favorite folder tabs horizontally without moving the page', async ({ page }) => {
  await page.route('**/api/**', serveLongSidebarApi);
  await page.emulateMedia({ colorScheme: 'light' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/?view=favorites');
    const tabs = page.getByRole('group', { name: '收藏夹' }).locator('[data-slot="scroll-fade"]');
    const lastTab = tabs.getByRole('button', { name: 'Folder 24', exact: true });
    await expect(lastTab).toBeAttached();
    const heading = page.getByRole('heading', { name: '我的收藏' });
    const headingBefore = await heading.boundingBox();
    expect(await tabs.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    await tabs.evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
    await expect(lastTab).toBeInViewport();
    await lastTab.click();
    await expect(lastTab).toHaveAttribute('aria-pressed', 'true');
    const headingAfter = await heading.boundingBox();
    expect(Math.abs(headingAfter!.y - headingBefore!.y)).toBeLessThanOrEqual(1);
    await expect(page.locator('nav[aria-label="页面导航"]:visible')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({ path: test.info().outputPath(`folder-tabs-${width}.png`) });
  }
});

/** Serve distinct rating groups and their filtered article membership for browser interactions. */
async function serveJournalRatingApi(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/meta/databases') {
    await fulfillJson(route, ['fixture.sqlite', 'ccf.sqlite']);
    return;
  }
  if (url.pathname === '/api/meta/ratings') {
    await fulfillJson(
      route,
      url.searchParams.get('db') === 'ccf.sqlite'
        ? { utd_rating: [], abs_rating: [], fms_rating: [], fmscn_rating: [] }
        : {
            utd_rating: [],
            abs_rating: [
              { value: '4', count: 1 },
              { value: '4*', count: 1 },
            ],
            fms_rating: [
              { value: 'A', count: 1 },
              { value: 'B', count: 1 },
            ],
            fmscn_rating: [],
          },
    );
    return;
  }
  if (url.pathname === '/api/articles') {
    const grades = url.searchParams.getAll('abs_rating');
    const fms = url.searchParams.getAll('fms_rating');
    const items = [
      {
        article_id: '9223361829786307201',
        title: 'Rating combination article A',
        grade: '4*',
        fms: 'A',
      },
      {
        article_id: '9223361829786307202',
        title: 'Rating combination article B',
        grade: '4',
        fms: 'B',
      },
    ].filter(
      (article) =>
        (!grades.length || grades.includes(article.grade)) &&
        (!fms.length || fms.includes(article.fms)),
    );
    await fulfillJson(route, {
      items,
      page: { total: null, limit: 50, offset: 0, next_cursor: null, has_more: false },
    });
    return;
  }
  await serveTrackingApi(route);
}

/** Verify desktop and mobile rating dropdowns, single-rating removal and database-change clearing. */
async function journalRatingBrowserTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveJournalRatingApi);
  await page.goto('/');
  const results = page.getByRole('region', { name: '检索结果' });
  const ratingPill = page.getByRole('combobox', { name: /^期刊评级/ });
  const ratingList = page.getByRole('listbox');
  await ratingPill.click();
  await ratingList.getByRole('option', { name: 'ABS 4*', exact: true }).click();
  await ratingList.getByRole('option', { name: 'ABS 4', exact: true }).click();
  await ratingList.getByRole('option', { name: 'FMS A', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(ratingList).toHaveCount(0);
  await expect(ratingPill).toHaveAccessibleName('期刊评级：已选 3 项');
  await expect(results.getByText('Rating combination article A', { exact: true })).toBeVisible();
  await expect(results.getByText('Rating combination article B', { exact: true })).toHaveCount(0);
  await captureUi(page, {
    path: '../../../output/ui/journal-rating-desktop.png',
    fullPage: true,
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /^筛选（/ }).click();
  await ratingPill.click();
  await expect(ratingList.getByRole('option', { name: 'ABS 4*', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await ratingList.getByRole('option', { name: 'FMS A', exact: true }).click();
  await captureUi(page, {
    path: '../../../output/ui/journal-rating-mobile.png',
    animations: 'disabled',
  });
  await page.keyboard.press('Escape');
  await expect(ratingList).toHaveCount(0);
  await expect(results.getByText('Rating combination article B', { exact: true })).toBeVisible();
  await ratingPill.click();
  await ratingList.getByRole('option', { name: 'ABS 4*', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(results.getByText('Rating combination article A', { exact: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: '检索数据库' }).click();
  await page.getByRole('option', { name: 'ccf', exact: true }).click();
  await expect(ratingPill).toHaveAccessibleName('期刊评级');
  await ratingPill.click();
  await expect(page.getByText('当前数据库暂无期刊评级信息。')).toBeVisible();
  expect(new URL(page.url()).searchParams.has('abs_rating')).toBe(false);
  expect(new URL(page.url()).searchParams.has('fms_rating')).toBe(false);
}

test('combines journal ratings across desktop and mobile filters', journalRatingBrowserTest);

/** Verify fresh and cached database switches reset scrolling and keep cards clickable. */
async function databaseSwitchArticleClickTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/meta/databases') {
      await fulfillJson(route, ['fixture.sqlite', 'second.sqlite', 'third.sqlite']);
      return;
    }
    if (url.pathname === '/api/articles') {
      const database = url.searchParams.get('db') ?? 'fixture.sqlite';
      await fulfillJson(route, {
        items: Array.from({ length: 30 }, (_, index) => ({
          article_id: hashedId(2400 + index),
          title: index === 0 ? `Article from ${database}` : `Article ${index} from ${database}`,
          abstract: 'Scrollable database-switch regression article.',
        })),
        page: { total: 30, limit: 50, offset: 0, next_cursor: null, has_more: false },
      });
      return;
    }
    if (url.pathname.endsWith('/access')) {
      await fulfillJson(route, {
        abstract_page: {
          available: true,
          label: '查看摘要页',
          requires_login: false,
          message: null,
        },
        fulltext: { available: false, label: '获取全文', requires_login: false, message: null },
      });
      return;
    }
    if (url.pathname === '/api/favorites/check/batch') {
      await fulfillJson(route, {});
      return;
    }
    await serveTrackingApi(route);
  });
  await page.goto('/');

  const databaseSelect = page.getByRole('combobox', { name: '检索数据库' });
  const scrollContainer = page.locator('#results-scroll-container');
  await expect(databaseSelect).toHaveText('fixture');
  for (const database of ['fixture', 'second', 'third', 'fixture', 'second']) {
    if ((await databaseSelect.textContent()) !== database) {
      await databaseSelect.click();
      await page.getByRole('option', { name: database, exact: true }).click();
    }
    const title = `Article from ${database}.sqlite`;
    const card = page.getByRole('button', { name: articleTriggerName(title) });
    await expect(card).toBeVisible();
    await expect.poll(() => scrollContainer.evaluate((element) => element.scrollTop)).toBe(0);
    await expect(card).toBeInViewport();
    await card.click({ timeout: 5000 });
    const reader = page
      .getByRole('region', { name: '阅读台' })
      .getByRole('article', { name: new RegExp(title) });
    await expect(reader).toBeVisible();
    await expect(reader.getByRole('link', { name: '查看摘要页' })).toHaveAttribute(
      'href',
      new URL(`/api/articles/${hashedId(2400)}/abstract?db=${database}.sqlite`, page.url()).href,
    );
    await expect(card).toHaveAttribute('aria-current', 'true');
    await expect(card).toBeFocused();
    await scrollContainer.evaluate((element) => {
      element.scrollTop = 600;
    });
    await expect.poll(() => scrollContainer.evaluate((element) => element.scrollTop)).toBe(600);
  }
}

test('keeps article cards clickable after database switches', databaseSwitchArticleClickTest);

/** Verify the search and filter header stays pinned directly above scrolling results. */
async function pinnedFilterHeaderTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.goto('/?q=graph&area=Economics');
  const scrollContainer = page.locator('#results-scroll-container');
  const header = page.locator('[data-slot="workspace-list-header"]');
  await expect(
    page.getByRole('button', { name: articleTriggerName('Graph evidence fixture 1') }),
  ).toBeVisible();
  for (const width of [1280, 800, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const headerBefore = await header.boundingBox();
    await scrollContainer.evaluate((element) => {
      element.scrollTop = 400;
    });
    await expect.poll(() => scrollContainer.evaluate((element) => element.scrollTop)).toBe(400);
    const headerAfter = await header.boundingBox();
    const scrollBounds = await scrollContainer.boundingBox();
    expect(Math.abs(headerAfter!.y - headerBefore!.y)).toBeLessThanOrEqual(1);
    expect(Math.round(scrollBounds!.y - (headerAfter!.y + headerAfter!.height))).toBe(0);
    await expect(header.getByRole('combobox', { name: '检索数据库' })).toBeInViewport();
    if (width < 640) await expect(header.getByRole('button', { name: '筛选（1）' })).toBeVisible();
    else await expect(header.getByRole('combobox', { name: /^领域：/ })).toBeAttached();
    await page.screenshot({ path: test.info().outputPath(`pinned-filters-${width}.png`) });
  }
}

test('keeps the filter header pinned above scrolling results', pinnedFilterHeaderTest);

test('keeps radar navigation compact and restores keyboard focus to the menu', async ({ page }) => {
  await page.route('**/api/**', serveTrackingApi);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 320, height: 760 });
  await page.goto('/?view=radar');
  const more = page.getByRole('button', { name: '更多雷达操作' });
  await expect(more).toBeInViewport();
  await more.press('Enter');
  await expect(page.getByRole('menuitem', { name: '期刊周报' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await page.getByRole('radio', { name: '文献推荐' }).press('ArrowRight');
  await expect(page.getByRole('radio', { name: /暂存/ })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('暂存中还没有文献')).toBeVisible();
  await more.press('Enter');
  await page.getByRole('menuitem', { name: '通知与推送' }).click();
  const settings = page.getByRole('dialog');
  await expect(settings).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
});

test('bounds and restores the search split without changing the narrow layout', async ({
  page,
}) => {
  await page.route('**/api/**', serveTrackingApi);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?q=graph');
  const divider = page.getByRole('separator', { name: '调整检索结果宽度' });
  const list = page.locator('[data-slot="workspace-list"]');
  await expect(divider).toBeVisible();
  const width = () => list.evaluate((element) => element.getBoundingClientRect().width);
  const original = await width();
  await divider.press('ArrowLeft');
  await expect.poll(width).toBeLessThan(original - 14);
  const box = await divider.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + 60);
  await page.mouse.down();
  await page.mouse.move(100, 200, { steps: 5 });
  await page.mouse.up();
  await expect.poll(width).toBeCloseTo(729.6, 0);
  await page.reload();
  await expect(divider).toBeVisible();
  await expect.poll(width).toBeCloseTo(729.6, 0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(divider).toHaveCount(0);
  await expect.poll(async () => Math.abs((await width()) - 729.6)).toBeLessThan(1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await divider.press('Enter');
  await expect.poll(width).toBeCloseTo(original, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(divider).toHaveCount(0);
  await expect.poll(width).toBe(390);
});

test('typesets article math within the desktop and phone reader widths', async ({ page }) => {
  const title = 'Rational functions on the projective line from a computational viewpoint';
  await page.route('/api/**', async (route) => {
    if (new URL(route.request().url()).pathname !== '/api/articles') {
      return serveInterfacePolishApi(route);
    }
    await fulfillJson(route, {
      items: [
        {
          article_id: '9223361829786306001',
          journal_title: 'Journal of Symbolic Computation',
          title,
          authors: ['Eslam Badr', 'Elira Shaska', 'Tony Shaska'],
          date: '2027-05',
          abstract:
            'An explicit invariant-theoretic description of the moduli space $\\mathcal{M}_3^1$ of degree-three rational maps on $\\mathbb{P}^1$ is developed. ' +
            'A cubic map $\\phi$ is represented, up to conjugation, by the pair of binary forms $(f, g) \\in V_4 \\oplus V_2$ arising from its Clebsch--Gordan decomposition. ' +
            'Weighted projective invariants $\\xi_0, ..., \\xi_5$ embed $\\mathcal{M}_3^1$ into $\\mathbb{P}^5(2,2,3,3,4,6)$. ' +
            'The absolute invariants are rational functions of the coordinates. ' +
            '$$x_1 + x_2 + x_3 + x_4 + x_5 + x_6 + x_7 + x_8 + x_9 = 1$$',
        },
      ],
      page: { total: 1, limit: 50, offset: 0, next_cursor: null, has_more: false },
    });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/?q=Rational+functions+on+the+projective+line');
  const card = page.getByRole('button', { name: articleTriggerName(title) });
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const excerpt = card.locator('[data-match-excerpt]');
    await expect(excerpt.locator('math').first()).toBeAttached();
    await expect(excerpt.locator('[data-slot="search-highlight"]').first()).toHaveText('rational');
    await expect(excerpt).not.toContainText('moduli space');
    await excerpt.click();
    const reader =
      width === 320 ? page.getByRole('dialog') : page.getByRole('region', { name: '阅读台' });
    const abstract = reader.locator('[data-abstract]');
    await expect(abstract.locator('math')).toHaveCount(8);
    await expect(abstract.locator('.katex-html').first()).toBeVisible();
    const highlights = abstract.locator('[data-slot="search-highlight"]');
    await expect(highlights).toHaveText(['rational', 'projective', 'rational functions']);
    await page.evaluate(() => document.fonts.ready);
    expect(
      await abstract.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(1);
    if (width === 320) {
      await expect(reader.getByRole('button', { name: '关闭', exact: true })).toBeInViewport();
      expect(
        await abstract.locator('.katex-display').evaluate((node) => {
          const wrapper = node.parentElement!;
          return (
            wrapper.scrollWidth > wrapper.clientWidth &&
            getComputedStyle(wrapper).overflowX === 'auto'
          );
        }),
      ).toBe(true);
    }
    await expect(highlights.first()).toBeInViewport();
    await captureUi(page, { path: '../../../output/ui/article-math-' + width + '.png' });
  }
});

test('jumps to a late match and reads across mobile result pages', async ({ page }) => {
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname !== '/api/articles') return serveTrackingApi(route);
    const index = url.searchParams.has('cursor') ? 2 : 1;
    await fulfillJson(route, {
      items: [
        {
          article_id: hashedId(8100 + index),
          journal_id: '9223361829786300001',
          journal_title: 'Journal of Reproducible Literature',
          title: 'Reading sample ' + index,
          authors: ['Browser Fixture'],
          date: '2026-07-15',
          abstract:
            '基于已有研究。' +
            'Background and context. '.repeat(170) +
            '数字化转型。A needle in a long abstract.',
        },
      ],
      page: {
        total: 2,
        limit: 1,
        offset: index - 1,
        next_cursor: index === 1 ? 'second' : null,
        has_more: index === 1,
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?q=基于+数字化+转型+needle');
  const excerpt = page.locator('[data-match-excerpt]').first();
  await expect(excerpt.locator('[data-slot="search-highlight"]')).toHaveText([
    '数字化转型',
    'needle',
  ]);
  await excerpt.click();
  const dialog = page.getByRole('dialog', { name: /Reading sample/ });
  const highlights = dialog.locator('[data-abstract] [data-slot="search-highlight"]');
  await expect(highlights).toHaveText(['数字化转型', 'needle']);
  await expect(highlights.first()).toBeInViewport();
  await dialog.getByRole('button', { name: '下一篇' }).click();
  await expect(dialog).toHaveAccessibleName(/Reading sample 2/);
  await dialog.getByRole('button', { name: '上一篇' }).click();
  await expect(dialog).toHaveAccessibleName(/Reading sample 1/);
});

/** Verify a vertical mouse wheel glides the overflowing one-line filter row sideways. */
async function filterRowWheelScrollTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.setViewportSize({ width: 640, height: 844 });
  await page.goto('/?q=graph&area=Economics%20and%20Information%20Systems&abs_rating=4');
  const row = page.getByRole('group', { name: '筛选条件' }).locator('[data-slot="scroll-fade"]');
  await expect(row.getByRole('combobox', { name: /^领域：/ })).toBeVisible();
  const overflow = await row.evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow, 'the row overflows at this width').toBeGreaterThan(0);
  const box = await row.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  const positions = row.evaluate(
    (element) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = [];
        const startedAt = performance.now();
        const sample = () => {
          seen.push(Math.round(element.scrollLeft));
          if (performance.now() - startedAt < 500) requestAnimationFrame(sample);
          else resolve(seen);
        };
        requestAnimationFrame(sample);
      }),
  );
  await page.mouse.wheel(0, 240);
  const distinctPositions = new Set(await positions);
  expect(distinctPositions.size, 'the row glides through intermediate offsets').toBeGreaterThan(3);
  await expect.poll(() => row.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
}

test('scrolls the filter row sideways with a vertical wheel', filterRowWheelScrollTest);

/**
 * Verify long filter lists scroll with real wheel and touch input and dismiss without a close button.
 *
 * @param fixtures - Playwright page fixture.
 */
async function mobileSidebarScrollTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveLongSidebarApi);
  await page.setViewportSize({ width: 616, height: 751 });
  await page.goto('/?q=graph');
  await page.getByRole('button', { name: /^筛选（/ }).click();
  const trigger = page.getByRole('combobox', { name: '领域', exact: true });
  await trigger.click();
  const drawer = page.getByRole('dialog', { name: '领域' });
  const scrollContainer = drawer.locator('[data-slot="area-options"]');
  const lastSection = drawer.getByText('field_24', { exact: true });
  await expect(lastSection).toBeAttached();
  await expect(lastSection).not.toBeInViewport();
  await captureUi(page, {
    path: '../../../output/ui/mobile-sidebar-top.png',
    animations: 'disabled',
  });

  const listBox = await scrollContainer.boundingBox();
  const listCenterX = listBox!.x + listBox!.width / 2;
  await page.mouse.move(listCenterX, listBox!.y + listBox!.height / 2);
  await page.mouse.wheel(0, 2000);
  await expect
    .poll(() => scrollContainer.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect(lastSection).toBeInViewport();
  await expect(drawer.getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
  await captureUi(page, {
    path: '../../../output/ui/mobile-sidebar-bottom.png',
    animations: 'disabled',
  });

  const touchSession = await page.context().newCDPSession(page);
  try {
    await touchSession.send('Emulation.setTouchEmulationEnabled', {
      enabled: true,
      maxTouchPoints: 1,
    });
    /**
     * Dispatch a trusted touch drag through successive browser frames.
     *
     * @param startY - Starting vertical position in viewport CSS pixels.
     * @param distance - Signed vertical distance traveled by the finger.
     */
    async function swipeSidebar(startY: number, distance: number): Promise<void> {
      await touchSession.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: listCenterX, y: startY }],
      });
      for (let step = 1; step <= 8; step += 1) {
        await touchSession.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: listCenterX, y: startY + (distance * step) / 8 }],
        });
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      await touchSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const initialScrollTop = await scrollContainer.evaluate((element) => element.scrollTop);
    const scrollBox = await scrollContainer.boundingBox();
    const swipeStart = scrollBox!.y + 30;
    const swipeDistance = scrollBox!.height - 60;
    await swipeSidebar(swipeStart, swipeDistance);
    await expect
      .poll(() => scrollContainer.evaluate((element) => element.scrollTop))
      .toBeLessThan(initialScrollTop);
    const upperScrollTop = await scrollContainer.evaluate((element) => element.scrollTop);
    await swipeSidebar(swipeStart + swipeDistance, -swipeDistance);
    await expect
      .poll(() => scrollContainer.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(upperScrollTop);
  } finally {
    await touchSession.detach();
  }

  await page.mouse.click(300, 40);
  await expect(drawer).toHaveCount(0);
  const suggestions = page.getByRole('listbox', { name: '搜索建议' });
  if (await suggestions.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(suggestions).toHaveCount(0);
  }
  await trigger.click();
  await expect(drawer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
}

/**
 * Verify logout and a new login propagate through native storage events in one cookie context.
 *
 * @param fixtures - Browser page and configured application origin.
 */
async function crossTabSessionTest({
  page,
  baseURL,
}: {
  page: Page;
  baseURL?: string;
}): Promise<void> {
  if (!baseURL) {
    throw new Error('The browser fixture requires an application base URL');
  }
  const context = page.context();
  await context.addCookies([{ name: 'litradar_review_session', value: 'first', url: baseURL }]);
  await context.route('**/api/**', async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/auth/me') {
      const cookie = route.request().headers().cookie ?? '';
      if (cookie.includes('litradar_review_session=second')) {
        await fulfillJson(route, {
          id: 55,
          username: 'browser_second',
          is_admin: false,
          email: null,
          auth_kind: 'local',
          is_oidc_linked: false,
        });
      } else if (cookie.includes('litradar_review_session=first')) {
        await fulfillJson(route, {
          id: 41,
          username: 'browser_user',
          is_admin: false,
          email: null,
          auth_kind: 'local',
          is_oidc_linked: false,
        });
      } else {
        await fulfillJson(route, { detail: 'Authentication required' }, 401);
      }
      return;
    }
    if (pathname === '/api/auth/invite-required') {
      await fulfillJson(route, { required: false, bootstrap_required: false });
      return;
    }
    if (pathname === '/api/auth/logout' || pathname === '/api/auth/login') {
      const isLogin = pathname.endsWith('/login');
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: {
          'Set-Cookie': isLogin
            ? 'litradar_review_session=second; Path=/; HttpOnly'
            : 'litradar_review_session=; Path=/; Max-Age=0; HttpOnly',
        },
        body: JSON.stringify(
          isLogin
            ? {
                expires_at: Date.now() / 1000 + 3600,
                user: {
                  id: 55,
                  username: 'browser_second',
                  is_admin: false,
                  email: null,
                  auth_kind: 'local',
                  is_oidc_linked: false,
                },
              }
            : { ok: true },
        ),
      });
      return;
    }
    await serveTrackingApi(route);
  });
  const secondPage = await context.newPage();
  await page.goto('/');
  await secondPage.goto('/');
  await expect(page.getByRole('button', { name: '打开账号菜单：browser_user' })).toBeVisible();
  await secondPage.getByRole('button', { name: '打开账号菜单：browser_user' }).click();
  await secondPage.getByRole('menuitem', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(secondPage).toHaveURL(/\/login/);
  await secondPage.getByLabel('用户名').fill('browser_second');
  await secondPage.getByLabel('密码', { exact: true }).fill('browser-second-password');
  await secondPage.getByRole('button', { name: '登录', exact: true }).first().click();
  await expect(page.getByRole('button', { name: '打开账号菜单：browser_second' })).toBeVisible();
  await expect(
    secondPage.getByRole('button', { name: '打开账号菜单：browser_second' }),
  ).toBeVisible();
  expect(
    (await context.cookies()).find((cookie) => cookie.name === 'litradar_review_session')?.value,
  ).toBe('second');
  await secondPage.close();
}

/**
 * Serve article access that requires opening the data-source settings center.
 *
 * @param route - Intercepted fixture API request.
 */
async function serveArticleSettingsApi(route: Route): Promise<void> {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname.endsWith('/access')) {
    await fulfillJson(route, {
      abstract_page: {
        available: true,
        label: '查看摘要页',
        requires_login: false,
        message: null,
      },
      fulltext: {
        available: false,
        label: '获取全文',
        requires_login: true,
        message: '需要登录',
      },
    });
    return;
  }
  if (pathname === '/api/cnki/session') {
    await fulfillJson(route, {
      configured: false,
      status: 'empty',
      expires_at: null,
      cookie_names: [],
    });
    return;
  }
  if (pathname === '/api/favorites/check') {
    await fulfillJson(route, []);
    return;
  }
  await serveTrackingApi(route);
}

/**
 * Keep data-source settings usable when opened from the docked article reader.
 *
 * @param fixtures - Playwright page fixture.
 */
async function articleDataSourceSettingsTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveArticleSettingsApi);
  for (const workspace of ['/?q=graph', '/?view=favorites&folder=4', '/?view=weekly-updates']) {
    await page.goto(workspace);
    const articleTrigger = page.getByRole('button', { name: /^查看文章详情：/ }).first();
    await articleTrigger.click();
    const readingDesk = page.getByRole('region', { name: '阅读台' });
    await readingDesk.getByRole('link', { name: '去设置登录' }).click();

    await expect(page).toHaveURL(
      new RegExp(`${workspace.replace('?', '\\?')}&settings=data-sources$`),
    );
    const settingsDialog = page.getByRole('dialog', { name: '设置中心' });
    await expect(settingsDialog.getByText('未配置', { exact: true })).toBeVisible();
    await settingsDialog.getByRole('button', { name: '刷新 CNKI 登录状态' }).click();
    await expect(settingsDialog).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await settingsDialog.getByRole('button', { name: '返回', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${workspace.replace('?', '\\?')}$`));
    await expect(settingsDialog).toHaveCount(0);
  }
}

test('opens usable data-source settings from article details', articleDataSourceSettingsTest);

/**
 * Verify the docked reader toolbar keeps every labelled action on one 56 px row without overflow.
 *
 * @param readingDesk - Reading desk region that holds the toolbar.
 */
async function expectSingleRowToolbar(readingDesk: Locator): Promise<void> {
  const toolbar = readingDesk.locator('[data-slot="article-detail-toolbar"]');
  await expect
    .poll(() =>
      toolbar.evaluate((element) => {
        const controls = [...element.querySelectorAll<HTMLElement>('button, a')].filter(
          (control) => control.offsetParent,
        );
        const centers = controls.map((control) => {
          const box = control.getBoundingClientRect();
          return Math.round(box.top + box.height / 2);
        });
        return {
          height: Math.round(element.getBoundingClientRect().height),
          isOverflowing: element.scrollWidth > element.clientWidth,
          isSingleRow: Math.max(...centers) - Math.min(...centers) <= 2,
          hasTextLabels: controls.every((control) => control.innerText.trim().length > 0),
        };
      }),
    )
    .toEqual({ height: 56, isOverflowing: false, isSingleRow: true, hasTextLabels: true });
}

/**
 * Keep the docked reader toolbar on one labelled row after opening a related article.
 *
 * @param fixtures - Playwright page fixture.
 */
async function relatedArticleToolbarTest({ page }: { page: Page }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.route('**/api/articles/*/related**', (route) =>
    fulfillJson(route, [
      {
        article_id: '9223361829786307301',
        journal_id: hashedId(1),
        title: '债务结构、信贷摩擦与跨境融资——来自中国企业的证据',
        abstract: '跨境融资研究。',
        authors: ['张三'],
        journal_title: '数量经济研究',
        date: '2021-03-12',
      },
    ]),
  );
  await page.goto('/?q=graph');
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  const readingDesk = page.getByRole('region', { name: '阅读台' });
  await readingDesk
    .getByRole('region', { name: '相关文章' })
    .getByRole('button', { name: /债务结构/ })
    .click();
  await expect(readingDesk.getByRole('button', { name: '返回上一篇' })).toBeVisible();
  await expect(readingDesk.getByRole('link', { name: '去设置登录' })).toBeVisible();

  await expectSingleRowToolbar(readingDesk);
}

test(
  'keeps the reader toolbar on one row after opening a related article',
  relatedArticleToolbarTest,
);

/**
 * Serve six related articles for any article, enough rows that every reader scrolls.
 *
 * @param page - Playwright browser page.
 */
async function serveLongRelatedArticles(page: Page): Promise<void> {
  await page.route('**/api/articles/*/related**', (route) =>
    fulfillJson(
      route,
      Array.from({ length: 6 }, (_, index) => ({
        article_id: String(9223361829786307301n + BigInt(index)),
        journal_id: hashedId(1),
        title: `Related reading ${index + 1}`,
        abstract: 'A related abstract that keeps the reader scrolling. '.repeat(4),
        authors: ['张三'],
        journal_title: '数量经济研究',
        date: '2021-03-12',
      })),
    ),
  );
}

/**
 * Read the scroll offset of the nearest scrolling ancestor of an element.
 *
 * @param locator - Element inside the reader.
 * @returns Scroll offset of the reader that holds it.
 */
async function readReaderScrollTop(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const { overflowY } = getComputedStyle(parent);
      if (overflowY === 'auto' || overflowY === 'scroll') return parent.scrollTop;
    }
    return -1;
  });
}

/**
 * Scroll a reader to its related articles, open one, and expect the new article at the very top
 * of the reader. Going back restores the original scroll position and related article focus.
 *
 * @param page - Playwright browser page.
 * @param reader - Docked reading desk or narrow sheet.
 */
async function expectRelatedArticleOpensAtTop(page: Page, reader: Locator): Promise<void> {
  const related = reader.getByRole('region', { name: '相关文章' });
  const target = related.getByRole('button', { name: /Related reading 6/ });
  await expect(target).toBeAttached();
  await target.scrollIntoViewIfNeeded();
  await expect(target).toBeInViewport();
  const originalTop = await readReaderScrollTop(target);
  expect(originalTop).toBeGreaterThan(100);

  await target.click();
  const back = reader.getByRole('button', { name: '返回上一篇' });
  await expect(back).toBeVisible();
  await expect.poll(() => readReaderScrollTop(related)).toBe(0);
  await expect(related.getByRole('button', { name: /Related/ })).toHaveCount(6);
  await page.waitForTimeout(300);
  expect(await readReaderScrollTop(related)).toBe(0);

  await target.scrollIntoViewIfNeeded();
  expect(await readReaderScrollTop(target)).toBeGreaterThan(100);
  await back.click();
  await expect(back).toBeHidden();
  await expect(target).toBeFocused();
  await expect.poll(() => readReaderScrollTop(target)).toBe(originalTop);
}

/**
 * Open related articles at the top of the narrow sheet and of the docked reading desk.
 *
 * @param fixtures - Playwright page fixture.
 */
async function relatedArticleScrollTopTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveArticleSettingsApi);
  await serveLongRelatedArticles(page);

  await page.setViewportSize({ width: 1100, height: 600 });
  await page.goto('/?q=graph');
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  await expectRelatedArticleOpensAtTop(page, page.getByRole('dialog'));

  await page.setViewportSize({ width: 1280, height: 600 });
  await page.goto('/?q=graph');
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  await expectRelatedArticleOpensAtTop(page, page.getByRole('region', { name: '阅读台' }));
}

test('opens related articles at the top of the reader', relatedArticleScrollTopTest);

/**
 * Keep the toolbar on one row when the favorite lookup fails and the compact label is shown.
 *
 * @param fixtures - Playwright page fixture.
 */
async function unknownFavoriteToolbarTest({ page }: { page: Page }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.route('**/api/favorites/check**', (route) =>
    fulfillJson(route, { detail: 'favorites unavailable' }, 500),
  );
  await page.goto('/?q=graph');
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  const readingDesk = page.getByRole('region', { name: '阅读台' });
  const favoriteButton = readingDesk.getByRole('button', { name: '收藏状态未知' });
  await expect(favoriteButton).toBeVisible();
  await expect(favoriteButton).toHaveText('状态未知', { useInnerText: true });
  await expectSingleRowToolbar(readingDesk);
}

test(
  'keeps the reader toolbar on one row when the favorite state is unknown',
  unknownFavoriteToolbarTest,
);

/**
 * Build three related articles whose decimal ids extend the parent id and whose labels extend the
 * parent label, so `关系文章 X.1.2` names the second child of the first child of X.
 *
 * @param parentId - Decimal id of the source article.
 * @returns Related article records.
 */
function relatedRelationArticles(parentId: string) {
  const parentLabel = RELATION_LABELS.get(parentId) ?? parentId;
  return ['1', '2', '3'].map((suffix) => {
    const id = relationChildId(parentId, suffix);
    RELATION_LABELS.set(id, `${parentLabel}.${suffix}`);
    return relationArticle(id);
  });
}

/** Hierarchical display labels of relation-graph fixture articles, keyed by decimal id. */
const RELATION_LABELS = new Map<string, string>();

/** Hashed-size ids of relation-graph children, keyed by parent id and branch suffix. */
const RELATION_CHILD_IDS = new Map<string, string>();

/**
 * Give one related article a stable id of real magnitude, so expanded branches stay 63-bit sized.
 *
 * @param parentId - Decimal id of the source article.
 * @param suffix - Branch number under that article.
 * @returns Decimal child article id.
 */
function relationChildId(parentId: string, suffix: string): string {
  const key = `${parentId}/${suffix}`;
  const existing = RELATION_CHILD_IDS.get(key);
  if (existing) {
    return existing;
  }
  const id = hashedId(5000 + RELATION_CHILD_IDS.size);
  RELATION_CHILD_IDS.set(key, id);
  return id;
}

/**
 * Build a related-article record for the relation-graph test.
 *
 * @param id - Decimal article identifier.
 * @returns Article record titled by its hierarchical label.
 */
function relationArticle(id: string) {
  const label = RELATION_LABELS.get(id) ?? id;
  return {
    article_id: id,
    journal_id: hashedId(1),
    title: `关系文章 ${label}`,
    abstract: `${label} 的摘要。`,
    authors: ['张三'],
    journal_title: '数量经济研究',
    date: '2021-03-12',
  };
}

/**
 * Open the relation graph from an article, grow a branch, read a node, drag a branch while the
 * force layout settles, and use the list view. Marked slow because it waits on several layout
 * settles in one flow.
 *
 * @param fixtures - Playwright page fixture.
 */
async function relationGraphTest({ page }: { page: Page }): Promise<void> {
  test.slow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.route(/\/api\/articles\/[^/?]+(\?.*)?$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '');
    return fulfillJson(route, relationArticle(id));
  });
  await page.route('**/api/articles/*/related**', (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]);
    return fulfillJson(route, relatedRelationArticles(id));
  });

  await page.goto('/?q=graph');
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  await page
    .getByRole('region', { name: '阅读台' })
    .getByRole('link', { name: '查看关系图' })
    .click();
  await expect(page).toHaveURL(/view=relations/);
  await expect(page.getByRole('link', { name: '文献关系图' }).first()).toHaveAttribute(
    'aria-current',
    'page',
  );

  const canvas = page.locator('[data-slot="relation-canvas"]');
  await expect(page.getByRole('button', { name: /^中心文章：/ })).toBeVisible();
  const firstChild = page.getByRole('button', { name: /^相关文章：关系文章 .+\.1$/ });
  await expect(firstChild).toBeVisible();
  await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(3);

  const hoverCard = page.locator('[data-slot="relation-hover-card"]');
  const waitForSteadyNode = (name: RegExp) =>
    expect
      .poll(
        async () => {
          const node = page.getByRole('button', { name });
          const first = await node.boundingBox();
          await page.waitForTimeout(250);
          const second = await node.boundingBox();
          return first && second ? Math.hypot(second.x - first.x, second.y - first.y) : -1;
        },
        { timeout: 15_000 },
      )
      .toBe(0);
  await waitForSteadyNode(/^相关文章：关系文章 .+\.1$/);
  await firstChild.hover();
  await expect(hoverCard).toBeVisible();
  await expect(hoverCard).toContainText(/关系文章 .+\.1/);
  await expect(hoverCard).toContainText('的摘要。');
  await page.mouse.move(0, 0);
  await expect(hoverCard).toHaveCount(0);

  await page.getByRole('button', { name: /^展开相关文章：关系文章 .+\.1$/ }).click();
  await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(6);
  await page.getByRole('button', { name: /^相关文章：关系文章 .+\.1\.2$/ }).click();
  await expect(
    page
      .getByRole('region', { name: '阅读台' })
      .getByRole('heading', { name: /关系文章 .+\.1\.2/ }),
  ).toBeVisible();

  await page.getByRole('button', { name: /^展开相关文章：关系文章 .+\.1\.2$/ }).click();
  await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(9);
  for (const firstLevel of [/^相关文章：关系文章 [^.]+\.1$/, /^相关文章：关系文章 [^.]+\.3$/]) {
    await expect(page.getByRole('button', { name: firstLevel })).toBeInViewport();
  }
  await expect(page.getByRole('button', { name: /^中心文章：/ })).toBeInViewport();

  const branch = /^相关文章：关系文章 [^.]+\.1$/;
  const branchChild = /^相关文章：关系文章 .+\.1\.1$/;
  const readFlowPosition = (name: RegExp) =>
    page
      .getByRole('button', { name })
      .locator('xpath=ancestor::div[contains(@class, "react-flow__node")][1]')
      .evaluate((element) => {
        const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(
          (element as HTMLElement).style.transform,
        );
        return { x: Number(match?.[1]), y: Number(match?.[2]) };
      });
  await waitForSteadyNode(branch);
  const before = {
    branch: await readFlowPosition(branch),
    branchChild: await readFlowPosition(branchChild),
  };
  const branchBox = await page.getByRole('button', { name: branch }).boundingBox();
  expect(branchBox).not.toBeNull();
  await page.mouse.move(branchBox!.x + branchBox!.width / 2, branchBox!.y + 6);
  await expect(hoverCard).toBeVisible();
  await page.mouse.down();
  await expect(hoverCard).toHaveCount(0);
  await page.mouse.move(branchBox!.x + branchBox!.width / 2 + 90, branchBox!.y + 76, {
    steps: 10,
  });
  await page.waitForTimeout(400);
  await expect(hoverCard).toHaveCount(0);
  await page.mouse.up();
  const dropped = await readFlowPosition(branch);
  const offset = { x: dropped.x - before.branch.x, y: dropped.y - before.branch.y };
  expect(Math.hypot(offset.x, offset.y)).toBeGreaterThan(40);
  await expect
    .poll(async () => {
      const child = await readFlowPosition(branchChild);
      return (
        (child.x - before.branchChild.x) * offset.x + (child.y - before.branchChild.y) * offset.y
      );
    })
    .toBeGreaterThan(0);
  await page.waitForTimeout(600);
  expect(await readFlowPosition(branch)).toEqual(dropped);
  await expect(
    page
      .getByRole('region', { name: '阅读台' })
      .getByRole('heading', { name: /关系文章 .+\.1\.2/ }),
  ).toBeVisible();
  await page.getByRole('button', { name: '重新排列' }).click();
  await expect
    .poll(async () => {
      const current = await readFlowPosition(branch);
      return Math.hypot(current.x - dropped.x, current.y - dropped.y);
    })
    .toBeGreaterThan(20);

  await page.getByRole('button', { name: /^收起相关文章：关系文章 .+\.1$/ }).click();
  await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(3);

  await page.getByRole('radio', { name: '三维' }).click();
  const years = page.getByRole('region', { name: '按发表年份分层的三维关系图' });
  await expect(years.locator('[data-relation-year-node]')).toHaveCount(4);
  await years.getByRole('button', { name: /旋转视角/ }).press('ArrowRight');
  await expect(canvas).toHaveCount(0);

  await page.goto('/?view=relations');
  await expect(page).toHaveURL(/article=/);
  await expect(page.getByRole('button', { name: /^中心文章：/ })).toBeVisible();
}

test('explores article relations as an interactive graph', relationGraphTest);

/**
 * Serve relation-graph articles whose related lists branch into three children.
 *
 * @param page - Playwright browser page.
 */
async function serveRelationGraphApi(page: Page): Promise<void> {
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.route(/\/api\/articles\/[^/?]+(\?.*)?$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop() ?? '');
    return fulfillJson(route, relationArticle(id));
  });
  await page.route('**/api/articles/*/related**', (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split('/')[3]);
    return fulfillJson(route, relatedRelationArticles(id));
  });
}

/**
 * Keep docked toolbar labels fixed for a given reader width while access actions load, so the
 * relation action does not switch between its full and short label on every article.
 *
 * @param fixtures - Playwright page fixture.
 */
async function stableToolbarLabelsTest({ page }: { page: Page }): Promise<void> {
  let releaseAccess = () => {};
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/access')) {
      await new Promise<void>((resolve) => {
        releaseAccess = resolve;
      });
    }
    await serveArticleSettingsApi(route);
  });
  for (const { width, label } of [
    { width: 1280, label: '关系' },
    { width: 1920, label: '关系图' },
  ]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?q=graph');
    await page
      .getByRole('button', { name: /^查看文章详情：/ })
      .first()
      .click();
    const readingDesk = page.getByRole('region', { name: '阅读台' });
    const relationAction = readingDesk.getByRole('link', { name: '查看关系图' });
    await expect(readingDesk.getByRole('button', { name: '加载访问' })).toBeVisible();
    await expect.poll(() => relationAction.innerText()).toBe(label);
    releaseAccess();
    await expect(readingDesk.getByRole('link', { name: '去设置登录' })).toBeVisible();
    await expect.poll(() => relationAction.innerText()).toBe(label);
    const toolbar = readingDesk.locator('[data-slot="article-detail-toolbar"]');
    expect(await toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
  }
}

test('keeps docked toolbar labels stable while access actions load', stableToolbarLabelsTest);

test.describe('mobile relation graph', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('exchanges foreground and background styling after a half turn', async ({ page }) => {
    await serveRelationGraphApi(page);
    await page.goto(`/?view=relations&article=${hashedId(7)}&db=fixture`);
    await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(3);
    await page.getByRole('radio', { name: '三维' }).tap();
    const years = page.getByRole('region', { name: '按发表年份分层的三维关系图' });
    const peers = years.getByRole('button', { name: /^相关文章：/ });
    await expect(peers).toHaveCount(3);

    /** Measure the painted dots separately from their fixed touch targets. */
    function readDots() {
      return peers.evaluateAll((buttons) =>
        buttons.map((button) => {
          const dot = getComputedStyle(button.firstElementChild!);
          return { width: parseFloat(dot.width), color: dot.backgroundColor };
        }),
      );
    }

    const before = await readDots();
    const widths = before.map((dot) => dot.width);
    const nearest = widths.indexOf(Math.max(...widths));
    const farthest = widths.indexOf(Math.min(...widths));
    expect(before[nearest].width - before[farthest].width).toBeGreaterThan(6);
    expect(before[nearest].color).not.toBe(before[farthest].color);
    const orbit = years.getByRole('button', { name: /旋转视角/ });
    for (let step = 0; step < 6; step += 1) await orbit.press('Enter');
    const after = await readDots();
    expect(after[farthest].width - after[nearest].width).toBeGreaterThan(6);
    expect(after[nearest].color).not.toBe(before[nearest].color);
    await expect(years.getByRole('button', { name: /^中心文章：/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: '适应窗口' }).tap();
    expect(await readDots()).toEqual(before);
  });

  test('expands branches by touch and opens the mobile article sheet', async ({ page }) => {
    await serveRelationGraphApi(page);
    RELATION_LABELS.set(hashedId(7), 'mobile');
    await page.goto(`/?view=relations&article=${hashedId(7)}&db=fixture`);
    await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(3);

    for (const control of [
      page.getByRole('radio', { name: '网络' }),
      page.getByRole('radio', { name: '三维' }),
      page.getByRole('button', { name: '重新排列' }),
      page.getByRole('button', { name: '适应窗口' }),
    ]) {
      expect((await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(40);
    }

    const toggle = page.getByRole('button', { name: '展开相关文章：关系文章 mobile.1' });
    await expect(toggle).toBeVisible();
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    await page.touchscreen.tap(
      toggleBox!.x + toggleBox!.width + 6,
      toggleBox!.y + toggleBox!.height / 2 - 4,
    );
    await expect(page.getByRole('button', { name: /^相关文章：/ })).toHaveCount(6);

    await page.getByRole('button', { name: /^中心文章：/ }).tap();
    const sheet = page.getByRole('dialog');
    await expect(sheet.getByRole('heading', { name: '关系文章 mobile' })).toBeVisible();
    await expect(sheet.locator('[data-article-detail-variant="dialog"]')).toBeVisible();
    await expect(sheet.locator('[data-slot="article-detail-toolbar"]')).toHaveCount(0);
    await sheet.getByRole('button', { name: '关闭' }).tap();
    await expect(sheet).toHaveCount(0);
  });
});

/** Exercise modal-to-settings navigation with real touch events and normal exit animations. */
async function mobileSettingsNavigationTest(page: Page, workspace: string): Promise<void> {
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.goto(workspace);
  const accountTrigger = page.getByRole('button', { name: '打开账号菜单：browser_user' });
  await accountTrigger.tap();
  await expect(page.getByRole('menu')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  if (workspace === '/?q=graph') {
    const isResultsHitTarget = await page
      .getByTestId('results-state-results')
      .evaluate((results) => {
        const { left, top, width, bottom } = results.getBoundingClientRect();
        const centerY = (Math.max(top, 0) + Math.min(bottom, window.innerHeight)) / 2;
        return results.contains(document.elementFromPoint(left + width / 2, centerY));
      });
    expect(isResultsHitTarget, 'the open menu keeps pointer input away from the page').toBe(false);
  }
  await page.getByRole('menuitem', { name: '打开设置中心' }).tap();
  const settings = page.getByRole('dialog', { name: '设置中心' });
  await expect(settings).toBeVisible();
  await settings.getByRole('tab', { name: '账号与安全', exact: true }).tap();
  await expect(settings.getByRole('region', { name: '账号与安全设置内容' })).toBeVisible();
  await settings.getByRole('button', { name: '返回', exact: true }).tap();
  await expect(settings).toHaveCount(0);
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveCSS('pointer-events', 'none');

  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .tap();
  await page.getByRole('link', { name: '去设置登录' }).tap();
  await expect(settings).toBeVisible();
  await expect(settings.getByText('未配置', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: '刷新 CNKI 登录状态' }).tap();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await settings.getByRole('tab', { name: '常规', exact: true }).tap();
  await expect(settings.getByRole('region', { name: '常规设置内容' })).toBeVisible();
  await settings.getByRole('button', { name: '返回', exact: true }).tap();
  await expect(settings).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveCSS('pointer-events', 'none');
}

test.describe('mobile settings navigation', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  test('opens article abstract and fulltext destinations in a new tab', async ({
    page,
    context,
  }) => {
    await context.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      const action = /^\/api\/articles\/9223361829786306001\/(abstract|fulltext)$/.exec(
        url.pathname,
      );
      if (action) {
        expect(url.searchParams.get('db')).toBe('fixture.sqlite');
        await route.fulfill({
          contentType: 'text/html',
          body: '<h1>Article destination</h1>',
        });
        return;
      }
      await serveInterfacePolishApi(route);
    });
    await page.goto('/?q=graph');
    await page
      .getByRole('button', { name: /^查看文章详情：/ })
      .first()
      .tap();
    const article = page.getByRole('dialog');
    for (const [label, action] of [
      ['查看摘要页', 'abstract'],
      ['获取全文', 'fulltext'],
    ]) {
      const popupPromise = page.waitForEvent('popup');
      await article.getByRole('link', { name: label }).tap();
      const popup = await popupPromise;
      await expect(popup).toHaveURL(
        new RegExp(`/api/articles/9223361829786306001/${action}\\?db=fixture\\.sqlite$`),
      );
      await expect(popup.getByRole('heading', { name: 'Article destination' })).toBeVisible();
      await popup.close();
      await expect(article).toBeVisible();
    }
  });
  for (const workspace of ['/?q=graph', '/?view=favorites&folder=4', '/?view=weekly-updates']) {
    test(`opens settings from the account menu and article details with touch in ${workspace}`, async ({
      page,
    }) => {
      await mobileSettingsNavigationTest(page, workspace);
    });
  }
  test('reopens settings when forward navigation interrupts the exit animation', async ({
    page,
  }) => {
    await page.route('**/api/**', serveArticleSettingsApi);
    await page.goto('/?q=graph');
    await page.getByRole('button', { name: '打开账号菜单：browser_user' }).tap();
    await page.getByRole('menuitem', { name: '打开设置中心' }).tap();
    const settings = page.getByRole('dialog', { name: '设置中心' });
    await expect(settings).toHaveAttribute('data-open', '');
    await settings.evaluate(
      (dialog) =>
        new Promise<void>((resolve) => {
          const observer = new MutationObserver(() => {
            if (!dialog.hasAttribute('data-closed')) return;
            observer.disconnect();
            window.addEventListener('popstate', () => resolve(), { once: true });
            window.history.forward();
          });
          observer.observe(dialog, { attributes: true, attributeFilter: ['data-closed'] });
          window.history.back();
        }),
    );
    await expect(page).toHaveURL(/settings=general/);
    await expect(settings).toHaveAttribute('data-open', '');
    await settings.getByRole('tab', { name: '数据源', exact: true }).tap();
    await expect(settings.getByText('未配置', { exact: true })).toBeVisible();
  });
});

test('synchronizes logout and account changes across browser tabs', crossTabSessionTest);

test(
  'scrolls a long mobile filter list and dismisses without a close button',
  mobileSidebarScrollTest,
);
test('declares native theme ownership before hydration', nativeThemeDocumentTest);
test('shows the local administrator bootstrap boundary', bootstrapBoundaryTest);
test(
  'redirects an authenticated login visit without showing the form',
  authenticatedLoginRedirectTest,
);
test('renders the custom not-found page for an unknown route', customNotFoundTest);
test('completes an authenticated tracking push with local fixtures', fixtureTrackingTest);
test(
  'supports the aggregated settings center across desktop and mobile',
  aggregatedSettingsCenterTest,
);
test('preserves dynamic settings across delivery switches', dynamicSettingsTest);
test('supports the administrator center across desktop and mobile', administratorCenterTest);
test('unfolds a new invite code row without overshooting', inviteRowUnfoldTest);
test('supports three deep-linkable root workspaces', unifiedRootWorkspacesTest);
test('supports accessible navigation and theme selection', userMenuNavigationTest);

/**
 * Serve journal, area, rating, and year options so every search filter panel has choices.
 *
 * @param page - Playwright browser page.
 */
async function serveFilterOptions(page: Page): Promise<void> {
  await page.route('**/api/meta/journals**', (route) =>
    fulfillJson(
      route,
      Array.from({ length: 40 }, (_, index) => ({
        journal_id: hashedId(index + 1),
        title: `Journal of Filters ${index + 1}`,
      })),
    ),
  );
  await page.route('**/api/meta/areas**', (route) =>
    fulfillJson(
      route,
      Array.from({ length: 14 }, (_, index) => ({ value: `area_${index + 1}`, count: index + 1 })),
    ),
  );
  await page.route('**/api/meta/ratings**', (route) =>
    fulfillJson(route, {
      utd_rating: [{ value: 'UTD24', count: 3 }],
      abs_rating: [
        { value: '4', count: 1 },
        { value: '3', count: 2 },
      ],
      fms_rating: [{ value: 'A', count: 1 }],
      fmscn_rating: [],
    }),
  );
  await page.route('**/api/years**', (route) =>
    fulfillJson(route, [{ year: 2024 }, { year: 2025 }, { year: 2026 }]),
  );
}

/**
 * Read whether a control would take the pointer at its center and the background it paints.
 *
 * @param control - Control to probe.
 * @returns Whether the control is the hit target and its computed background color.
 */
async function readPointerTarget(
  control: Locator,
): Promise<{ isHit: boolean; background: string }> {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      isHit: hit !== null && element.contains(hit),
      background: getComputedStyle(element).backgroundColor,
    };
  });
}

/**
 * Keep exactly one highlighted control while a popup is open: the open filter panel or account
 * menu shuts out pointer hover on every other control instead of letting a second one light up.
 * Outside controls are located by CSS because an open modal popup hides them from the
 * accessibility tree.
 *
 * @param fixtures - Playwright page fixture.
 */
async function singlePopupHighlightTest({ page }: { page: Page }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await serveFilterOptions(page);
  await page.goto('/?q=graph');
  const filters = page.locator('fieldset[aria-label="筛选条件"]');
  const pill = (name: string) => filters.locator(`[aria-label^="${name}"]`).first();
  await expect(pill('领域')).toBeVisible();
  const idle = await readPointerTarget(pill('领域'));
  const idleTime = await readPointerTarget(pill('发表时间'));

  for (const [opened, other, otherIdle] of [
    ['期刊评级', '领域', idle],
    ['期刊', '领域', idle],
    ['领域', '发表时间', idleTime],
    ['发表时间', '领域', idle],
  ] as const) {
    const openedPill = opened === '期刊' ? filters.locator('[aria-label="期刊"]') : pill(opened);
    await openedPill.click();
    await expect(openedPill).toHaveAttribute('aria-expanded', 'true');
    const box = await pill(other).boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2, { steps: 4 });
    await expect
      .poll(() => readPointerTarget(pill(other)))
      .toEqual({
        isHit: false,
        background: otherIdle.background,
      });
    await page.keyboard.press('Escape');
    await expect(openedPill).toHaveAttribute('aria-expanded', 'false');
  }

  const weekly = page
    .locator('nav[aria-label="页面导航"]')
    .first()
    .locator('a', { hasText: '周报' });
  const weeklyIdle = await readPointerTarget(weekly);
  await page
    .getByRole('button', { name: /^打开账号菜单：/ })
    .first()
    .click();
  await expect(page.getByRole('menu')).toBeVisible();
  const weeklyBox = await weekly.boundingBox();
  await page.mouse.move(weeklyBox!.x + weeklyBox!.width / 2, weeklyBox!.y + weeklyBox!.height / 2, {
    steps: 4,
  });
  await expect
    .poll(() => readPointerTarget(weekly))
    .toEqual({
      isHit: false,
      background: weeklyIdle.background,
    });
}

test('keeps one highlighted control while a popup is open', singlePopupHighlightTest);

/** Option rows of the open popup list. */
const OPTION_ROWS = '[role="listbox"] [role="option"]';

/** Sliding highlight surfaces of popup lists and of in-page hover groups. */
const HIGHLIGHT_SURFACES = '[data-slot="item-highlight"], [data-slot="trigger-highlight"]';

/** Highlight state of one group of controls in one animation frame. */
type HighlightFrame = {
  /**
   * Highlights shown: painted sliding surfaces, plus row backgrounds when they are counted. Copies
   * marked `data-leaving` are left out: Animate UI hands one surface across a clipping boundary as
   * a clipped copy gliding to the same target, which reads as the same block.
   */
  highlightedRows: number;
  /** Controls whose label text is painted over by a highlight surface. */
  coveredLabels: number;
  /** Whether a painted surface is moving between controls in this frame. */
  isGliding: boolean;
};

/**
 * Sample one group of controls on every animation frame while `drive` runs. Each frame counts the
 * painted highlight surfaces of the group's controls, checks whether one is mid-glide (resting
 * over no control), and hit-tests the middle of every
 * control's label: the surfaces are made hit-testable for that synchronous check only, so a
 * surface painted above a label is the element found there.
 *
 * @param page - Playwright browser page.
 * @param items - CSS selector of the group's controls.
 * @param drive - Pointer, keyboard, or scroll input to sample.
 * @param countRowBackgrounds - Also count controls painting their own background, for popup rows
 * whose resting background is transparent.
 * @param surfaces - CSS selector of the highlight surfaces to look for.
 * @returns Sampled frames.
 */
async function sampleHighlightFrames(
  page: Page,
  items: string,
  drive: () => Promise<void>,
  countRowBackgrounds = true,
  surfaces = HIGHLIGHT_SURFACES,
): Promise<HighlightFrame[]> {
  await page.evaluate(
    ({ items, surfacesSelector, countRowBackgrounds }) => {
      const isPainted = (element: Element) => {
        const style = getComputedStyle(element);
        const alpha = /rgba\([^)]*,\s*([\d.]+)\)$/.exec(style.backgroundColor)?.[1];
        return (
          element.checkVisibility() &&
          Number(style.opacity) > 0.02 &&
          style.backgroundColor !== 'transparent' &&
          (alpha === undefined || Number(alpha) > 0.02)
        );
      };
      const labelPoint = (row: Element) => {
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          if (box.width > 0) return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
        }
        return null;
      };
      const sampler = window as unknown as { highlightFrames: unknown[]; isSampling: boolean };
      sampler.highlightFrames = [];
      sampler.isSampling = true;
      const sample = () => {
        const rows = Array.from(document.querySelectorAll(items)).filter((row) =>
          row.checkVisibility(),
        );
        const surfaces = Array.from(document.querySelectorAll<HTMLElement>(surfacesSelector));
        const paintedSurfaces = surfaces.filter(
          (surface) =>
            isPainted(surface) &&
            rows.some(
              (row) =>
                row.contains(surface) ||
                row.parentElement === surface.parentElement ||
                surface.parentElement?.contains(row),
            ),
        );
        for (const surface of surfaces) surface.style.pointerEvents = 'auto';
        const coveredLabels = rows.filter((row) => {
          const point = labelPoint(row);
          const hit = point && document.elementFromPoint(point.x, point.y);
          return hit?.closest(surfacesSelector) != null;
        }).length;
        for (const surface of surfaces) surface.style.pointerEvents = 'none';
        sampler.highlightFrames.push({
          highlightedRows:
            paintedSurfaces.filter((surface) => !surface.hasAttribute('data-leaving')).length +
            (countRowBackgrounds
              ? rows.filter(
                  (row) =>
                    isPainted(row) && !paintedSurfaces.some((surface) => row.contains(surface)),
                ).length
              : 0),
          coveredLabels,
          isGliding: paintedSurfaces.some((surface) => {
            const box = surface.getBoundingClientRect();
            return rows.every((row) => {
              const rowBox = row.getBoundingClientRect();
              return Math.abs(rowBox.top - box.top) > 1 || Math.abs(rowBox.left - box.left) > 1;
            });
          }),
        });
        if (sampler.isSampling) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    { items, surfacesSelector: surfaces, countRowBackgrounds },
  );
  await drive();
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const sampler = window as unknown as { highlightFrames: HighlightFrame[]; isSampling: boolean };
    sampler.isSampling = false;
    return sampler.highlightFrames;
  });
}

/**
 * Expect every sampled frame to show at most one highlight and no covered label, and optionally
 * that the highlight slid between controls at least once.
 *
 * @param frames - Sampled frames.
 * @param context - Input that produced the frames, for failure messages.
 * @param shouldGlide - Whether the input moved the highlight across controls.
 */
function expectSingleUncoveredHighlight(
  frames: HighlightFrame[],
  context: string,
  shouldGlide = false,
): void {
  expect(frames.length, context).toBeGreaterThan(10);
  expect(Math.max(...frames.map((frame) => frame.highlightedRows)), context).toBe(1);
  expect(Math.max(...frames.map((frame) => frame.coveredLabels)), context).toBe(0);
  if (shouldGlide) {
    expect(
      frames.some((frame) => frame.isGliding),
      `${context} glides`,
    ).toBe(true);
  }
}

/**
 * Keep exactly one highlighted row, painted beneath every label, while the pointer sweeps fast
 * through a filter list, while the keyboard steps through it, and while it scrolls: the row left
 * behind must not fade out on its own background while the sliding surface already marks the
 * next row, and the sliding surface must never paint over the text of the rows it crosses.
 *
 * @param fixtures - Playwright page fixture.
 */
async function fastSweepSingleHighlightTest({ page }: { page: Page }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await serveFilterOptions(page);
  await page.goto('/?q=graph');
  const filters = page.locator('fieldset[aria-label="筛选条件"]');
  const rows = page.locator('[role="listbox"] [role="option"]').filter({ visible: true });
  for (const [name, opener] of [
    ['areas', filters.locator('[aria-label^="领域"]').first()],
    ['journals', filters.locator('[aria-label="期刊"]')],
  ] as const) {
    await opener.click();
    await expect(opener).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => rows.nth(6).boundingBox()).not.toBeNull();
    const firstBox = (await rows.first().boundingBox())!;
    const lastBox = (await rows.nth(6).boundingBox())!;
    await page.mouse.move(firstBox.x + 20, firstBox.y + firstBox.height / 2);
    await page.waitForTimeout(300);
    expectSingleUncoveredHighlight(
      await sampleHighlightFrames(page, OPTION_ROWS, () =>
        page.mouse.move(lastBox.x + 20, lastBox.y + lastBox.height / 2, { steps: 6 }),
      ),
      `${name} pointer sweep down`,
      true,
    );
    expectSingleUncoveredHighlight(
      await sampleHighlightFrames(page, OPTION_ROWS, () =>
        page.mouse.move(firstBox.x + 20, firstBox.y + firstBox.height / 2, { steps: 6 }),
      ),
      `${name} pointer sweep up`,
    );
    await page.mouse.move(firstBox.x - 40, firstBox.y - 40);
    expectSingleUncoveredHighlight(
      await sampleHighlightFrames(page, OPTION_ROWS, async () => {
        for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowDown');
      }),
      `${name} keyboard`,
    );
    expectSingleUncoveredHighlight(
      await sampleHighlightFrames(page, OPTION_ROWS, async () => {
        await page.mouse.move(firstBox.x + 20, firstBox.y + firstBox.height / 2);
        for (let step = 0; step < 6; step += 1) {
          await page.mouse.wheel(0, 60);
          await page.waitForTimeout(16);
        }
      }),
      `${name} scroll`,
    );
    await page.keyboard.press('Escape');
    await expect(opener).toHaveAttribute('aria-expanded', 'false');
    await expect(rows).toHaveCount(0);
  }
}

test('keeps one highlighted row during a fast pointer sweep', fastSweepSingleHighlightTest);

/**
 * Sweep the pointer fast across one in-page group of controls and back, expecting one sliding hover
 * surface beneath every label, and no control fading its own background. The sweep path is measured
 * once the controls stop moving, so a group that is still entering (the settings center slides up)
 * is not swept at positions it is about to leave.
 *
 * @param page - Playwright browser page.
 * @param name - Group name for failure messages.
 * @param items - CSS selector of the group's controls.
 * @param surfaces - CSS selector of the group's highlight surfaces.
 */
async function expectSlidingHoverGroup(
  page: Page,
  name: string,
  items: string,
  surfaces = HIGHLIGHT_SURFACES,
): Promise<void> {
  const controls = page.locator(items).filter({ visible: true });
  await expect.poll(() => controls.count(), name).toBeGreaterThan(1);
  const count = await controls.count();
  const first = (await settledBoundingBox(controls.first()))!;
  const last = (await settledBoundingBox(controls.nth(Math.min(count, 6) - 1)))!;
  const transitions = await controls.evaluateAll((elements) =>
    elements.map((element) => getComputedStyle(element).transitionProperty),
  );
  expect(
    transitions.filter((property) => /background-color|\ball\b/.test(property)),
    `${name} transitions`,
  ).toEqual([]);
  await page.mouse.move(1, 1);
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.waitForTimeout(300);
  expectSingleUncoveredHighlight(
    await sampleHighlightFrames(
      page,
      items,
      () => page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 8 }),
      false,
      surfaces,
    ),
    `${name} forward sweep`,
    true,
  );
  expectSingleUncoveredHighlight(
    await sampleHighlightFrames(
      page,
      items,
      () => page.mouse.move(first.x + first.width / 2, first.y + first.height / 2, { steps: 8 }),
      false,
      surfaces,
    ),
    `${name} backward sweep`,
    true,
  );
  await page.mouse.move(1, 1);
}

/**
 * Move from a light filter pill onto the dark database pill and check, frame by frame, that no
 * sliding surface ever reaches the database pill, which paints its own dark hover instead.
 *
 * @param page - Playwright browser page showing the search filters.
 */
async function expectDarkDatabasePillOutsideSlide(page: Page): Promise<void> {
  const databasePill = page.getByRole('combobox', { name: '检索数据库' });
  const lightPill = page
    .locator('fieldset[aria-label="筛选条件"] [data-sidebar="menu-button"]')
    .filter({ visible: true })
    .first();
  const from = (await lightPill.boundingBox())!;
  const to = (await databasePill.boundingBox())!;
  await page.mouse.move(1, 1);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.waitForTimeout(300);
  await page.evaluate(
    ({ surfaces, target }) => {
      const sampler = window as unknown as { databaseOverlaps: number; isSampling: boolean };
      sampler.databaseOverlaps = 0;
      sampler.isSampling = true;
      const sample = () => {
        for (const surface of document.querySelectorAll<HTMLElement>(surfaces)) {
          const box = surface.getBoundingClientRect();
          const overlap =
            Math.min(box.right, target.x + target.width) - Math.max(box.left, target.x);
          const isPainted =
            surface.checkVisibility() && Number(getComputedStyle(surface).opacity) > 0.02;
          if (isPainted && box.width > 0 && overlap > target.width / 2)
            sampler.databaseOverlaps += 1;
        }
        if (sampler.isSampling) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    },
    { surfaces: HIGHLIGHT_SURFACES, target: to },
  );
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.waitForTimeout(400);
  const overlaps = await page.evaluate(() => {
    const sampler = window as unknown as { databaseOverlaps: number; isSampling: boolean };
    sampler.isSampling = false;
    return sampler.databaseOverlaps;
  });
  expect(overlaps, 'sliding surface reached the dark database pill').toBe(0);
  await page.mouse.move(1, 1);
}

/**
 * Give every in-page group of sibling controls the sliding hover highlight of the popup lists.
 * Marked slow because it sweeps a dozen groups across several pages, about 25s on CI runners.
 *
 * @param fixtures - Playwright page fixture.
 */
async function slidingHoverGroupsTest({ page }: { page: Page }): Promise<void> {
  test.slow();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await serveFilterOptions(page);
  await page.goto('/?q=graph');
  await expect(page.locator('fieldset[aria-label="筛选条件"] [aria-label^="领域"]')).toBeVisible();
  await expectSlidingHoverGroup(
    page,
    'filter pills',
    'fieldset[aria-label="筛选条件"] [data-sidebar="menu-button"]',
  );
  await expectDarkDatabasePillOutsideSlide(page);
  await expectSlidingHoverGroup(
    page,
    'rail navigation',
    'nav[aria-label="页面导航"] [data-sidebar="menu-button"]',
  );
  await expectSlidingHoverGroup(
    page,
    'article actions',
    'fieldset[aria-label="文章操作"] [data-sidebar="menu-button"]',
  );

  await page.locator('fieldset[aria-label="筛选条件"] [aria-label^="发表时间"]').click();
  await expectSlidingHoverGroup(page, 'time presets', '[data-slot="radio-group-card"]');
  await page.keyboard.press('Escape');

  await page
    .getByRole('button', { name: /^打开账号菜单：/ })
    .first()
    .click();
  await expectSlidingHoverGroup(page, 'account menu', '[role="menu"] [role="menuitem"]');
  await expectSlidingHoverGroup(page, 'theme choices', '[role="menu"] [role="menuitemradio"]');
  await page.keyboard.press('Escape');

  await page.evaluate(() =>
    window.localStorage.setItem(
      'litradar:v1:search_history',
      JSON.stringify(['graph first', 'graph second', 'graph third']),
    ),
  );
  const input = page.getByRole('combobox', { name: '搜索文章' });
  await input.click();
  await expect(page.getByRole('group', { name: '最近搜索' })).toBeVisible();
  const suggestions = '[role="listbox"][aria-label="搜索建议"] [role="option"]';
  await expectSlidingHoverGroup(
    page,
    'search suggestions',
    suggestions,
    '[data-slot="motion-highlight"]',
  );
  await page.mouse.move(1, 1);
  await input.focus();
  expectSingleUncoveredHighlight(
    await sampleHighlightFrames(
      page,
      suggestions,
      async () => {
        for (let step = 0; step < 4; step += 1) await page.keyboard.press('ArrowDown');
      },
      true,
      '[data-slot="motion-highlight"]',
    ),
    'search suggestions keyboard',
    true,
  );
  await page.keyboard.press('Escape');

  await page.goto('/?q=graph&settings=general');
  await expectSlidingHoverGroup(page, 'settings sections', '[role="tablist"] [role="tab"]');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/api/**', serveLongSidebarApi);
  await page.goto('/?view=favorites&folder=4');
  await expectSlidingHoverGroup(
    page,
    'favorite folder tabs',
    'button[data-motion-folder-key][data-sidebar="menu-button"]',
  );
  await expectSlidingHoverGroup(
    page,
    'favorite folder toolbar',
    'button[data-sidebar="menu-button"]:is([aria-label="导出收藏夹"], [aria-label^="管理收藏夹 "])',
  );

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00Z'));
  await page.route('**/api/**', serveCfpApi);
  await page.goto('/?view=cfp-tracking');
  await expectSlidingHoverGroup(
    page,
    'CFP journal list',
    '[data-slot="cfp-journal-groups"] [data-sidebar="menu-button"]',
  );
}

test('slides one hover highlight across in-page control groups', slidingHoverGroupsTest);

/**
 * Keep an open filter pill's hover surface out of the scroll-fade observer: when the selection
 * summary changes the pill's width while its panel is open, no ResizeObserver loop is reported.
 *
 * @param fixtures - Playwright page fixture.
 */
async function openPillResizeTest({ page }: { page: Page }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveArticleSettingsApi);
  await serveFilterOptions(page);
  await page.addInitScript(() => {
    const errors: string[] = [];
    (window as unknown as { pageErrors: string[] }).pageErrors = errors;
    window.addEventListener('error', (event) => errors.push(event.message));
  });
  await page.goto('/?q=graph');
  const journalPill = page.locator('fieldset[aria-label="筛选条件"] [aria-label="期刊"]');
  await journalPill.click();
  await expect(journalPill).toHaveAttribute('aria-expanded', 'true');
  const rows = page.locator('[role="listbox"] [role="option"]');
  await rows.nth(0).click();
  await expect(
    page.locator('fieldset[aria-label="筛选条件"] [aria-label^="期刊："]'),
  ).toBeVisible();
  await rows.nth(1).click();
  await page.waitForTimeout(400);
  expect(
    await page.evaluate(() => (window as unknown as { pageErrors: string[] }).pageErrors),
  ).toEqual([]);
}

test('resizes an open filter pill without resize observer loops', openPillResizeTest);

/**
 * Read the rendered width of an element.
 *
 * @param locator - Element to measure.
 * @returns Rendered width in CSS pixels.
 */
async function readRenderedWidth(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!.width;
}

/**
 * Slide details in below the dock breakpoint at the width of the docked side panel they stand in
 * for, both beside article lists and beside the CFP directory, and keep full-width phone sheets.
 *
 * @param fixtures - Playwright page fixture.
 */
async function readerSheetWidthTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?q=graph');
  const desk = page.getByRole('region', { name: '阅读台' });
  await expect(desk).toBeVisible();
  const articleDeskWidth = await readRenderedWidth(desk);

  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(desk).toBeHidden();
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  const articleSheet = page.getByRole('dialog');
  await expect(articleSheet).toHaveAttribute('data-motion-placement', 'right');
  expect(Math.abs((await readRenderedWidth(articleSheet)) - articleDeskWidth)).toBeLessThanOrEqual(
    1,
  );
  await page.keyboard.press('Escape');
  await expect(articleSheet).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  await expect(articleSheet).toHaveAttribute('data-motion-placement', 'right');
  expect(Math.abs((await readRenderedWidth(articleSheet)) - 390)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(articleSheet).toBeHidden();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00Z'));
  await page.route('**/api/**', serveCfpApi);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?view=cfp-tracking&cfp_journal=issn-1949-3045');
  await expect(desk).toBeVisible();
  const cfpDeskWidth = await readRenderedWidth(desk);
  expect(cfpDeskWidth).toBeGreaterThan(articleDeskWidth);

  await page.setViewportSize({ width: 1100, height: 800 });
  await expect(desk).toBeHidden();
  await page
    .getByRole('region', { name: '征稿期刊', exact: true })
    .getByRole('button', { name: /IEEE Transactions on Affective Computing/ })
    .click();
  const cfpSheet = page.getByRole('dialog', { name: 'IEEE Transactions on Affective Computing' });
  await expect(cfpSheet).toHaveAttribute('data-motion-placement', 'right');
  expect(Math.abs((await readRenderedWidth(cfpSheet)) - cfpDeskWidth)).toBeLessThanOrEqual(1);
}

test('slides narrow-window details in at the docked panel width', readerSheetWidthTest);

/**
 * Send every database-scoped request of a first search-page visit once, with the database the
 * server offers, instead of first using the built-in default and aborting it a moment later.
 *
 * @param fixtures - Playwright page fixture.
 */
async function firstLoadDatabaseRequestsTest({ page }: { page: Page }): Promise<void> {
  const databaseRequests: string[] = [];
  const failedRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/') && url.searchParams.has('db')) {
      databaseRequests.push(`${url.pathname}?db=${url.searchParams.get('db')}`);
    }
  });
  page.on('requestfailed', (request) => failedRequests.push(request.url()));
  await page.route('**/api/**', serveArticleSettingsApi);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?q=graph');
  await expect(page.getByRole('region', { name: '阅读台' }).getByRole('article')).toBeVisible();
  await expect(page.locator('fieldset[aria-label="筛选条件"] [aria-label^="领域"]')).toBeVisible();
  await page.waitForLoadState('networkidle');

  expect(databaseRequests.length).toBeGreaterThan(0);
  expect(databaseRequests.filter((request) => !request.endsWith('db=fixture.sqlite'))).toEqual([]);
  expect(new Set(databaseRequests).size).toBe(databaseRequests.length);
  expect(failedRequests).toEqual([]);
}

test(
  'sends first-load database requests once with the offered database',
  firstLoadDatabaseRequestsTest,
);

/**
 * Report whether the highlight surface marking an item covers the item's highlight container.
 *
 * @param item - Highlighted item.
 * @returns Whether the surface exists, has a size, and matches its container.
 */
async function hasFullHighlightSurface(item: Locator): Promise<boolean> {
  return item.evaluate((element) => {
    const container = element.closest('[data-slot="motion-highlight-item-container"]');
    const surface = container?.querySelector('[data-slot="motion-highlight"]');
    if (!container || !surface) return false;
    const outer = container.getBoundingClientRect();
    const inner = surface.getBoundingClientRect();
    return (
      inner.width > 0 &&
      Math.abs(inner.width - outer.width) <= 1 &&
      Math.abs(inner.height - outer.height) <= 1
    );
  });
}

/**
 * Paint the selected favorite folder tab and the current rail item on a surface of their own
 * size, so the selected folder's light name stays readable on its dark pill.
 *
 * @param fixtures - Playwright page fixture.
 */
async function selectedHighlightSurfaceTest({ page }: { page: Page }): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.route('**/api/**', serveLongSidebarApi);
  await page.goto('/?view=favorites&folder=4');
  const activeFolder = page.locator('[data-motion-folder-key="4"]');
  await expect(activeFolder).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => hasFullHighlightSurface(activeFolder)).toBe(true);
  const currentRailItem = page
    .getByRole('navigation', { name: '页面导航' })
    .first()
    .locator('[aria-current="page"]');
  await expect.poll(() => hasFullHighlightSurface(currentRailItem)).toBe(true);
}

test('paints selected folder and navigation highlights at full size', selectedHighlightSurfaceTest);
test('polishes search targets and restrained control feedback', interfacePolishControlsTest);
test('keeps the search suggestion keyboard contract', searchSuggestionKeyboardTest);
test('polishes stable and semantic favorite feedback', interfacePolishFavoriteTest);

/**
 * Measure an element once its entrance motion has stopped moving it.
 *
 * @param locator - Element whose resting geometry is needed.
 * @returns Bounding box observed unchanged across two consecutive animation frames.
 */
async function settledBoundingBox(
  locator: Locator,
): Promise<Awaited<ReturnType<Locator['boundingBox']>>> {
  let previousBox = await locator.boundingBox();
  await expect
    .poll(async () => {
      await locator.page().evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      const currentBox = await locator.boundingBox();
      const isStable = JSON.stringify(currentBox) === JSON.stringify(previousBox);
      previousBox = currentBox;
      return isStable;
    })
    .toBe(true);
  return previousBox;
}

/** Verify color feedback without moving controls or changing category selection. */
async function themeInteractionFeedbackTest({ page }: { page: Page }): Promise<void> {
  await page.route('**/api/**', serveTrackingApi);
  await page.setViewportSize({ width: 1280, height: 900 });

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('/?q=graph&settings=tracking');
    const dialog = page.getByRole('dialog', { name: '设置中心' });
    await expect(dialog).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const navigation = page.getByRole('tablist', { name: '设置分类' });
    const inactiveCategory = navigation.getByRole('tab', { name: '数据源' });
    const currentCategory = navigation.getByRole('tab', { name: '文献追踪' });
    const hoverSurface = navigation.locator('[data-slot="trigger-highlight"]:not([data-leaving])');
    const initialBox = await settledBoundingBox(inactiveCategory);
    await inactiveCategory.hover();
    await expect(hoverSurface).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(237, 237, 238)' : 'rgb(30, 30, 30)',
    );
    expect(await hoverSurface.boundingBox()).toEqual(await inactiveCategory.boundingBox());
    await expect(currentCategory).toHaveAttribute('aria-selected', 'true');
    expect(await inactiveCategory.boundingBox()).toEqual(initialBox);
    await page.mouse.down();
    await expect(hoverSurface).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(228, 228, 230)' : 'rgb(38, 38, 38)',
    );
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await expect(currentCategory).toHaveAttribute('aria-selected', 'true');

    const modelInput = page.locator('#ai-model');
    await modelInput.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    const inputBox = await modelInput.boundingBox();
    const inputColor = await modelInput.evaluate(
      (element) => getComputedStyle(element).backgroundColor,
    );
    await modelInput.hover();
    await expect(modelInput).not.toHaveCSS('background-color', inputColor);
    expect(await modelInput.boundingBox()).toEqual(inputBox);
    const restingShadow = await modelInput.evaluate(
      (element) => getComputedStyle(element).boxShadow,
    );
    await modelInput.focus();
    await expect(modelInput).toBeFocused();
    await expect(modelInput).not.toHaveCSS('box-shadow', restingShadow);
    await expect(modelInput).toHaveCSS('box-shadow', /0px 0px 0px 3px/);

    const endpoint = page.locator('#ai-base-url');
    await endpoint.hover();
    await expect(endpoint).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(237, 237, 238)' : 'rgb(30, 30, 30)',
    );
    await endpoint.click({ delay: 50 });
    const option = page.getByRole('option').first();
    await option.hover();
    await page.mouse.down();
    await expect(page.locator('[data-slot="item-highlight"]').first()).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(237, 237, 238)' : 'rgb(30, 30, 30)',
    );
    await page.mouse.move(1, 1);
    await page.mouse.up();
    await page.keyboard.press('Escape');
    const checkedDatabase = dialog.locator('[data-slot="checkbox"][data-checked]').first();
    await checkedDatabase.hover();
    await expect(checkedDatabase).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(49, 96, 219)' : 'rgb(48, 97, 217)',
    );
    const recommendationSwitch = page.locator('#notify-enabled');
    await expect(recommendationSwitch).toHaveAttribute('data-checked', '');
    await recommendationSwitch.hover();
    await expect(recommendationSwitch).toHaveCSS(
      'background-color',
      colorScheme === 'light' ? 'rgb(49, 96, 219)' : 'rgb(48, 97, 217)',
    );
    await expect(recommendationSwitch).toHaveAttribute('data-checked', '');
    await captureUi(page, {
      path: `../../../output/ui/visual-settings-${colorScheme}.png`,
      animations: 'disabled',
    });
  }
}

test(
  'shows theme-aware pointer feedback without moving settings controls',
  themeInteractionFeedbackTest,
);

/** Return authoritative fixture metadata without any original-text parsing in the browser. */
function cfpFixtureJournal(catalogId: string, title: string): CfpJournalSummary {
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

/** Build the same lightweight catalog envelope served by the Go API. */
function cfpFixtureCatalog(items: CfpJournalSummary[], database: string) {
  return {
    database,
    evaluatedAt: 1789473600,
    items,
    summary: {
      journals: items.length,
      adaptedJournals: items.filter((journal) => journal.coverage === 'adapted').length,
      notices: items.reduce((count, journal) => count + journal.noticeCount, 0),
      currentNotices: items.reduce((count, journal) => count + journal.currentCount, 0),
    },
  };
}

/**
 * Serve the selected journal notice page with the original closed-notice filter
 *
 * @param route - Intercepted API route.
 * @param url - Parsed original URL.
 * @param noticeMatch - Matched journal notice path.
 */
async function serveCfpNoticePage(
  route: Route,
  url: URL,
  noticeMatch: RegExpExecArray,
): Promise<void> {
  const catalogId = decodeURIComponent(noticeMatch[1]);
  const base = findCfpFixturePage(catalogId);
  const selected = base?.journal ?? cfpFixtureJournal(catalogId, 'Ad Hoc Networks');
  const items = (base?.items ?? []).filter(
    (notice) =>
      url.searchParams.get('include_closed') === 'true' ||
      !['closed', 'historical'].includes(notice.state),
  );
  await fulfillJson(route, {
    journal: selected,
    evaluatedAt: 1789473600,
    items,
    page: { total: items.length, limit: 50, offset: 0, next_cursor: null, has_more: false },
  });
  return;
}

/** Serve the three real catalog names with representative maintained journal identities. */
async function serveCfpApi(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  const catalogs = new Map<string, { catalog_id: string; title: string }[]>(
    Object.entries({
      'ccf_computer_journals.sqlite': [
        { catalog_id: 'issn-1949-3045', title: 'IEEE Transactions on Affective Computing' },
        { catalog_id: 'issn-1570-8705', title: 'Ad Hoc Networks' },
      ],
      'chinese_journals.sqlite': [{ catalog_id: 'issn-1004-4833', title: '审计与经济研究' }],
      'english_journals.sqlite': [{ catalog_id: 'issn-0022-2429', title: 'Journal of Marketing' }],
    }),
  );

  if (url.pathname === '/api/meta/databases') {
    await fulfillJson(route, [...catalogs.keys()]);
    return;
  }
  if (url.pathname === '/api/cfp/journals') {
    const items = (catalogs.get(url.searchParams.get('db') ?? '') ?? []).map((journal) =>
      cfpFixtureJournal(journal.catalog_id, journal.title),
    );
    await fulfillJson(route, cfpFixtureCatalog(items, url.searchParams.get('db') ?? ''));
    return;
  }
  const noticeMatch = /^\/api\/cfp\/journals\/([^/]+)\/notices$/.exec(url.pathname);
  if (noticeMatch) {
    await serveCfpNoticePage(route, url, noticeMatch);
    return;
  }
  await serveTrackingApi(route);
}

/** Verify source-language CFP text, navigation, empty adaptation and mobile access. */
async function cfpTrackingPageTest({ page }: { page: Page }): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00Z'));
  await page.route('**/api/**', serveCfpApi);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?view=cfp-tracking&cfp_journal=issn-1949-3045');
  await expect(
    page.getByRole('heading', { name: /When Affective Computing Meets Multimodal/ }),
  ).toBeVisible();
  const navigation = page.getByRole('navigation', { name: '页面导航' });
  await expect(navigation.getByRole('link')).toHaveCount(6);
  const searchBox = await navigation.getByRole('link', { name: '文献检索' }).boundingBox();
  const cfpBox = await navigation
    .getByRole('link', { name: '征稿追踪', exact: true })
    .boundingBox();
  expect(searchBox).not.toBeNull();
  expect(cfpBox).not.toBeNull();
  expect(Math.abs(cfpBox!.width - searchBox!.width)).toBeLessThan(1);
  expect(Math.abs(cfpBox!.x - searchBox!.x)).toBeLessThan(1);
  expect(cfpBox!.y).toBeGreaterThan(searchBox!.y + searchBox!.height);
  await expect(navigation.getByRole('link', { name: '征稿追踪', exact: true })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await page.evaluate(() => document.fonts.ready);
  const journalTitleBox = await page
    .getByRole('heading', { name: 'IEEE Transactions on Affective Computing', exact: true })
    .boundingBox();
  const notice = page.locator('[data-slot="cfp-notice"]').first();
  const noticeTitleBox = await notice.getByRole('heading', { level: 3 }).boundingBox();
  expect(journalTitleBox).not.toBeNull();
  expect(noticeTitleBox).not.toBeNull();
  expect(Math.abs(journalTitleBox!.x - noticeTitleBox!.x)).toBeLessThanOrEqual(1);
  const dateValues = await notice
    .locator('dl dd')
    .evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect().x));
  expect(dateValues.length).toBeGreaterThan(1);
  expect(Math.max(...dateValues) - Math.min(...dateValues)).toBeLessThanOrEqual(1);
  const dateRows = await notice.locator('dl > div').evaluateAll((elements) =>
    elements.map((element) => {
      const label = element.querySelector('dt')!.getBoundingClientRect();
      const value = element.querySelector('dd')!.getBoundingClientRect();
      return { labelX: label.x, labelY: label.y, valueY: value.y };
    }),
  );
  expect(
    Math.max(...dateRows.map((row) => row.labelX)) - Math.min(...dateRows.map((row) => row.labelX)),
  ).toBeLessThanOrEqual(1);
  expect(dateRows.every((row) => Math.abs(row.labelY - row.valueY) <= 4)).toBe(true);
  const scopeBox = await notice.locator('[data-slot="cfp-scope"]').boundingBox();
  const requirementsBox = await notice.locator('[data-slot="cfp-requirements"]').boundingBox();
  const footerTextBox = await notice.getByText(/^核验于/).boundingBox();
  for (const box of [scopeBox, requirementsBox, footerTextBox]) {
    expect(box).not.toBeNull();
    expect(Math.abs(box!.x - noticeTitleBox!.x)).toBeLessThanOrEqual(1);
  }
  const sourceActionBox = await notice.getByRole('link', { name: '查看征稿原文' }).boundingBox();
  expect(
    Math.abs(
      sourceActionBox!.y +
        sourceActionBox!.height / 2 -
        (footerTextBox!.y + footerTextBox!.height / 2),
    ),
  ).toBeLessThanOrEqual(1);
  await captureUi(page, { path: '../../../output/ui/cfp-tracking-desktop.png', fullPage: true });

  await page.getByRole('button', { name: /^暂未适配/ }).click();
  await page.getByRole('button', { name: /Ad Hoc Networks/ }).click();
  await expect(page.getByRole('heading', { name: '暂未适配' })).toBeVisible();
  await expect(page.locator('[data-slot="cfp-notice"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: '查看征稿原文' })).toHaveCount(0);
  await captureUi(page, { path: '../../../output/ui/cfp-tracking-unadapted.png', fullPage: true });

  await page.getByRole('combobox', { name: '征稿数据库' }).click();
  await page.getByRole('option', { name: '中文期刊' }).click();
  await expect(page.getByRole('heading', { name: '审计与经济研究', exact: true })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('cfp_journal')).toBe(false);
  await expect(page.getByText('2026/12/31', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: '征稿数据库' }).click();
  await page.getByRole('option', { name: '英文期刊' }).click();
  await expect(
    page.getByRole('heading', { name: /Special Issue on Organic Marketing Theory/ }),
  ).toBeVisible();
  await expect(page.getByText(/What is material is that the theory/)).toBeVisible();
  await expect(
    page.getByText(/All submissions will go through Journal of Marketing/),
  ).toBeVisible();
  await expect(page.getByText('营销领域原创理论')).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('heading', { name: /Special Issue on Organic Marketing Theory/ }),
  ).toBeVisible();
  await navigation.getByRole('link', { name: '我的收藏' }).click();
  await expect(page).toHaveURL('/?view=favorites');
  await page.goBack();
  await expect(
    page.getByRole('heading', { name: /Special Issue on Organic Marketing Theory/ }),
  ).toBeVisible();
  await expect(page.locator('[data-workspace-view="favorites"]')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('heading', { name: '征稿追踪', exact: true })).toBeVisible();
  expect(
    await page
      .locator('#main-content')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await captureUi(page, { path: '../../../output/ui/cfp-tracking-mobile.png', fullPage: true });
  const mobileNavigation = page.locator('nav[aria-label="页面导航"]:visible');
  await expect(
    mobileNavigation.getByRole('link', { name: '征稿追踪', exact: true }),
  ).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('combobox', { name: '征稿数据库' })).toBeVisible();
  await captureUi(page, {
    path: '../../../output/ui/cfp-tracking-mobile-sidebar.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: /Journal of Marketing/ }).click();
  const readerSheet = page.getByRole('dialog', { name: 'Journal of Marketing' });
  await expect(readerSheet).toHaveAttribute('data-motion-placement', 'right');
  await expectSheetClose(readerSheet);
  const mobileNotice = readerSheet.locator('[data-slot="cfp-notice"]').first();
  const mobileTimeline = await mobileNotice.locator('[data-slot="cfp-timeline"]').boundingBox();
  const mobileScope = await mobileNotice.locator('[data-slot="cfp-scope"]').boundingBox();
  expect(mobileTimeline!.y + mobileTimeline!.height).toBeLessThanOrEqual(mobileScope!.y);
  const mobileFooter = mobileNotice.locator('[data-slot="cfp-source-footer"]');
  await mobileFooter.scrollIntoViewIfNeeded();
  const mobileVerification = await mobileFooter.getByText(/^核验于/).boundingBox();
  const mobileAction = await mobileFooter.getByRole('link').boundingBox();
  expect(mobileAction!.y).toBeGreaterThanOrEqual(
    mobileVerification!.y + mobileVerification!.height,
  );
  expect(Math.abs(mobileAction!.x - mobileVerification!.x)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 320, height: 844 });
  for (const selector of [
    '[data-slot="cfp-notice"]',
    '[data-slot="cfp-timeline"]',
    '[data-slot="cfp-source-footer"]',
  ]) {
    expect(
      await page
        .locator(selector)
        .evaluateAll((elements) =>
          elements.every((element) => element.scrollWidth <= element.clientWidth + 1),
        ),
    ).toBe(true);
  }
  await page
    .locator('[data-slot="reader-sheet-body"]')
    .evaluate((element) => element.scrollTo(0, 0));
  await page.screenshot({ path: '../../../output/cfp-layout/narrow.png', fullPage: true });
}

test(
  'supports structured CFP tracking across three databases and mobile navigation',
  cfpTrackingPageTest,
);

/** Keep every original paragraph readable in independent, keyboard-accessible scroll regions. */
async function cfpFullTextScrollTest({ page }: { page: Page }): Promise<void> {
  const original = CFP_FIXTURE_PAGES['issn-1949-3045'];
  const scope = `${'Research topics include multilingual models and reproducible evaluation.\n'.repeat(24)}Final scope paragraph: preserve every research topic.`;
  const requirements = `${'Authors must describe the complete experimental protocol.\n'.repeat(18)}Final requirement: include all supporting evidence.`;
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname.endsWith('/issn-1949-3045/notices')) {
      await fulfillJson(route, {
        ...original,
        items: [{ ...original.items[0], scope, requirements }],
      });
      return;
    }
    await serveCfpApi(route);
  });
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?view=cfp-tracking&cfp_journal=issn-1949-3045');
  const scopeRegion = page.locator('[data-slot="cfp-scope"]').getByRole('region');
  const requirementsRegion = page.locator('[data-slot="cfp-requirements"]').getByRole('region');
  await expect(scopeRegion).toHaveText(scope);
  await expect(requirementsRegion).toHaveText(requirements);

  for (const width of [1500, 390, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    if (width < 1280 && (await page.getByRole('dialog').count()) === 0) {
      await page.getByRole('button', { name: /IEEE Transactions on Affective Computing/ }).click();
    }
    const outerScroller = page.locator(
      width < 1280 ? '[data-slot="reader-sheet-body"]' : '[data-slot="reading-desk"]',
    );
    for (const [region, otherRegion] of [
      [scopeRegion, requirementsRegion],
      [requirementsRegion, scopeRegion],
    ]) {
      await region.evaluate((element) => element.scrollTo(0, 0));
      await region.focus();
      const outerScroll = await outerScroller.evaluate((element) => element.scrollTop);
      const otherScroll = await otherRegion.evaluate((element) => element.scrollTop);
      const dimensions = await region.evaluate((element) => ({
        height: element.clientHeight,
        contentHeight: element.scrollHeight,
        hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
      }));
      expect(dimensions.height).toBe(288);
      expect(dimensions.contentHeight).toBeGreaterThan(dimensions.height);
      expect(dimensions.hasHorizontalOverflow).toBe(false);
      await page.keyboard.press('Control+End');
      await expect
        .poll(() => region.evaluate((element) => element.scrollTop + element.clientHeight))
        .toBe(dimensions.contentHeight);
      expect(await otherRegion.evaluate((element) => element.scrollTop)).toBe(otherScroll);
      expect(await outerScroller.evaluate((element) => element.scrollTop)).toBe(outerScroll);
    }
    await scopeRegion.evaluate((element) => element.scrollTo(0, 0));
    await requirementsRegion.evaluate((element) => element.scrollTo(0, 0));
    await outerScroller.evaluate((element) => element.scrollTo(0, 0));
    await page.screenshot({
      path: `../../../output/cfp-layout/full-text-${width}.png`,
      fullPage: true,
    });
  }
}

test('keeps full CFP scope and requirements in independent scroll regions', cfpFullTextScrollTest);

/** Serve representative ambiguous and empty sources while retaining the existing auth fixtures. */
async function serveExpandedCfpApi(route: Route): Promise<void> {
  const url = new URL(route.request().url());
  if (url.pathname === '/api/cfp/journals') {
    const items = (['issn-0024-6301', 'issn-1067-5027', 'issn-0922-6567'] as const).map(
      (id) => CFP_FIXTURE_PAGES[id].journal,
    );
    await fulfillJson(route, cfpFixtureCatalog(items, url.searchParams.get('db') ?? ''));
    return;
  }
  await serveCfpApi(route);
}

/** Check original timeline disclosure and the scope of publisher statements on desktop and mobile. */
async function expandedCfpSourceStatesTest({ page }: { page: Page }): Promise<void> {
  await page.clock.setFixedTime(new Date('2026-09-15T12:00:00Z'));
  await page.route('**/api/**', serveExpandedCfpApi);
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?view=cfp-tracking&cfp_db=english_journals.sqlite&cfp_journal=issn-0024-6301');
  await expect(page.getByText('投稿时间待确认')).toBeVisible();
  const timelineTrigger = page.getByRole('button', { name: '查看原文时间说明' });
  await timelineTrigger.click();
  await expect(timelineTrigger).toHaveAttribute('aria-expanded', 'true');
  const timeline = page.locator(`#${await timelineTrigger.getAttribute('aria-controls')}`);
  await expect(timeline).toContainText('October 1st 2026');
  await expect(timeline).toContainText('November 1, 2026');
  await captureUi(page, {
    path: '../../../output/ui/cfp-tracking-original-timeline.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: /^当前未征稿/ }).click();
  await page
    .getByRole('button', { name: /Journal of the American Medical Informatics Association/ })
    .click();
  await expect(page.getByRole('heading', { name: '暂无已收录的征稿公告' })).toBeVisible();
  await expect(page.getByText(/General submissions are still open/)).toBeVisible();
  await expect(page.getByRole('link', { name: '查看期刊说明' })).toHaveAttribute(
    'target',
    '_blank',
  );
  await expect(page.locator('[data-slot="cfp-notice"]')).toHaveCount(0);
  await captureUi(page, {
    path: '../../../output/ui/cfp-tracking-known-empty.png',
    fullPage: true,
  });
  await page.getByRole('button', { name: /Machine Translation/ }).click();
  await expect(page.getByText(/no longer receiving submissions with this publisher/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() =>
      page
        .locator('#main-content')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    )
    .toBe(true);
  await captureUi(page, {
    path: '../../../output/ui/cfp-tracking-known-empty-mobile.png',
    fullPage: true,
  });
}

test('shows original CFP timelines and scoped publisher statements', expandedCfpSourceStatesTest);

/**
 * Serve a CFP catalog grouped into 24 current journals, two inactive and two unadapted ones, so
 * the current list scrolls on its own.
 *
 * @param page - Playwright browser page.
 */
async function serveGroupedCfpJournals(page: Page): Promise<void> {
  const base = CFP_FIXTURE_PAGES['issn-1949-3045'];
  const journals: CfpJournalSummary[] = [
    { ...base.journal, catalogId: 'z-inactive', title: 'Zulu Inactive', currentCount: 0 },
    cfpFixtureJournal('z-unadapted', 'Zulu Unadapted'),
    { ...base.journal, catalogId: 'a-inactive', title: 'Alpha Inactive', currentCount: 0 },
    cfpFixtureJournal('a-unadapted', 'Alpha Unadapted'),
  ];
  for (let index = 24; index >= 1; index -= 1) {
    journals.push({
      ...base.journal,
      catalogId: `current-${index}`,
      title: `Current Journal ${String(index).padStart(2, '0')}`,
    });
  }
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/cfp/journals') {
      await fulfillJson(route, cfpFixtureCatalog(journals, url.searchParams.get('db') ?? ''));
      return;
    }
    const match = /^\/api\/cfp\/journals\/([^/]+)\/notices$/.exec(url.pathname);
    if (match) {
      await fulfillJson(route, {
        ...base,
        journal: journals.find((journal) => journal.catalogId === decodeURIComponent(match[1])),
      });
      return;
    }
    await serveCfpApi(route);
  });
}

/** Keep navigation and filters visible while alphabetized journal groups scroll independently. */
async function cfpGroupedSidebarTest({ page }: { page: Page }): Promise<void> {
  await serveGroupedCfpJournals(page);
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/?view=cfp-tracking');
  await expect(
    page.getByRole('heading', { name: 'Current Journal 01', exact: true }),
  ).toBeVisible();
  const sidebar = page.getByRole('region', { name: '征稿期刊', exact: true });
  const currentToggle = sidebar.getByRole('button', { name: /^正在征稿/ });
  const inactiveToggle = sidebar.getByRole('button', { name: /^当前未征稿/ });
  const unadaptedToggle = sidebar.getByRole('button', { name: /^暂未适配/ });
  await expect(currentToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(inactiveToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(unadaptedToggle).toHaveAttribute('aria-expanded', 'false');
  const currentList = sidebar.getByRole('region', { name: '正在征稿期刊' });
  await expectSidebarScrollClearance(currentList);
  const names = await currentList
    .getByRole('button')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('title')));
  expect(names[0]).toBe('Current Journal 01');
  expect(names.at(-1)).toBe('Current Journal 24');
  const pinned = [
    page.getByRole('navigation', { name: '页面导航' }),
    page.getByRole('combobox', { name: '征稿数据库' }),
    sidebar.getByRole('textbox'),
    inactiveToggle,
    unadaptedToggle,
  ];
  const before = await Promise.all(pinned.map((locator) => locator.boundingBox()));
  await currentList.hover();
  await page.mouse.wheel(0, 1800);
  await expect.poll(() => currentList.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  for (let index = 0; index < pinned.length; index += 1) {
    const after = await pinned[index].boundingBox();
    expect(Math.abs(after!.y - before[index]!.y)).toBeLessThanOrEqual(1);
  }
  expect(before.at(-1)!.y + before.at(-1)!.height).toBeGreaterThan(850);
  expect(before.at(-1)!.y + before.at(-1)!.height).toBeLessThanOrEqual(900);
  await page.screenshot({
    path: '../../../output/cfp-layout/grouped-sidebar-desktop.png',
    fullPage: true,
  });
  await inactiveToggle.click();
  const inactiveNames = await sidebar
    .getByRole('region', { name: '当前未征稿期刊' })
    .getByRole('button')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('title')));
  expect(inactiveNames).toEqual(['Alpha Inactive', 'Zulu Inactive']);
  await unadaptedToggle.click();
  const unadaptedNames = await sidebar
    .getByRole('region', { name: '暂未适配期刊' })
    .getByRole('button')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('title')));
  expect(unadaptedNames).toEqual(['Alpha Unadapted', 'Zulu Unadapted']);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(currentToggle).toHaveAttribute('aria-expanded', 'true');
  const mobileList = sidebar.getByRole('region', { name: '正在征稿期刊' });
  await expectSidebarScrollClearance(mobileList);
  const mobileSearch = sidebar.getByRole('textbox', { name: '搜索征稿期刊' });
  const mobileBefore = await mobileSearch.boundingBox();
  await mobileList.hover();
  await page.mouse.wheel(0, 1800);
  await expect.poll(() => mobileList.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  const mobileAfter = await mobileSearch.boundingBox();
  expect(Math.abs(mobileBefore!.y - mobileAfter!.y)).toBeLessThanOrEqual(1);
  await expect(sidebar.getByRole('button', { name: /^当前未征稿/ })).toBeInViewport();
  await expect(sidebar.getByRole('button', { name: /^暂未适配/ })).toBeInViewport();
  expect(
    await page
      .locator('#main-content')
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await page.screenshot({
    path: '../../../output/cfp-layout/grouped-sidebar-mobile.png',
    fullPage: true,
  });
}

test(
  'groups CFP journals and pins sidebar controls above independently scrolling lists',
  cfpGroupedSidebarTest,
);

/**
 * Keep the sliding hover surface of a CFP journal row inside the scrolling list that holds the row:
 * it moves with the row when the list scrolls under a resting pointer, and never reaches past the
 * list, so a narrower layout cannot inherit a surface that overflows the page.
 *
 * @param fixtures - Playwright page fixture.
 */
async function cfpHoverSurfaceScrollTest({ page }: { page: Page }): Promise<void> {
  await serveGroupedCfpJournals(page);
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto('/?view=cfp-tracking');
  const list = page
    .getByRole('region', { name: '征稿期刊', exact: true })
    .getByRole('region', { name: '正在征稿期刊' });
  const row = list.getByRole('button').nth(2);
  await expect(row).toBeVisible();
  const rowBox = (await settledBoundingBox(row))!;
  await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + rowBox.height / 2);
  const surface = page.locator('[data-slot="trigger-highlight"]:not([data-leaving])');
  const readOffset = () =>
    Promise.all([row.boundingBox(), surface.boundingBox()]).then(([rowNow, surfaceNow]) => ({
      top: Math.round((surfaceNow?.y ?? Number.NaN) - (rowNow?.y ?? Number.NaN)),
      left: Math.round((surfaceNow?.x ?? Number.NaN) - (rowNow?.x ?? Number.NaN)),
    }));
  await expect.poll(readOffset).toEqual({ top: 0, left: 0 });

  await list.evaluate((element) => element.scrollBy({ top: 12, behavior: 'instant' }));
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(12);
  expect(await readOffset()).toEqual({ top: 0, left: 0 });
  expect(
    await surface.evaluate(
      (element, listElement) => listElement!.contains(element),
      await list.elementHandle(),
    ),
  ).toBe(true);
}

test('keeps a CFP row hover surface on its row while the list scrolls', cfpHoverSurfaceScrollTest);

/**
 * Match the accessible name of an article card, which starts with a hidden action prefix and the
 * whole title and continues with the rest of the card text.
 *
 * @param title - Article title.
 * @returns Pattern for the card trigger's accessible name.
 */
function articleTriggerName(title: string): RegExp {
  const escapedTitle = title.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(String.raw`^查看文章详情：\s*` + escapedTitle + String.raw`(?:\s|$)`);
}

/** Main pages and overlays checked with axe; each waits for the element that proves it rendered. */
const ACCESSIBILITY_PAGES = [
  { name: 'search', url: '/?q=graph', ready: 'main', serveApi: serveTrackingApi },
  { name: 'radar', url: '/?view=radar', ready: 'main', serveApi: serveTrackingApi },
  { name: 'favorites', url: '/?view=favorites', ready: 'main', serveApi: serveTrackingApi },
  {
    name: 'weekly updates',
    url: '/?view=weekly-updates',
    ready: 'main',
    serveApi: serveTrackingApi,
  },
  { name: 'CFP tracking', url: '/?view=cfp-tracking', ready: 'main', serveApi: serveTrackingApi },
  { name: 'relations', url: '/?view=relations', ready: 'main', serveApi: serveTrackingApi },
  {
    name: 'settings center',
    url: '/?q=graph&settings=general',
    ready: 'dialog',
    serveApi: serveTrackingApi,
  },
  {
    name: 'administrator center',
    url: '/?q=graph&admin=overview',
    ready: 'dialog',
    serveApi: serveAdministratorApi,
  },
] as const;

/**
 * Fail on axe violations of serious or critical impact, listing each rule and its elements.
 * Finite animations finish first, so contrast is measured on settled content rather than on text
 * that is still fading in; endless ones such as spinners are ignored.
 *
 * @param page - Rendered page to analyze.
 */
async function expectNoSeriousAccessibilityViolations(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          animation.effect?.getComputedTiming().endTime === Infinity,
      ),
  );
  const results = await new AxeBuilder({ page }).analyze();
  const blocking = results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map(
      (violation) =>
        `${violation.impact} ${violation.id}: ${violation.nodes
          .map((node) => `${node.target.join(' ')} ${JSON.stringify(node.any[0]?.data ?? null)}`)
          .join(' | ')}`,
    );
  expect(blocking).toEqual([]);
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const { name, url, ready, serveApi } of ACCESSIBILITY_PAGES) {
    test(`has no serious accessibility violations on ${name} in ${colorScheme}`, async ({
      page,
    }) => {
      await page.route('**/api/**', serveApi);
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(url);
      await expect(page.getByRole(ready).first()).toBeVisible();
      await page.waitForTimeout(1000);
      await expectNoSeriousAccessibilityViolations(page);
    });
  }

  test(`has no serious accessibility violations on login in ${colorScheme}`, async ({ page }) => {
    await page.route('**/api/**', serveBootstrapApi);
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await expect(page.getByLabel('用户名')).toBeVisible();
    await page.waitForTimeout(1000);
    await expectNoSeriousAccessibilityViolations(page);
  });
}
