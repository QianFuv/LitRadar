/**
 * Article card selection, dialog accessibility, copy actions, and safe-link coverage.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, test, vi } from 'vite-plus/test';

import { ArticleDialogCard } from '@/components/feature/article-dialog-card';
import type { Article } from '@/lib/api';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { createAuthUserScenario } from '@/tests/mocks/scenarios';
import { server } from '@/tests/mocks/server';
import { renderWithQuery } from '@/tests/render';

const WORKSPACE_URL = '/?view=favorites&folder=4';

/**
 * Prevent jsdom from attempting document navigation after React handlers finish.
 *
 * @param event - Bubbling browser click event.
 */
function preventDocumentNavigation(event: MouseEvent): void {
  if (event.target instanceof HTMLAnchorElement) {
    event.preventDefault();
  }
}

const SAFE_ARTICLE: Article = {
  article_id: '9223361829786301001',
  journal_id: '9223361829786300301',
  title: 'Selectable title',
  abstract: 'Selectable abstract text',
  authors: ['Ada Lovelace'],
  journal_title: 'Journal of Tests',
  date: '2024-05-17',
  doi: '10.1000/example',
};

/**
 * Return an authenticated test user.
 *
 * @returns Current-user response.
 */
function currentUserResponse(): Response {
  return HttpResponse.json(
    createAuthUserScenario({ id: 21, username: 'article_user', is_admin: false }),
  );
}

/**
 * Return all online article actions without exposing an upstream destination.
 *
 * @returns Article access response.
 */
function articleAccessResponse(): Response {
  return HttpResponse.json({
    abstract_page: {
      available: true,
      label: '查看摘要页',
      requires_login: false,
      message: null,
    },
    fulltext: {
      available: true,
      label: '获取全文',
      requires_login: false,
      message: null,
    },
  });
}

/**
 * Return article access that requires the user to configure CNKI.
 *
 * @returns Login-required article access response.
 */
function articleLoginRequiredResponse(): Response {
  return HttpResponse.json({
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
}

/**
 * Register API handlers required while the real article dialog is mounted.
 */
function registerArticleDialogHandlers(): void {
  server.use(
    http.get('http://localhost/api/auth/me', currentUserResponse),
    http.get('http://localhost/api/articles/:articleId/access', articleAccessResponse),
  );
}

/**
 * Render one production article card inside authentication and query providers.
 *
 * @param article - Article fixture to render.
 * @param url - Workspace URL the card is rendered at.
 * @returns The trigger located without asking jsdom for computed styles on MathML nodes.
 */
async function renderArticleCard(article: Article, url = WORKSPACE_URL): Promise<HTMLElement> {
  await renderWithQuery(
    <AuthProvider>
      <AuthenticatedArticleFixture article={article} />
    </AuthProvider>,
    { url },
  );
  const label = await screen.findByText('查看文章详情：');
  return label.closest<HTMLElement>('[role="button"]')!;
}

/** Mount the private article fixture only after server authentication is resolved. */
function AuthenticatedArticleFixture({ article }: { article: Article }) {
  const { user, loading } = useAuth();
  return loading || !user ? null : <ArticleDialogCard article={article} dbName="fixture.sqlite" />;
}

/**
 * Verify the whole card opens with pointer or keyboard input and regains focus on close.
 */
async function opensAndClosesAccessibleDialog(): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  await renderArticleCard(SAFE_ARTICLE);

  expect(screen.getByText('Selectable title').closest('button')).toBeNull();
  expect(screen.getByText('Selectable abstract text').closest('button')).toBeNull();
  const card = screen.getByRole('button', { name: /^查看文章详情：\s*Selectable title/ });
  expect(card).toHaveAttribute('tabindex', '0');
  expect(card.querySelector('[data-slot="card-footer"]')).toBeNull();
  expect(screen.queryByText('查看详情')).not.toBeInTheDocument();

  await user.click(screen.getByText('Selectable abstract text'));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '关闭' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(card).toHaveFocus();

  for (const key of ['{Enter}', ' ']) {
    await user.keyboard(key);
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(card).toHaveFocus();
  }
}

/**
 * Verify the opened details mark the search terms in the title and abstract, as the list does.
 */
async function highlightsSearchTermsInDetails(): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  await renderArticleCard(
    {
      ...SAFE_ARTICLE,
      title: 'EMD-XGB-ELM forecasting',
      abstract: 'Compared with XGBoost, the XGB_F model is stable.',
    },
    '/?q=xgb',
  );
  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  const dialog = await screen.findByRole('dialog');

  const highlights = Array.from(
    dialog.querySelectorAll('[data-slot="search-highlight"]'),
    (mark) => [
      mark.closest('[data-slot="article-detail-title"]') ? 'title' : 'abstract',
      mark.textContent,
    ],
  );
  expect(highlights).toEqual([
    ['title', 'XGB'],
    ['abstract', 'XGB'],
  ]);
}

test('keeps the finite-field subscript and original TeX when an italic correction precedes it', async () => {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  const formulas = [
    'f\\in\\mathbb{F}\\/_q(x)',
    '\\mathbb{F}\\/_q',
    'y\\in\\mathbb{F}\\/_q',
    'x\\in\\mathbb{F}\\/_q',
    'f(x)=y',
  ];
  const card = await renderArticleCard({
    ...SAFE_ARTICLE,
    title: 'Constructing Permutation Rational Functions from Isogenies',
    abstract: '$' + formulas.join('$ and $') + '$.',
  });
  await waitFor(() => expect(card.querySelectorAll('math msub')).toHaveLength(4));
  await user.click(card);
  const dialog = await screen.findByRole('dialog');
  expect(Array.from(dialog.querySelectorAll('math msub'), (node) => node.textContent)).toEqual([
    'Fq',
    'Fq',
    'Fq',
    'Fq',
  ]);
  expect(
    Array.from(dialog.querySelectorAll('math annotation'), (node) => node.textContent),
  ).toEqual(formulas);
});

test('renders article math without splitting commands, currency or malformed input', async () => {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  const card = await renderArticleCard(
    {
      ...SAFE_ARTICLE,
      title: 'Rational maps on $\\mathbb{P}^1$',
      abstract:
        'Maps $\\mathcal{M}_3^1$ and $(f, g) \\in V_4 \\oplus V_2$ with $1$ and $\\xi_i$. ' +
        'Costs $10 to $20 and \\$5. \\(x^2\\) \\[y^3\\] $$z_1$$ ' +
        '$\\badcommand{x}$, $\\includegraphics{https://example.org/image}$ and $incomplete.',
    },
    '/?q=maps+mathcal',
  );
  await waitFor(() => expect(card.querySelectorAll('math')).toHaveLength(8));
  expect(card.querySelector('.katex-display')).toBeNull();
  await user.click(card);
  const dialog = await screen.findByRole('dialog');
  const abstract = dialog.querySelector('[data-abstract]')!;
  await waitFor(() => expect(abstract.querySelectorAll('math')).toHaveLength(7));
  expect(dialog.querySelector('[data-slot="article-detail-title"] math msup')).not.toBeNull();
  expect(abstract.querySelector('math msubsup')).not.toBeNull();
  expect(abstract.querySelectorAll('.katex-display')).toHaveLength(2);
  expect(abstract.querySelector('[data-slot="search-highlight"]')).toHaveTextContent('Maps');
  expect(abstract.querySelector('[data-slot="search-highlight"] math')).not.toBeNull();
  expect(abstract).toHaveTextContent('Costs $10 to $20 and \\$5.');
  expect(abstract).toHaveTextContent('$\\badcommand{x}$');
  expect(abstract).toHaveTextContent('$incomplete.');
  expect(abstract).toHaveTextContent('$\\includegraphics{https://example.org/image}$');
  expect(abstract.querySelector('img')).toBeNull();
});

/** Verify the row metadata lists ordered authors before the journal metadata. */
async function showsAuthorsBeforeJournal(): Promise<void> {
  registerArticleDialogHandlers();
  await renderArticleCard({ ...SAFE_ARTICLE, authors: ['Ada Lovelace', 'Grace Hopper'] });
  const subtitle = screen
    .getByRole('button', { name: /^查看文章详情：/ })
    .querySelector('[data-slot="article-list-meta"]');
  expect(subtitle?.textContent).toMatch(/^Ada Lovelace; Grace Hopper.*Journal of Tests/);
}

/** Verify missing authors leave the existing journal metadata available. */
async function showsJournalWithoutAuthors(authors: Article['authors']): Promise<void> {
  registerArticleDialogHandlers();
  await renderArticleCard({ ...SAFE_ARTICLE, authors });
  const subtitle = screen
    .getByRole('button', { name: /^查看文章详情：/ })
    .querySelector('[data-slot="article-list-meta"]');
  expect(subtitle?.textContent).toMatch(/^Journal of Tests/);
}

/** Verify text selection and a sibling selection checkbox do not open article details. */
async function keepsSelectionSeparateFromOpening(): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  await renderWithQuery(
    <AuthProvider>
      <ArticleDialogCard
        article={SAFE_ARTICLE}
        dbName="fixture.sqlite"
        leading={<input type="checkbox" aria-label="选择文章" />}
      />
    </AuthProvider>,
    { url: WORKSPACE_URL },
  );

  const selection = window.getSelection();
  selection?.removeAllRanges();
  const range = document.createRange();
  range.selectNodeContents(screen.getByText('Selectable title'));
  selection?.addRange(range);
  expect(selection?.toString()).toBe('Selectable title');
  try {
    fireEvent.click(screen.getByText('Selectable title'), { detail: 1 });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  } finally {
    selection?.removeAllRanges();
  }
  const checkbox = screen.getByRole('checkbox', { name: '选择文章' });
  await user.click(checkbox);
  expect(checkbox).toBeChecked();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
}

/**
 * Verify surviving copy actions and all online actions use stable LitRadar routes.
 */
async function copiesArticleValuesAndUsesStableActionRoutes(): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  await renderArticleCard(SAFE_ARTICLE);

  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();

  expect(screen.queryByRole('link', { name: '查看详情' })).not.toBeInTheDocument();
  const abstractLink = await screen.findByRole('link', { name: '查看摘要页' });
  expect(abstractLink).toHaveAttribute(
    'href',
    'http://localhost/api/articles/9223361829786301001/abstract?db=fixture.sqlite',
  );
  const fulltextLink = screen.getByRole('link', { name: '获取全文' });
  expect(fulltextLink).toHaveAttribute(
    'href',
    'http://localhost/api/articles/9223361829786301001/fulltext?db=fixture.sqlite',
  );
  for (const link of [abstractLink, fulltextLink]) {
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
  }

  expect(screen.queryByText('引用与链接')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制 GB/T 7714' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制 BibTeX' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制 DOI' })).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '复制文章标题' }));
  expect(writeText).toHaveBeenLastCalledWith('Selectable title');
  expect(screen.getByRole('button', { name: '复制文章标题' })).toHaveAttribute('data-copied');
  expect(screen.queryByText('文章标题已复制。')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '复制信息' }));
  expect(writeText).toHaveBeenLastCalledWith(
    [
      '标题：Selectable title',
      '作者：Ada Lovelace',
      '期刊：Journal of Tests',
      '日期：2024-05-17',
      'DOI: 10.1000/example',
      'DOI 链接：https://doi.org/10.1000/example',
    ].join('\n'),
  );
  expect(screen.getByRole('button', { name: '已复制' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '已复制' })).toHaveAttribute('data-copied');
  expect(document.querySelector('[data-article-access-state="ready"]')).not.toBeNull();
  expect(document.querySelector('[data-article-favorite-state="ready"]')).not.toBeNull();
  expect(screen.queryByText('文章信息已复制。')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
}

/**
 * Verify stored metadata is never exposed as a direct external-link action.
 */
async function doesNotExposeStoredOrDirectExternalLinks(): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  await renderArticleCard({
    ...SAFE_ARTICLE,
    article_id: '9223361829786301099',
    doi: 'javascript:alert(1)',
  });

  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  expect(await screen.findByRole('dialog')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制 DOI' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '打开 DOI' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: '打开永久链接' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '复制永久链接' })).not.toBeInTheDocument();
}

/** Verify details list bibliographic metadata, journal ratings, and retraction notices. */
async function showsBibliographicMetadata(): Promise<void> {
  registerArticleDialogHandlers();
  server.use(
    http.get('http://localhost/api/journals/9223361829786300301', ({ request }) => {
      expect(new URL(request.url).searchParams.get('db')).toBe('fixture.sqlite');
      return HttpResponse.json({
        journal_id: '9223361829786300301',
        catalog_id: 'issn-1234-5678',
        title: 'Journal of Tests',
        title_aliases: [],
        issn: '1234-5678',
        eissn: '8765-4321',
        issns: ['1234-5678'],
        area: 'Management',
        has_articles: true,
        abs_rating: '4*',
        utd_rating: 'UTD24',
        fms_rating: null,
        fmscn_rating: 'A',
      });
    }),
  );
  const user = userEvent.setup();
  await renderArticleCard({
    ...SAFE_ARTICLE,
    volume: '12',
    number: '3',
    start_page: '101',
    end_page: '120',
    pmid: '123456',
    retraction_dois: ['10.1000/retraction'],
  });

  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  const dialog = await screen.findByRole('dialog');
  const notice = within(dialog).getByRole('note', { name: '撤稿提醒' });
  expect(notice).toHaveTextContent('此文章已被撤稿');
  expect(notice).toHaveTextContent('10.1000/retraction');

  expect(
    within(dialog).getByText('Journal of Tests • 第 12 卷, 第 3 期 • 2024-05-17'),
  ).toBeInTheDocument();
  expect(within(dialog).getByText('101–120')).toBeInTheDocument();
  expect(within(dialog).getByText('123456')).toBeInTheDocument();
  expect(await within(dialog).findByText('1234-5678 / 8765-4321')).toBeInTheDocument();
  expect(
    within(dialog)
      .getAllByRole('term')
      .map((term) => term.textContent),
  ).toEqual(['页码', 'ISSN', '期刊评级', '学科领域', 'DOI', 'PMID']);
  expect(within(dialog).getByText('UTD24')).toBeInTheDocument();
  expect(within(dialog).getByText('4*')).toBeInTheDocument();
  expect(within(dialog).queryByText('FMS')).not.toBeInTheDocument();
  expect(within(dialog).getByText('Management')).toBeInTheDocument();
  expect(within(dialog).queryByRole('link', { name: /10\.1000/ })).not.toBeInTheDocument();
}

/** Verify clipboard rejection remains visible as an accessible error. */
async function reportsCopyFailure(): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: vi.fn().mockRejectedValue(new Error('clipboard denied')) },
  });
  await renderArticleCard(SAFE_ARTICLE);

  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  await user.click(screen.getByRole('button', { name: '复制文章标题' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('复制失败，请手动选择文本复制。');
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
}

/** Verify the CNKI setup action preserves route state and closes article details first. */
async function opensDataSourceSettingsWithoutDialogStacking(): Promise<void> {
  registerArticleDialogHandlers();
  server.use(
    http.get('http://localhost/api/articles/:articleId/access', articleLoginRequiredResponse),
  );
  const user = userEvent.setup();
  await renderArticleCard(SAFE_ARTICLE);

  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  const settingsLink = await screen.findByRole('link', { name: '去设置登录' });
  expect(settingsLink).toHaveAttribute('href', '/?view=favorites&folder=4&settings=data-sources');
  window.addEventListener('click', preventDocumentNavigation, { once: true });

  await user.click(settingsLink);
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

/**
 * Verify a failed access lookup is visible and a later dialog mount recovers through refetch.
 */
async function recoversArticleAccessAfterReopening(): Promise<void> {
  registerArticleDialogHandlers();
  let requestCount = 0;
  server.use(
    http.get('http://localhost/api/articles/:articleId/access', () => {
      requestCount += 1;
      if (requestCount === 1) {
        return HttpResponse.json({ detail: 'temporary access failure' }, { status: 503 });
      }
      return articleAccessResponse();
    }),
  );
  const user = userEvent.setup();
  await renderArticleCard(SAFE_ARTICLE);

  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
  const failedAccess = await screen.findByRole('button', { name: '访问状态失败' });
  expect(failedAccess).toHaveAttribute('title', 'temporary access failure');
  expect(document.querySelector('[data-article-access-state="error"]')).not.toBeNull();
  expect(screen.queryByRole('link', { name: '获取全文' })).not.toBeInTheDocument();

  await user.click(screen.getByRole('button', { name: '关闭' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));

  expect(await screen.findByRole('link', { name: '获取全文' })).toBeInTheDocument();
  expect(requestCount).toBe(2);
}

/**
 * Keep unavailable metadata visible without copying a presentation label as a real title.
 *
 * @param title - Missing source-title representation.
 */
async function showsMissingTitleWithoutCopyingPlaceholder(title: Article['title']): Promise<void> {
  registerArticleDialogHandlers();
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
  const article = { ...SAFE_ARTICLE, title };
  await renderArticleCard(article);
  const label = '标题缺失 · DOI: 10.1000/example';
  const trigger = screen.getByRole('button', {
    name: new RegExp(String.raw`^查看文章详情：\s*${label}`),
  });
  expect(trigger).toHaveTextContent(label);
  await user.click(trigger);
  expect(await screen.findByRole('dialog')).toHaveAccessibleName(
    /^标题缺失 · DOI: 10\.1000\/example/,
  );
  expect(screen.getByRole('button', { name: '复制文章标题' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: '复制信息' }));
  expect(writeText).toHaveBeenCalledOnce();
  expect(writeText.mock.calls[0][0]).toContain('标题：缺失');
  expect(writeText.mock.calls[0][0]).toContain('DOI: 10.1000/example');
  expect(writeText.mock.calls[0][0]).not.toContain(label);
  expect(article.title).toBe(title);
  await user.click(screen.getByRole('button', { name: '关闭' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

/** Verify closing pending details cancels access work and reopening starts a fresh lookup. */
async function cancelsArticleAccessAfterClosing(): Promise<void> {
  registerArticleDialogHandlers();
  const signals: AbortSignal[] = [];
  let releaseFirstRequest: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    releaseFirstRequest = resolve;
  });
  server.use(
    http.get('http://localhost/api/articles/:articleId/access', async ({ request }) => {
      signals.push(request.signal);
      if (signals.length === 1) await pending;
      return articleAccessResponse();
    }),
  );
  const user = userEvent.setup();
  await renderArticleCard(SAFE_ARTICLE);
  try {
    await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
    await waitFor(() => expect(signals).toHaveLength(1));
    expect(signals[0].aborted).toBe(false);
    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(signals[0].aborted).toBe(true);
    await user.click(screen.getByRole('button', { name: /^查看文章详情：/ }));
    expect(await screen.findByRole('link', { name: '获取全文' })).toBeInTheDocument();
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);
    expect(screen.queryByRole('button', { name: '访问状态失败' })).not.toBeInTheDocument();
  } finally {
    await act(async () => {
      releaseFirstRequest?.();
      await pending;
    });
  }
}

describe('article dialog workflow', () => {
  test('cancels pending access requests when details close', cancelsArticleAccessAfterClosing);
  test('shows ordered authors before the journal in the card subtitle', showsAuthorsBeforeJournal);
  test('highlights search terms in the opened details', highlightsSearchTermsInDetails);
  test.each<{ authors: Article['authors'] }>([
    { authors: undefined },
    { authors: null },
    { authors: [] },
  ])('keeps journal metadata with authors $authors', ({ authors }) =>
    showsJournalWithoutAuthors(authors),
  );
  test.each(['', '   ', null])(
    'shows a missing title without copying a placeholder: %s',
    showsMissingTitleWithoutCopyingPlaceholder,
  );
  test(
    'keeps text and checkbox selection separate from opening details',
    keepsSelectionSeparateFromOpening,
  );
  test(
    'keeps card text selectable and supports named open and close controls',
    opensAndClosesAccessibleDialog,
  );
  test(
    'copies article values and uses stable online action routes',
    copiesArticleValuesAndUsesStableActionRoutes,
  );
  test('does not expose stored or direct external links', doesNotExposeStoredOrDirectExternalLinks);
  test('reports clipboard rejection as an accessible error', reportsCopyFailure);
  test('shows bibliographic metadata, ratings, and retractions', showsBibliographicMetadata);
  test(
    'opens data-source settings without stacking dialogs',
    opensDataSourceSettingsWithoutDialogStacking,
  );
  test('recovers article access after reopening', recoversArticleAccessAfterReopening);
});
