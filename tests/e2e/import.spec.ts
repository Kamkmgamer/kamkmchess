import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const PGN = `[Event "Club night"]
[Date "2026.11.02"]
[White "alice"]
[Black "bob"]
[Result "*"]

1. e4 {[%clk 0:03:00]} e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *`;

async function openImport(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/play');
  await page.getByRole('complementary', { name: 'Main sidebar' }).getByRole('button', { name: 'Import game', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Import game', exact: true })).toBeFocused();
}

test('imports a PGN, continues it from a chosen move, and keeps the imported moves', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openImport(page);
  await page.getByLabel('PGN or game link').fill(PGN);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  const screen = page.getByRole('region', { name: 'Import game' });
  await expect(screen.getByText('alice vs bob · 2026-11-02')).toBeVisible();
  await expect(screen.getByText('8 / 8')).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`import-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });

  // Choose the position after 3.Bb5 and continue from there.
  await screen.getByRole('button', { name: 'View move 5: Bb5', exact: true }).click();
  await expect(screen.getByText('5 / 8')).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(screen.getByText('4 / 8')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await screen.getByRole('button', { name: 'Continue from here', exact: true }).click();

  const setup = page.getByRole('region', { name: 'Game settings' });
  await expect(setup.getByText('alice vs bob · after 3.Bb5')).toBeVisible();
  await expect(setup.getByRole('button', { name: 'Custom starting position', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('import-setup.png') });
  await setup.getByRole('combobox', { name: 'White', exact: true }).selectOption('human');
  await setup.getByRole('combobox', { name: 'Black', exact: true }).selectOption('human');
  await setup.getByRole('button', { name: 'Start game', exact: true }).click();

  const moves = page.getByRole('table', { name: 'Committed moves' });
  await expect(moves.getByRole('button')).toHaveCount(5);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Type a move', exact: true }).click();
  await page.getByLabel('Enter a move by coordinates').fill('g8f6');
  await page.getByRole('button', { name: 'Play move', exact: true }).click();
  await expect(moves.getByRole('button')).toHaveCount(6);
  await expect(moves.getByRole('button', { name: 'View move 6: Nf6', exact: true })).toBeVisible();

  // Undo removes the continuation but never the imported moves.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(moves.getByRole('button')).toHaveCount(5);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();

  // A video is available before the game ends.
  await expect(page.getByRole('button', { name: 'Make video', exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('imports Lichess and Chess.com links', async ({ page }) => {
  await page.route('https://lichess.org/game/export/abcdEFGH**', route => route.fulfill({ status: 200, contentType: 'application/x-chess-pgn',
    headers: { 'access-control-allow-origin': '*' }, body: '[White "lichess-white"]\n[Black "lichess-black"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1' }));
  await page.route('**/api/game-import?**', route => route.fulfill({ json: { pgn: '[White "Hikaru"]\n[Black "Opponent"]\n[Result "1-0"]\n[Termination "Hikaru won by resignation"]\n\n1. e4 c5 1-0' } }));
  await openImport(page);
  const screen = page.getByRole('region', { name: 'Import game' });
  await page.getByLabel('PGN or game link').fill('https://lichess.org/abcdEFGH/black');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(screen.getByText('lichess-white vs lichess-black · 0–1')).toBeVisible();
  await expect(screen.getByText('Black wins by checkmate')).toBeVisible();
  // A finished position cannot be continued.
  await expect(screen.getByRole('button', { name: 'Continue from here', exact: true })).toBeDisabled();
  await screen.getByRole('button', { name: 'Import another', exact: true }).click();
  await page.getByLabel('PGN or game link').fill('https://www.chess.com/game/live/97872578329');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(screen.getByText('Hikaru vs Opponent · 1–0')).toBeVisible();
  await expect(screen.getByText('White wins by resignation')).toBeVisible();
});

test('reports a PGN it cannot read', async ({ page }) => {
  await openImport(page);
  await page.getByLabel('PGN or game link').fill('1. e4 e5 2. Ke3');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  // A broken record keeps its readable moves and says where it stopped.
  await expect(page.getByText('2.Ke3 is not a legal move, so the game stops before it.')).toBeVisible();
  await page.getByRole('button', { name: 'Import another', exact: true }).click();
  await page.getByLabel('PGN or game link').fill('[Variant "Atomic"]\n\n1. e4 *');
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Only standard chess');
});

test('films a chosen range of an imported game', async ({ page }) => {
  test.setTimeout(150_000);
  await openImport(page);
  await page.getByLabel('PGN or game link').fill(PGN);
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByRole('button', { name: 'Make video', exact: true }).click();
  const recap = page.getByRole('region', { name: 'Game video' });
  await expect(recap.getByRole('button', { name: 'Export video', exact: true })).toBeVisible({ timeout: 100_000 });
  const range = recap.getByRole('group', { name: 'Moves' });
  await range.getByRole('combobox', { name: 'From', exact: true }).selectOption({ label: '2.Nf3' });
  await range.getByRole('combobox', { name: 'To', exact: true }).selectOption({ label: '3...a6' });
  await page.getByRole('slider', { name: 'Video position', exact: true }).press('Home');
  await expect(recap.locator('canvas')).toHaveAttribute('aria-label', 'From 2.Nf3');
  await page.getByRole('button', { name: 'Close video', exact: true }).click();
  // Closing the video returns to the same imported game.
  await expect(page.getByRole('region', { name: 'Import game' }).getByText('alice vs bob · 2026-11-02')).toBeVisible();
});
