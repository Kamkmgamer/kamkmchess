import { expect, test } from '@playwright/test';
import { recapCheckpoint } from '../support/recap.js';

test('opens a completed game for analysis and navigates its reviewed moves', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const checkpoint = recapCheckpoint();
  await page.route('**/v1/mcp?watch=review-fixture', route => route.fulfill({ json: {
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
