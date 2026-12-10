import { expect, test } from '@playwright/test';

const FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

test('spectators chat, react and see the room from the sidebar', async ({ page }) => {
  const events: Record<string, string>[] = [];
  let sequence = 0;
  const event = (name: string, kind: string, value: string) => ({ id: `chat-fixture-spectator-${++sequence}`, kind, name, ...(kind === 'message' ? { text: value } : { emoji: value }), createdAt: new Date().toISOString() });
  events.push(event('Nadia', 'message', 'here for the Sicilian'));
  await page.route('**/v1/mcp?watch=chat-fixture*', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON() as Record<string, string>;
      const sent = event(body.name ?? 'Viewer', body.kind ?? 'message', body.kind === 'reaction' ? body.emoji ?? '' : body.text ?? '');
      events.push(sent);
      await route.fulfill({ json: { event: sent, viewers: 3, interactions: events } });
      return;
    }
    await route.fulfill({ json: {
      gameId: 'chat-fixture', fen: FEN, status: 'active', players: { white: 'White', black: 'Black' }, moves: ['e4'],
      clock: { whiteMs: 600000, blackMs: 600000, incrementMs: 0, activeSeat: 'black' }, result: null,
      viewers: 3, interactions: events, watch_url: '/play/agent?watch=chat-fixture',
    } });
  });
  await page.goto('/play/agent?watch=chat-fixture');
  // The moves stay the default view; a message from someone else marks the chat unread.
  await expect(page.getByRole('tab', { name: 'Moves' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('complementary', { name: 'Moves' })).toBeVisible();
  // The server plays a hosted game, so the local-only tools stay out, and the rows carry the turn.
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Model conversation' })).toHaveCount(0);
  await expect(page.locator('.match-status')).toBeHidden();
  await expect(page.locator('.moves-heading').getByRole('button', { name: 'Flip board' })).toBeVisible();
  await expect(page.locator('.player-row.black.active')).toContainText('to move');
  events.push(event('Rui', 'message', 'e4, of course'));
  await expect(page.getByRole('tab', { name: 'Chat, 1 new' })).toBeVisible();
  await page.getByRole('tab', { name: /^Chat/ }).click();
  const chat = page.getByRole('tabpanel', { name: /^Chat/ });
  await expect(chat.getByText('3 watching')).toBeVisible();
  await expect(chat.getByText('e4, of course')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Chat' })).toBeVisible();

  await chat.getByRole('button', { name: 'Change name, now Viewer' }).click();
  await chat.getByLabel('Name', { exact: true }).fill('Sam');
  await chat.getByLabel('Name', { exact: true }).press('Enter');
  await expect(chat.getByRole('button', { name: 'Change name, now Sam' })).toBeVisible();
  await expect(chat.getByText('Chatting as')).toHaveCount(0);
  await chat.getByLabel('Message', { exact: true }).fill('what a start');
  await chat.getByLabel('Message', { exact: true }).press('Enter');
  await expect(chat.getByLabel('Message', { exact: true })).toHaveValue('');
  await expect(chat.locator('.chat-group.own')).toContainText('what a start');
  await expect(chat.locator('.chat-group.own')).toContainText('you');

  await chat.getByRole('button', { name: 'React 🔥' }).click();
  await chat.getByRole('button', { name: 'React 🔥' }).click();
  await expect(chat.locator('.chat-reaction-run').last()).toContainText('You');
  await expect.poll(() => events.filter(item => item.kind === 'reaction').length).toBe(2);
  await expect(page.locator('.reaction-stage .reaction-floater').first()).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
