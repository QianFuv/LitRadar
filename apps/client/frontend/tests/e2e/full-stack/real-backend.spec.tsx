/**
 * Serial browser journeys through the real Go listener and disposable SQLite state.
 */

import {
  expect,
  test,
  type Locator,
  type Page,
  type Response,
  type TestInfo,
} from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { AdminUserInfo, FavoriteArticleItem, Folder, ManualPushStatus } from '@/lib/api';

const ADMIN_USERNAME = 'fullstack_admin';
const ADMIN_PASSWORD = 'FullStackAdmin!2026';
const MEMBER_USERNAME = 'fullstack_member';
const MEMBER_PASSWORD = 'FullStackMember!2026';
const ARTICLE_TITLE = 'Evidence Graphs for Living Literature Reviews';
const SECOND_RATED_ARTICLE_TITLE = 'Statistical Methods for Evidence Synthesis';
const CREATED_ANNOUNCEMENT_TITLE_PREFIX = 'Browser-persisted release notice';

test.describe.configure({ mode: 'serial' });

/** Prove a persisted backend refresh reaches an already built browser page. */
async function cfpBackendRefreshTest({ page }: { page: Page }): Promise<void> {
  const fixtureRoot = process.env.LITRADAR_CFP_FIXTURE_ROOT;
  const seeder = process.env.LITRADAR_CFP_FIXTURE_SEEDER;
  if (!fixtureRoot || !seeder) throw new Error('CFP fixture runtime context is missing');
  await login(page, MEMBER_USERNAME, MEMBER_PASSWORD);
  await page.goto('/?view=cfp-tracking&cfp_db=full-stack.sqlite');
  await expect(
    page.getByRole('heading', { name: 'Initial original CFP', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('2099/11/30', { exact: true })).toBeVisible();
  const before = await page.request.get(
    '/api/cfp/journals/full-stack-journal/notices?db=full-stack.sqlite',
  );
  expect(before.ok()).toBe(true);
  const result = await promisify(execFile)(
    seeder,
    ['--project-root', fixtureRoot, '--refresh-cfp'],
    { windowsHide: true, timeout: 15_000, maxBuffer: 64 * 1024 },
  );
  expect(JSON.parse(result.stdout)).toMatchObject({ status: 'cfp_updated', notices: 1 });
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Updated original CFP after backend refresh', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('2099/12/31', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Initial original CFP', exact: true }),
  ).toHaveCount(0);
  const after = await page.request.get(
    '/api/cfp/journals/full-stack-journal/notices?db=full-stack.sqlite',
  );
  const payload = await after.json();
  await page.getByRole('radio', { name: '截止日' }).click();
  await page.getByRole('button', { name: '关注征稿', exact: true }).first().click();
  await page.reload();
  await page.getByRole('radio', { name: '关注', exact: true }).click();
  await expect(
    page.getByText('Updated original CFP after backend refresh', { exact: true }).first(),
  ).toBeVisible();
  expect(payload.journal.refreshStatus).toBe('success');
  expect(payload.items[0].scope).toContain('New original research scope from the HTTP source.');
}

test(
  'CFP backend refresh updates persisted originals without rebuilding the frontend',
  cfpBackendRefreshTest,
);

/**
 * Authenticate one seeded account through the public login form.
 *
 * @param page - Playwright page.
 * @param username - Seeded username.
 * @param password - Seeded password.
 * @returns Promise resolved after the protected workspace loads.
 */
async function login(page: Page, username: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('用户名').fill(username);
  await page.getByLabel('密码', { exact: true }).fill(password);
  const loginResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/auth/login',
  );
  await page.getByRole('button', { name: '登录', exact: true }).click();
  expect((await loginResponse).ok()).toBe(true);
  await dismissVisibleAnnouncements(page);
  await expect(page.getByRole('button', { name: `打开账号菜单：${username}` })).toBeVisible();
}

/**
 * Report whether an element receives pointer input at its center, rather than lying under an open
 * modal dialog that covers it.
 *
 * @param locator - Element to hit-test.
 * @returns Whether the element is topmost at its center.
 */
async function isTopmostAtCenter(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return element.contains(
      document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2),
    );
  });
}

/**
 * Permanently dismiss seeded announcements when the search workspace presents them.
 *
 * @param page - Playwright page.
 * @returns Promise resolved after every visible announcement toast closes.
 */
async function dismissVisibleAnnouncements(page: Page): Promise<void> {
  const dismissButtons = page
    .getByRole('region', { name: '系统公告' })
    .locator('button', { hasText: '永久关闭' });
  const didAppear = await dismissButtons
    .first()
    .waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false);
  if (!didAppear || !(await isTopmostAtCenter(dismissButtons.first()))) {
    return;
  }
  for (let remaining = await dismissButtons.count(); remaining > 0; remaining -= 1) {
    await dismissButtons.first().click();
    await expect(dismissButtons).toHaveCount(remaining - 1);
  }
}

/**
 * Assert that the browser owns a server-created HttpOnly session cookie.
 *
 * @param page - Playwright page.
 * @returns Promise resolved after cookie validation.
 */
async function expectHttpOnlySession(page: Page): Promise<void> {
  const cookies = await page.context().cookies();
  const sessionCookie = cookies.find((cookie) => cookie.name === 'litradar_session');
  expect(sessionCookie).toBeDefined();
  expect(sessionCookie?.httpOnly).toBe(true);
}

/**
 * Restore the seeded Reading folder to its empty precondition.
 *
 * @param page - Authenticated Playwright page.
 * @returns Promise resolved after any persisted fixture favorites are removed.
 */
async function emptyReadingFolder(page: Page): Promise<void> {
  const foldersResponse = await page.request.get('/api/favorites/folders');
  expect(foldersResponse.ok()).toBe(true);
  const folders = (await foldersResponse.json()) as Folder[];
  const readingFolder = folders.find((folder) => folder.name === 'Reading');
  if (!readingFolder) {
    throw new Error('seeded Reading folder is missing');
  }

  const articlesResponse = await page.request.get(
    `/api/favorites/folders/${readingFolder.id}/articles?limit=100&offset=0`,
  );
  expect(articlesResponse.ok()).toBe(true);
  const articles = (await articlesResponse.json()) as FavoriteArticleItem[];
  if (articles.length === 0) {
    return;
  }

  const removeResponse = await page.request.post(
    `/api/favorites/folders/${readingFolder.id}/articles/bulk-remove`,
    {
      data: {
        articles: articles.map((article) => ({
          article_id: article.article_id,
          db_name: article.db_name,
        })),
      },
    },
  );
  expect(removeResponse.ok()).toBe(true);
  const removalResult = (await removeResponse.json()) as { count: number };
  expect(removalResult.count).toBe(articles.length);
}

/**
 * Restore the seeded member to the non-administrator precondition.
 *
 * @param page - Authenticated administrator page.
 * @returns Promise resolved after any stale administrator role is revoked.
 */
async function ensureMemberIsNotAdministrator(page: Page): Promise<void> {
  const usersResponse = await page.request.get('/api/admin/users');
  expect(usersResponse.ok()).toBe(true);
  const users = (await usersResponse.json()) as AdminUserInfo[];
  const member = users.find((user) => user.username === MEMBER_USERNAME);
  if (!member) {
    throw new Error(`seeded member ${MEMBER_USERNAME} is missing`);
  }
  if (!member.is_admin) {
    return;
  }

  const revokeResponse = await page.request.put(`/api/admin/users/${member.id}/admin`, {
    data: { is_admin: false },
  });
  expect(revokeResponse.ok()).toBe(true);
}

/**
 * Read the seeded article's id exactly as the server sent it, without parsing it as a number.
 *
 * @param response - Article search response.
 * @returns Decimal article id of the first result.
 */
async function readSeededArticleId(response: Response): Promise<string> {
  const match = /"article_id"\s*:\s*"(\d+)"/.exec(await response.text());
  if (!match) {
    throw new Error('seeded article id is missing or not a decimal string');
  }
  return match[1];
}

/**
 * Exercise search, article detail, and persisted favorites as the seeded member.
 *
 * @param fixtures - Playwright fixtures.
 * @returns Promise resolved after the journey.
 */
async function searchAndFavoriteJourney({ page }: { page: Page }): Promise<void> {
  const articleResponses: Response[] = [];
  page.on('response', (response) => {
    if (/^\/api\/articles\/[^/]+\/(access|related)$/.test(new URL(response.url()).pathname)) {
      articleResponses.push(response);
    }
  });
  await login(page, MEMBER_USERNAME, MEMBER_PASSWORD);
  await expectHttpOnlySession(page);
  await emptyReadingFolder(page);
  await page.reload();
  await expect(
    page.getByRole('button', { name: `打开账号菜单：${MEMBER_USERNAME}` }),
  ).toBeVisible();

  const searchInput = page.getByRole('combobox', { name: '搜索文章' });
  const searchResponse = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/articles' && response.ok(),
  );
  await searchInput.fill(ARTICLE_TITLE);
  await searchInput.press('Enter');
  await expect(page).toHaveURL(/\?q=Evidence(?:%20|\+)Graphs/);
  await expect(page.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  const articleId = await readSeededArticleId(await searchResponse);
  expect(BigInt(articleId) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);

  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  const readingDesk = page.getByRole('region', { name: '阅读台' });
  let articleReader = readingDesk.getByRole('article', { name: `文献详情：${ARTICLE_TITLE}` });
  await expect(articleReader).toBeVisible();
  await expect(
    articleReader.getByRole('region', { name: '相关文章' }).getByRole('button'),
  ).not.toHaveCount(0);
  await expect
    .poll(() =>
      articleResponses
        .filter((response) => response.ok())
        .map((response) => new URL(response.url()).pathname),
    )
    .toEqual(
      expect.arrayContaining([
        `/api/articles/${articleId}/access`,
        `/api/articles/${articleId}/related`,
      ]),
    );
  expect(articleResponses.filter((response) => !response.ok())).toEqual([]);
  await expect(articleReader).not.toContainText('访问状态失败');
  await articleReader.getByRole('button', { name: '收藏', exact: true }).click();
  const favoriteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/api\/favorites\/folders\/\d+\/articles$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: 'Reading', exact: true }).click();
  expect((await favoriteResponse).ok()).toBe(true);
  await expect(articleReader.getByRole('button', { name: '已收藏', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  await page
    .getByRole('button', { name: /^查看文章详情：/ })
    .first()
    .click();
  articleReader = readingDesk.getByRole('article', { name: `文献详情：${ARTICLE_TITLE}` });
  await expect(articleReader.getByRole('button', { name: '已收藏', exact: true })).toBeVisible();
}

/**
 * Persist administrator user, invite, and announcement mutations across refetches.
 *
 * @param fixtures - Playwright fixtures.
 * @param testInfo - Retry and repeat identity for attempt-unique persisted data.
 * @returns Promise resolved after all mutations are reloaded and verified.
 */
async function administratorMutationJourney(
  { page }: { page: Page },
  testInfo: TestInfo,
): Promise<void> {
  await login(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await expectHttpOnlySession(page);
  await ensureMemberIsNotAdministrator(page);
  const createdAnnouncementTitle = `${CREATED_ANNOUNCEMENT_TITLE_PREFIX} ${testInfo.repeatEachIndex}-${testInfo.retry}`;
  await page.goto('/?admin=overview');
  await expect(page).toHaveURL(/\/?\?admin=overview$/);
  const adminDialog = page.getByRole('dialog', { name: '管理面板' });
  const adminCategories = adminDialog.getByRole('tablist', { name: '管理分类' });
  await expect(adminDialog).toBeVisible();
  await expect(adminDialog.getByText('full-stack.sqlite', { exact: true })).toBeVisible();
  const usersCategory = adminCategories.getByRole('tab', { name: '用户', exact: true });
  await usersCategory.click();
  await expect(page).toHaveURL(/\/?\?admin=users$/);
  await expect(usersCategory).toHaveAttribute('aria-selected', 'true');
  await expect(adminDialog.getByRole('region', { name: '用户管理内容' })).toBeVisible();

  const grantAdminButton = adminDialog.getByRole('button', {
    name: `设为 ${MEMBER_USERNAME} 为管理员`,
  });
  await expect(grantAdminButton).toBeVisible();
  const grantResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/api\/admin\/users\/\d+\/admin$/.test(new URL(response.url()).pathname),
  );
  await grantAdminButton.click();
  expect((await grantResponse).ok()).toBe(true);
  await expect(
    adminDialog.getByRole('button', { name: `取消 ${MEMBER_USERNAME} 的管理员` }),
  ).toBeVisible();
  await page.reload();
  await expect(
    adminDialog.getByRole('button', { name: `取消 ${MEMBER_USERNAME} 的管理员` }),
  ).toBeVisible();

  await adminCategories.getByRole('tab', { name: '邀请码', exact: true }).click();
  await expect(page).toHaveURL(/\/?\?admin=invite-codes$/);
  const inviteResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/admin/invite-codes',
  );
  await adminDialog.getByRole('button', { name: '生成邀请码' }).click();
  const createdInviteResponse = await inviteResponse;
  expect(createdInviteResponse.ok()).toBe(true);
  const createdInvite = (await createdInviteResponse.json()) as { code: string };
  await expect(adminDialog.getByText(createdInvite.code, { exact: true })).toBeVisible();
  await page.reload();
  await expect(adminDialog.getByText(createdInvite.code, { exact: true })).toBeVisible();

  await adminCategories.getByRole('tab', { name: '公告', exact: true }).click();
  await expect(page).toHaveURL(/\/?\?admin=announcements$/);
  await page.getByRole('button', { name: '新建公告' }).click();
  const announcementDialog = page.getByRole('dialog', { name: '新建公告' });
  await announcementDialog.getByLabel('公告标题').fill(createdAnnouncementTitle);
  await announcementDialog
    .getByLabel('公告内容')
    .fill('Created through the browser against the disposable auth database.');
  const announcementResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/admin/announcements',
  );
  await announcementDialog.getByRole('button', { name: '创建', exact: true }).click();
  expect((await announcementResponse).ok()).toBe(true);
  await dismissVisibleAnnouncements(page);
  await expect(adminDialog.getByText(createdAnnouncementTitle, { exact: true })).toBeVisible();
  await page.reload();
  await expect(adminDialog.getByText(createdAnnouncementTitle, { exact: true })).toBeVisible();

  await adminCategories.getByRole('tab', { name: '用户', exact: true }).click();
  await expect(page).toHaveURL(/\/?\?admin=users$/);
  const revokeAdminButton = adminDialog.getByRole('button', {
    name: `取消 ${MEMBER_USERNAME} 的管理员`,
  });
  const revokeResponse = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      /\/api\/admin\/users\/\d+\/admin$/.test(new URL(response.url()).pathname),
  );
  await revokeAdminButton.click();
  expect((await revokeResponse).ok()).toBe(true);
  await page.reload();
  await expect(
    adminDialog.getByRole('button', { name: `设为 ${MEMBER_USERNAME} 为管理员` }),
  ).toBeVisible();
}

/**
 * Verify the removed administrator route, API authorization, and logout boundary.
 *
 * @param fixtures - Playwright fixtures.
 * @returns Promise resolved after permission boundaries are verified.
 */
async function protectedRouteJourney({ page }: { page: Page }): Promise<void> {
  await login(page, MEMBER_USERNAME, MEMBER_PASSWORD);
  const authenticatedAdminRoute = await page.goto('/admin');
  expect(authenticatedAdminRoute?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: '页面未找到' })).toBeVisible();
  expect((await page.request.get('/api/admin/users')).status()).toBe(403);

  await page.goto('/');
  await page.getByRole('button', { name: `打开账号菜单：${MEMBER_USERNAME}` }).click();
  await page.getByRole('menuitem', { name: '退出登录' }).click();
  await expect(page).toHaveURL(/\/login\?next=%2F$/);
  expect(
    (await page.context().cookies()).some((cookie) => cookie.name === 'litradar_session'),
  ).toBe(false);

  const anonymousAdminRoute = await page.goto('/admin');
  expect(anonymousAdminRoute?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: '页面未找到' })).toBeVisible();
  expect((await page.request.get('/api/admin/users')).status()).toBe(401);
}

/**
 * Admit, execute, and reload a durable manual push through the real service dispatcher.
 *
 * @param fixtures - Playwright fixtures.
 * @returns Promise resolved after the persisted terminal row is observed twice.
 */
async function durableManualPushJourney({ page }: { page: Page }): Promise<void> {
  await login(page, MEMBER_USERNAME, MEMBER_PASSWORD);
  const admission = await page.request.post('/api/tracking/push-weekly');
  expect(admission.status()).toBe(202);
  const admitted = (await admission.json()) as ManualPushStatus;
  expect(admitted.job_id).toBeTruthy();
  expect(['pending', 'running', 'completed']).toContain(admitted.status);

  let terminal = admitted;
  for (
    let attempt = 0;
    attempt < 100 && ['pending', 'running'].includes(terminal.status);
    attempt += 1
  ) {
    await page.waitForTimeout(100);
    const statusResponse = await page.request.get('/api/tracking/push-weekly/status');
    expect(statusResponse.ok()).toBe(true);
    terminal = (await statusResponse.json()) as ManualPushStatus;
  }
  expect(terminal.status).toBe('completed');
  expect(terminal.job_id).toBe(admitted.job_id);

  const persisted = await page.request.get(
    `/api/tracking/push-weekly/runs/${encodeURIComponent(admitted.job_id ?? '')}`,
  );
  expect(persisted.ok()).toBe(true);
  expect(((await persisted.json()) as ManualPushStatus).status).toBe('completed');
}

/**
 * Verify rating unions/intersections in the result list, persisted URL state and reset through
 * the real API. Titles are checked inside the results region because the docked reader can list
 * the same articles as related reading.
 */
async function journalRatingJourney({ page }: { page: Page }): Promise<void> {
  await login(page, MEMBER_USERNAME, MEMBER_PASSWORD);
  await page.goto('/');
  const results = page.getByRole('region', { name: '检索结果' });
  await expect(results.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  await expect(
    results.getByText(SECOND_RATED_ARTICLE_TITLE, { exact: true }).first(),
  ).toBeVisible();
  const ratingPill = page.getByRole('combobox', { name: /^期刊评级/ });
  const ratingList = page.getByRole('listbox');
  await ratingPill.click();
  await ratingList.getByRole('option', { name: 'ABS 4*', exact: true }).click();
  await expect(results.getByText(SECOND_RATED_ARTICLE_TITLE, { exact: true })).toHaveCount(0);
  await ratingList.getByRole('option', { name: 'ABS 4', exact: true }).click();
  await expect(
    results.getByText(SECOND_RATED_ARTICLE_TITLE, { exact: true }).first(),
  ).toBeVisible();
  await ratingList.getByRole('option', { name: 'FMS A', exact: true }).click();
  await expect(results.getByText(SECOND_RATED_ARTICLE_TITLE, { exact: true })).toHaveCount(0);
  await expect(results.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ratingList).toHaveCount(0);
  const response = await page.request.get(
    '/api/articles?db=full-stack.sqlite&abs_rating=4&abs_rating=4%2A&fms_rating=A',
  );
  expect(response.ok()).toBe(true);
  const payload = await response.json();
  expect(payload.page.total).toBe(1);
  expect(payload.items[0].title).toBe(ARTICLE_TITLE);
  await page.reload();
  await expect(ratingPill).toHaveAccessibleName('期刊评级：已选 3 项');
  await ratingPill.click();
  await expect(ratingList.getByRole('option', { name: 'FMS A', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await ratingList.getByRole('option', { name: 'ABS 4*', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(ratingList).toHaveCount(0);
  await expect(page.getByText('未找到文章。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '撤销上一次筛选' }).click();
  await expect(results.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  await expect(ratingPill).toHaveAccessibleName('期刊评级：已选 3 项');
  await page.getByRole('button', { name: '清除筛选', exact: true }).click();
  await expect(results.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  await expect(
    results.getByText(SECOND_RATED_ARTICLE_TITLE, { exact: true }).first(),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.has('abs_rating')).toBe(false);
  expect(new URL(page.url()).searchParams.has('fms_rating')).toBe(false);
}

/** Persist a pair on a phone and reopen the account's comparison on a wide screen. */
async function readingJourney({ page }: { page: Page }): Promise<void> {
  await login(page, MEMBER_USERNAME, MEMBER_PASSWORD);
  await page.setViewportSize({ width: 390, height: 844 });
  const save = page.getByRole('button', { name: '暂存', exact: true });
  await expect(save).toHaveCount(2);
  await save.first().click();
  await expect(page.getByRole('button', { name: '已暂存 1 篇' })).toBeVisible();
  await save.first().click();
  await expect(page.getByRole('button', { name: '已暂存 2 篇' })).toBeVisible();
  const header = page.locator('[data-slot="workspace-list-header"]');
  await expect(header.getByRole('button', { name: /暂存篮.*2 篇/ })).toBeVisible();
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toHaveCount(1);
  await page.screenshot({ path: '../../../output/ui/reading-phone.png', animations: 'disabled' });
  await page.setViewportSize({ width: 320, height: 720 });
  await expect
    .poll(() => header.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect(header.getByRole('button', { name: /^筛选/ })).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?view=radar');
  await page.getByRole('radio', { name: '暂存 2' }).click();
  await expect(page.getByText(ARTICLE_TITLE, { exact: true }).first()).toBeVisible();
  await expect(
    page.getByRole('region', { name: '阅读台' }).getByRole('article').first(),
  ).toBeVisible();
  await page.screenshot({ path: '../../../output/ui/radar-basket.png', animations: 'disabled' });
  await page.getByRole('button', { name: '已暂存 2 篇' }).click();
  const basket = page.getByRole('dialog', { name: /暂存篮/ });
  await basket.getByRole('button', { name: '全选' }).click();
  await basket.getByRole('button', { name: '对比 2 篇' }).click();
  const comparison = page.getByRole('dialog', { name: '双篇对比' });
  await expect(comparison.getByText(ARTICLE_TITLE, { exact: true })).toBeVisible();
  await expect(comparison.getByText(SECOND_RATED_ARTICLE_TITLE, { exact: true })).toBeVisible();
  await expect(comparison.getByText('摘要原文', { exact: true })).toHaveCount(2);
  await expect(comparison.getByText('正在读取期刊…')).toHaveCount(0);
  await comparison.screenshot({
    path: '../../../output/ui/reading-comparison.png',
    animations: 'disabled',
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => comparison.evaluate((node) => node.scrollWidth - node.clientWidth))
    .toBeLessThanOrEqual(1);
  await comparison.screenshot({
    path: '../../../output/ui/reading-comparison-phone.png',
    animations: 'disabled',
  });
}

test('filters journal ratings with real database intersections and reset', journalRatingJourney);
test('opens a saved pair in the radar and compares their original metadata', readingJourney);
test('searches and persists a favorite through the real backend', searchAndFavoriteJourney);
test('persists administrator mutations through the real backend', administratorMutationJourney);
test('enforces authenticated and administrator route boundaries', protectedRouteJourney);
test('persists a manual push through the real dispatcher', durableManualPushJourney);
