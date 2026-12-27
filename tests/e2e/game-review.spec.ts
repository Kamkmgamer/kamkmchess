import { expect, test } from '@playwright/test';
import { recapCheckpoint } from '../support/recap.js';

test('opens a completed game for analysis and navigates its reviewed moves', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = recapCheckpoint();
  await page.route('**/v1/mcp?watch=review-fixture*', route => route.fulfill({ json: {
    gameId: 'review-fixture', status: 'completed', fen: checkpoint.rules.currentFen,
    moves: checkpoint.rules.moves.map(move => move.san), players: { white: 'White', black: 'Black' },
    clock: { whiteMs: 90000, blackMs: 90000, incrementMs: 0, activeSeat: null },
    result: { kind: 'win', winner: 'black', reason: 'checkmate' }, watch_url: '/play/agent?watch=review-fixture',
  } }));
  await page.goto('/play/agent?watch=review-fixture');
  await page.getByRole('button', { name: 'Review game', exact: true }).click();
  const review = page.getByRole('region', { name: 'Game review' });
  await expect(review.getByRole('heading', { name: 'Game summary' })).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: testInfo.outputPath('review-summary-screen-dark.png'), fullPage: true });
  await review.getByRole('button', { name: 'Start reviewing', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('review-moves-screen-dark.png'), fullPage: true });
  await review.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(review.getByText('Find the move Stockfish prefers.')).toBeVisible();
  await review.getByRole('button', { name: 'Show best line', exact: true }).click();
  await expect(review.getByText('Possible continuation')).toBeVisible();
  await expect(review.getByText(/^Showing the position after/)).toBeVisible();
  await review.getByRole('button', { name: 'First position', exact: true }).click();
  await expect(review.getByRole('heading', { name: 'Game summary' })).toBeVisible();
  await review.getByRole('button', { name: 'Next move', exact: true }).click();
  await expect(review.getByRole('heading', { name: '1.f3' })).toBeVisible();
  await review.getByRole('button', { name: 'Last move', exact: true }).click();
  await expect(review.getByRole('heading', { name: '2...Qh4#' })).toBeVisible();

  // Move verdict colors adapt dynamically to the active theme and appearance (even across tabs via storage sync).
  const readBadgeColors = () => page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const pill = document.querySelector('.verdict-pill');
    const square = document.querySelector('.review-square-badge');
    return {
      best: root.getPropertyValue('--grade-best').trim(),
      blunder: root.getPropertyValue('--grade-blunder').trim(),
      tricky: root.getPropertyValue('--grade-tricky').trim(),
      pillBg: pill ? getComputedStyle(pill).backgroundColor : '',
      squareBg: square ? getComputedStyle(square).backgroundColor : '',
    };
  });
  const switchTheme = (theme: string, appearance: 'light' | 'dark') => page.evaluate(
    ([nextTheme, nextAppearance]) => {
      const value = JSON.stringify({ theme: nextTheme, appearance: nextAppearance });
      localStorage.setItem('kamkmchess.theme.v1', value);
      window.dispatchEvent(new StorageEvent('storage', { key: 'kamkmchess.theme.v1', newValue: value }));
    },
    [theme, appearance] as const,
  );
  const screenDark = await readBadgeColors();
  await switchTheme('t3-chat', 'dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 't3-chat');
  const chatDark = await readBadgeColors();
  await page.screenshot({ path: testInfo.outputPath('review-moves-t3-chat-dark.png'), fullPage: true });
  await switchTheme('ocean', 'light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ocean');
  await expect(page.locator('html')).toHaveAttribute('data-appearance', 'light');
  const oceanLight = await readBadgeColors();
  await page.screenshot({ path: testInfo.outputPath('review-moves-ocean-light.png'), fullPage: true });
  await review.getByRole('tab', { name: 'Summary', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('review-summary-ocean-light.png'), fullPage: true });
  expect(chatDark.best).not.toBe(screenDark.best);
  expect(chatDark.tricky).not.toBe(screenDark.tricky);
  expect(oceanLight.best).not.toBe(chatDark.best);
  expect(oceanLight.pillBg).not.toBe(screenDark.pillBg);
  expect(oceanLight.squareBg).not.toBe(screenDark.squareBg);

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await review.getByRole('button', { name: 'Close review', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review game', exact: true })).toBeVisible();
});

test('shares a game review over MCP for live coding-agent walkthrough and comments', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = recapCheckpoint();
  await page.route('**/v1/mcp?watch=agent-review-fixture*', route => route.fulfill({ json: {
    gameId: 'agent-review-fixture', status: 'completed', fen: checkpoint.rules.currentFen,
    moves: checkpoint.rules.moves.map(move => move.san), players: { white: 'White', black: 'Black' },
    clock: { whiteMs: 90000, blackMs: 90000, incrementMs: 0, activeSeat: null },
    result: { kind: 'win', winner: 'black', reason: 'checkmate' }, watch_url: '/play/agent?watch=agent-review-fixture',
  } }));

  // Stateful mock matching backend/mcpserver/review_http.go contract.
  const joinGate: { release: (() => void) | null; allowed: boolean; joined: boolean } = {
    release: null,
    allowed: false,
    joined: false,
  };
  let sessionState: Record<string, unknown> = {};
  await page.route('**/v1/mcp/reviews**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    if (method === 'POST' && url.pathname.endsWith('/v1/mcp/reviews')) {
      const payload = req.postDataJSON() as { focusTopic?: string; initialNote?: string };
      sessionState = {
        sessionId: 'sess-e2e-1',
        status: 'waiting',
        revision: 1,
        coachConnected: false,
        focusPly: 0,
        focusBy: 'player',
        playerPly: 0,
        coachPly: 0,
        comments: payload.initialNote ? [{
          id: 'm0', author: 'player', authorName: 'You', ply: 0, tag: 'question',
          text: payload.initialNote, createdAt: '2026-12-26T00:00:00Z',
        }] : [],
        focusTopic: payload.focusTopic ?? 'Full walkthrough',
        createdAt: '2026-12-26T00:00:00Z',
        updatedAt: '2026-12-26T00:00:00Z',
        expiresAt: '2026-12-26T04:00:00Z',
      };
      await route.fulfill({
        status: 201,
        json: { sessionId: 'sess-e2e-1', agentToken: 'rev_e2e_secret_token', playerToken: 'plr_e2e_secret', state: sessionState },
      });
      return;
    }
    if (method === 'GET' && url.pathname.includes('/v1/mcp/reviews/sess-e2e-1')) {
      if (!joinGate.allowed) {
        await new Promise<void>(resolve => {
          joinGate.release = resolve;
          setTimeout(resolve, 4000);
        });
      }
      if (joinGate.allowed && !joinGate.joined) {
        joinGate.joined = true;
        // Simulate coding agent calling join_review + focus_move on ply 3 (2.g4 blunder) with arrows & comment.
        const existingComments = (sessionState.comments as unknown[]) ?? [];
        sessionState = {
          ...sessionState,
          status: 'active',
          revision: 2,
          coachConnected: true,
          coachName: 'Claude Code',
          focusPly: 3,
          focusBy: 'coach',
          coachPly: 3,
          annotations: {
            ply: 3,
            arrows: [
              { from: 'd8', to: 'h4', color: 'red' },
              { from: 'e2', to: 'e4', color: 'green' },
            ],
            highlights: [{ square: 'e1', color: 'yellow' }],
          },
          comments: [
            ...existingComments,
            {
              id: 'm1', author: 'coach', authorName: 'Claude Code', ply: 3, tag: 'warning',
              text: '**2.g4** opens the `e1-h4` diagonal to instant checkmate. Take the center with `2.e4` or develop `2.Nc3` instead.',
              suggestedLine: '2.e4 Nf6 3.Nc3',
              arrows: [
                { from: 'd8', to: 'h4', color: 'red' },
                { from: 'e2', to: 'e4', color: 'green' },
              ],
              highlights: [{ square: 'e1', color: 'yellow' }],
              createdAt: '2026-12-26T00:00:05Z',
            },
          ],
        };
        await route.fulfill({ json: sessionState });
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
      await route.fulfill({ json: sessionState });
      return;
    }
    if (method === 'POST' && url.pathname.endsWith('/messages')) {
      const body = req.postDataJSON() as { text: string; ply: number };
      const existingComments = (sessionState.comments as unknown[]) ?? [];
      sessionState = {
        ...sessionState,
        revision: Number(sessionState.revision) + 1,
        comments: [
          ...existingComments,
          { id: 'm2', author: 'player', authorName: 'You', ply: body.ply, tag: 'question', text: body.text, createdAt: '2026-12-26T00:00:10Z' },
          {
            id: 'm3', author: 'coach', authorName: 'Claude Code', ply: body.ply, tag: 'plan',
            text: '`2.Nc3` develops with tempo and keeps the kingside solid while preparing `e4`.',
            suggestedLine: '2.Nc3 d5 3.e4',
            createdAt: '2026-12-26T00:00:12Z',
          },
        ],
        takeaways: [
          'Control the center with e4/d4 before moving flank pawns.',
          'Check for open king diagonals (e1-h4) whenever pushing f- or g-pawns.',
        ],
      };
      await route.fulfill({ json: sessionState });
      return;
    }
    if (method === 'POST' && url.pathname.endsWith('/focus')) {
      const body = req.postDataJSON() as { ply: number };
      sessionState = { ...sessionState, playerPly: body.ply, focusPly: body.ply, focusBy: 'player' };
      await route.fulfill({ json: sessionState });
      return;
    }
    if (method === 'DELETE') {
      await route.fulfill({ status: 204 });
      return;
    }
    await route.continue();
  });

  await page.goto('/play/agent?watch=agent-review-fixture');
  await page.getByRole('button', { name: 'Review game', exact: true }).click();
  const review = page.getByRole('region', { name: 'Game review' });
  await expect(review.getByRole('heading', { name: 'Game summary' })).toBeVisible({ timeout: 60_000 });

  // Open Agent Review setup view via the inspector tab
  await review.getByRole('tab', { name: 'Agent', exact: true }).click();
  await expect(review.getByRole('heading', { name: 'Agent review' })).toBeVisible();
  await review.getByRole('button', { name: 'Mistakes', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('agent-review-setup-dark.png'), fullPage: true });

  // Start live review session -> shows waiting setup with Claude Code / Codex / MCP copy rows
  await review.getByRole('button', { name: 'Start live review', exact: true }).click();
  await expect(review.getByText('Waiting for agent').first()).toBeVisible();
  await expect(review.getByRole('button', { name: 'Copy prompt', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('agent-review-waiting-dark.png'), fullPage: true });
  joinGate.allowed = true;
  joinGate.release?.();

  // Agent joins & focuses move 3 (2.g4) with teaching arrows and comment
  await expect(review.getByText('Claude Code', { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(review.getByText('3 / 4')).toBeVisible();
  await expect(review.getByText('Coach drawings on 2.g4')).toBeVisible();
  await expect(review.getByText('2.e4 Nf6 3.Nc3')).toBeVisible();
  await expect(review.getByText('Warning', { exact: true })).toBeVisible();

  // Player sends a follow-up question and receives coach reply + takeaways
  await review.getByRole('textbox', { name: /Ask coach about 2\.g4/ }).fill('What about 2.Nc3?');
  await review.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(review.getByText('What about 2.Nc3?')).toBeVisible();
  await expect(review.getByRole('heading', { name: 'Takeaways' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('agent-review-live-dark.png'), fullPage: true });

  // Switch theme to Ocean Light to verify full theme harmony
  await page.evaluate(() => {
    const value = JSON.stringify({ theme: 'ocean', appearance: 'light' });
    localStorage.setItem('kamkmchess.theme.v1', value);
    window.dispatchEvent(new StorageEvent('storage', { key: 'kamkmchess.theme.v1', newValue: value }));
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'ocean');
  await page.screenshot({ path: testInfo.outputPath('agent-review-live-ocean-light.png'), fullPage: true });

  // Verify Moves tab surfaces inline coach note preview and zero overflow on desktop & mobile
  await review.getByRole('tab', { name: /^Moves/ }).click();
  await expect(review.getByText('Reply in Agent')).toBeVisible();
  await review.getByRole('tab', { name: 'Agent' }).click();

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath('agent-review-live-mobile.png'), fullPage: true });

  await review.getByRole('button', { name: 'End', exact: true }).click();
  await expect(review.getByRole('heading', { name: 'Agent review' })).toBeVisible();
});
