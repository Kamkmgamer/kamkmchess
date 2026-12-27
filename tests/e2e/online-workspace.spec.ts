import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

/**
 * The online workspace (KHA-74, UX-03, UX-04).
 *
 * The build under test has no online service, so the online surfaces stay
 * closed. The test proves that the surface is reachable, that the closed
 * surfaces offer no entry, and that the offline game survives the visit.
 */
test('the online workspace is reachable and keeps the offline game intact', async ({ page }) => {
  await page.goto('/play?online=1');
  await expect(page.getByRole('region', { name: 'Chess match board' })).toBeVisible();
  await page.getByRole('button', { name: 'Play online' }).click();
  await expect(page.getByRole('region', { name: 'Online play' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New play' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Games', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Profile and history' })).toBeVisible();
  // The queue is closed, so the entry actions are unavailable.
  await page.getByRole('button', { name: 'New play' }).click();
  await expect(page.getByRole('button', { name: 'Play yourself' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Watch agent' })).toBeDisabled();
  // The offline game is untouched by the visit.
  await page.getByRole('button', { name: 'Close online play' }).click();
  await expect(page.getByRole('region', { name: 'Chess match board' })).toBeVisible();
});

test('the offline game never shows the online entry without the deliberate switch', async ({ page }) => {
  await page.goto('/play');
  await expect(page.getByRole('region', { name: 'Chess match board' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Play online' })).toHaveCount(0);
});

test('the online workspace fits a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/play?online=1');
  // On a phone the destinations live in the menu drawer, not the topbar.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('dialog', { name: 'Menu' }).getByRole('button', { name: 'Play online' }).click();
  await expect(page.getByRole('region', { name: 'Online play' })).toBeVisible();
  await expectNoOverflow(page);
  await page.getByRole('button', { name: 'Close online play' }).click();
  await expect(page.getByRole('region', { name: 'Chess match board' })).toBeVisible();
  await expectNoOverflow(page);
});

test('the offline game keeps its draw and resign icons', async ({ page }) => {
  await page.goto('/play');
  const draw = page.getByRole('button', { name: 'Agree a draw' });
  const resign = page.getByRole('button', { name: 'Resign game' });
  await expect(draw).toBeVisible();
  await expect(resign).toBeVisible();
  // The actions are icon-only: they carry a name and a hover label, never a
  // visible button text.
  expect(await draw.textContent()).toBe('');
  expect(await draw.getAttribute('title')).toBe('Agree a draw');
  expect(await resign.getAttribute('title')).toBe('Resign game');
  // A draw needs an explicit confirmation.
  await draw.click();
  await expect(page.getByRole('heading', { name: 'Agree a draw?' })).toBeVisible();
});

test('the online workspace actions keep an accessible name and a visible focus', async ({ page }) => {
  await page.goto('/play?online=1');
  await page.getByRole('button', { name: 'Play online' }).click();
  const newPlay = page.getByRole('button', { name: 'New play' });
  await expect(newPlay).toBeVisible();
  await expect(newPlay).toHaveText('New game');
  await newPlay.focus();
  const outline = await newPlay.evaluate(element => {
    const style = getComputedStyle(element);
    return `${style.outlineStyle}:${style.outlineWidth}`;
  });
  expect(outline).not.toBe('none:0px');
});
