import { expect, test } from '@playwright/test';

test('imports a PGN game, opens Analysis Board, solves a Puzzle, opens Saved Games, and configures Match Series', async ({ page }) => {
  await page.goto('/play?tool=pgn');
  const pgnRegion = page.getByRole('region', { name: 'Import PGN' });
  await expect(pgnRegion).toBeVisible();
  await pgnRegion.getByRole('button', { name: 'Load Opera Game', exact: true }).click();
  await expect(pgnRegion.getByText('Paul Morphy', { exact: true })).toBeVisible();
  await expect(pgnRegion.getByText(/33 plies/)).toBeVisible();
  await pgnRegion.getByRole('button', { name: 'Open analysis', exact: true }).click();

  const analysis = page.getByRole('region', { name: 'Analysis board' });
  await expect(analysis).toBeVisible();
  await expect(analysis.getByText(/C41 · Philidor Defense/)).toBeVisible();
  await analysis.getByRole('button', { name: 'Close analysis', exact: true }).click();

  // Open Puzzles trainer and solve starter back-rank mate
  await page.goto('/play?tool=puzzles');
  const puzzles = page.getByRole('region', { name: 'Puzzles trainer' });
  await expect(puzzles).toBeVisible();
  await puzzles.getByRole('button', { name: 'Hint', exact: true }).click();
  await puzzles.getByRole('button', { name: 'Show solution', exact: true }).click();
  await expect(puzzles.getByText(/Solution:/)).toBeVisible();

  // Open Saved Games library
  await page.goto('/play?tool=library');
  await expect(page.getByRole('region', { name: 'Saved games' })).toBeVisible();

  // Open Match Series & Gauntlet
  await page.goto('/play?tool=gauntlet');
  const gauntlet = page.getByRole('region', { name: 'Match series gauntlet' });
  await expect(gauntlet).toBeVisible();
  await expect(gauntlet.getByRole('button', { name: 'Start series', exact: true })).toBeEnabled();
});

test('supports time control presets, Freestyle 960, and Stockfish strength selector in New Game setup', async ({ page }) => {
  await page.goto('/play');
  await page.getByRole('button', { name: 'New game', exact: true }).click();
  await page.getByRole('button', { name: '3 plus 2 blitz', exact: true }).click();
  await expect(page.getByLabel('Starting minutes', { exact: true })).toHaveValue('3');
  await expect(page.getByLabel('Increment seconds', { exact: true })).toHaveValue('2');

  await page.getByLabel('Black', { exact: true }).selectOption('engine');
  await expect(page.getByLabel('Engine strength', { exact: true })).toBeVisible();
  await page.getByLabel('Engine strength', { exact: true }).selectOption('1500');

  await page.getByRole('button', { name: 'Custom starting position', exact: true }).click();
  await page.getByRole('button', { name: 'Freestyle 960', exact: true }).click();
  const fenValue = await page.getByLabel('Custom starting position (six-field FEN)').inputValue();
  expect(fenValue).not.toBe('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
});

test('shows the only legal move with three analysis lines selected', async ({ page }) => {
  await page.goto('/play?tool=pgn');
  const pgn = page.getByRole('region', { name: 'Import PGN' });
  await pgn.getByRole('textbox').fill('[SetUp "1"]\n[FEN "7k/8/5KR1/8/8/8/8/8 b - - 0 17"]\n\n*');
  await pgn.getByRole('button', { name: 'Open analysis', exact: true }).click();
  const analysis = page.getByRole('region', { name: 'Analysis board' });
  await expect(analysis.getByLabel('Number of engine lines')).toHaveValue('3');
  await expect(analysis.locator('.multipv-row')).toHaveCount(1, { timeout: 30_000 });
  await expect(analysis.locator('.multipv-row')).toContainText('17...Kh7');
  await analysis.locator('.multipv-row').click();
  const variation = analysis.getByRole('table', { name: 'Variation move list' });
  await expect(variation.getByRole('rowheader')).toHaveText('17.');
  await expect(variation.getByRole('cell').nth(1)).toHaveText('Kh7');
});
