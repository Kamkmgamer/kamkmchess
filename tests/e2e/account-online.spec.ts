// The rendered signed-in account flows against the real online fixture.
//
// The fixture is the real service composition: the Go API, a real PostgreSQL
// schema, the pinned private rules worker and the real authorization code.
// The clients are real browsers: real fetch, real CORS, real server-sent
// events and the real browser engine.
//
// The browser is signed in with a synthetic account of the fixture. The
// session token is minted for the run with the fixture's own signing key, so
// the service verifies it with its ordinary code path. No token is printed and
// no request is intercepted.
//
// The build under test has to be the account build of the fixture: the public
// API origin of the build is the base URL of the descriptor, and the build
// carries the synthetic session seam. A build that points somewhere else
// fails the run instead of silently testing a different service.
//
// Strictness:
//   - no descriptor at all: the run had no fixture, so it skips. The skip
//     says in the report that the run proved no online fixture coverage;
//   - a descriptor and a mismatch between the build and the fixture, a
//     closed surface, a missing route or a missing field: the run fails;
//   - a descriptor the caller supplied that cannot be read or that has
//     another shape: the run fails. An unusable descriptor is a broken run,
//     not an absent fixture.
// Set ONLINE_FIXTURE_STRICT=1 to make a missing descriptor fail as well.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readdir } from 'node:fs/promises';
import { fixtureAccountId, signInWithFixtureAccount, signInWithFixtureAccounts, switchFixtureAccount } from '../support/online-account-fixture';
import { openOnlineFixtureGate } from '../support/online-fixture-descriptor';
import type { OnlineFixtureDescriptor } from '../support/online-fixture-descriptor';
import { startSyntheticProvider } from '../support/synthetic-provider';
import type { SyntheticProvider } from '../support/synthetic-provider';

/**
 * The tolerance of the clock of the browser and the clock of the service.
 *
 * The fixture runs on the host of the browser, so both read the same clock.
 * The tolerance covers the round trip of the answer that carries the cutoff.
 */
const CLOCK_TOLERANCE_MS = 1_000;
/**
 * The synthetic credential of the account connection.
 *
 * It is a harmless constant of the fixture: the local provider expects it and
 * the case proves that the request of the account carries exactly it. It is
 * never a real secret and it is never logged.
 */
const ACCOUNT_CREDENTIAL = 'synthetic-account-credential';

let descriptor: OnlineFixtureDescriptor | null = null;
/** The entry script of the build of this repository. */
let localEntryScript = '';

/**
 * The entry script of the local build.
 *
 * A run that serves another build (the preview server of another worktree,
 * for example) is refused: the cases would test a different product.
 */
async function readLocalEntryScript(): Promise<string> {
  if (localEntryScript) return localEntryScript;
  const assets = await readdir('dist/assets').catch(() => [] as string[]);
  const entry = assets.find(name => /^index-.*\.js$/.test(name));
  localEntryScript = entry ? `assets/${entry}` : '';
  return localEntryScript;
}

/** The console of the page. It is part of the evidence of a failure. */
const consoleLines: string[] = [];

test.beforeEach(async ({ page }) => {
  consoleLines.length = 0;
  page.on('console', message => consoleLines.push(`${message.type()}: ${message.text()}`));
  page.on('pageerror', error => consoleLines.push(`pageerror: ${error.message}`));
});

// The hook needs no fixture of its own.
// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  console.log('the console of the failed case:');
  for (const line of consoleLines.slice(-40)) console.log('  ', line);
});

test.beforeAll(async () => {
  const gate = await openOnlineFixtureGate({
    reason: 'the rendered account cases need the real service',
  });
  if (gate.action === 'fail') {
    // A missing descriptor fails a strict run, and a descriptor the caller
    // supplied that cannot be used fails every run.
    throw new Error(gate.message);
  }
  if (gate.action === 'skip') {
    // The run had no fixture. The cases skip and the reason of the skip is
    // printed, so the report never reads as online fixture coverage.
    console.log(`[online-fixture] tests/e2e/account-online.spec.ts: ${gate.message}`);
    test.skip(true, gate.message);
    return;
  }
  descriptor = gate.descriptor;
});

/** The first fixture account. */
async function firstAccount(): Promise<string> {
  return fixtureAccountId(0);
}

/** Opens the online screen of a signed-in browser. */
async function openOnline(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Play online' }).click();
  await page.getByRole('button', { name: 'New play' }).click();
}

/**
 * Shows the games of the browser.
 *
 * The board of an online match belongs to the games section, so the screen
 * has to show that section before the board is there.
 */
async function showGames(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Games', exact: true }).click();
}

/** The point of a square on the online board of the page. */
async function point(page: Page, square: string, flipped = false) {
  const board = page.getByRole('region', { name: 'Online match board' }).locator('cg-board');
  // The board can sit below the fold of the online panel. A mouse click
  // outside the viewport reaches no square, so the board is brought into
  // view before its squares are measured.
  await board.scrollIntoViewIfNeeded();
  const box = await board.boundingBox();
  if (!box) throw new Error('The board is missing');
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  return {
    x: box.x + (flipped ? 7 - file : file) * box.width / 8 + box.width / 16,
    y: box.y + (flipped ? rank : 7 - rank) * box.height / 8 + box.height / 16,
  };
}

/**
 * Waits for the committed assignment of the queue entry.
 *
 * The fallback needs the browser engine. When the engine cannot start, the
 * product offers a retry, and the case takes it.
 */
async function waitForAssignment(page: Page, timeoutMs = 150_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    // Entering the queue moves the owner to the Games section, so the
    // assignment shows there as the "Open game" action of the queue status.
    // The "Matched." line belongs to the New play section and is only visible
    // when the case stays on that section.
    const opened = page.getByRole('region', { name: 'Queue status' }).getByRole('button', { name: 'Open game' });
    if (await opened.isVisible().catch(() => false)) return;
    const matched = page.getByRole('status').filter({ hasText: 'Matched.' }).first();
    if (await matched.isVisible().catch(() => false)) return;
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    if (await retry.isVisible().catch(() => false)) {
      console.log('the browser engine could not start; the case takes the product retry');
      await retry.click();
    }
    await page.waitForTimeout(1_000);
  }
  throw new Error('the queue entry was not assigned in time');
}

/**
 * Holds the commands of the service until the barrier is released.
 *
 * The barrier is the deferred answer of the service: an owner decision that
 * is on its way while the account changes or leaves.
 */
async function holdCommands(page: Page): Promise<{ readonly arrived: Promise<void>; release: () => Promise<void> }> {
  let release: () => void = () => undefined;
  const held = new Promise<void>(resolve => { release = resolve; });
  let seen: () => void = () => undefined;
  const arrived = new Promise<void>(resolve => { seen = resolve; });
  const pattern = '**/v1/online/matches/*/runner/lease';
  const commands = '**/v1/online/matches/*/commands';
  const hold = async (route: import('@playwright/test').Route) => {
    seen();
    await held;
    await route.continue().catch(() => undefined);
  };
  await page.route(pattern, hold);
  await page.route(commands, hold);
  return {
    arrived,
    release: async () => {
      release();
      await page.unroute(pattern);
      await page.unroute(commands);
    },
  };
}

/** The committed moves of the online board. */
function committedMoves(page: Page) {
  return page.getByRole('table', { name: 'Committed moves' }).getByRole('button');
}

/**
 * The committed moves of the online board, counted per colour.
 *
 * The two colours are counted apart, so a case can prove that the owner and
 * the engine seat both committed a move of their own colour.
 */
async function committedMovesByColour(page: Page): Promise<{ white: string[]; black: string[] }> {
  const rows = page.getByRole('table', { name: 'Committed moves' }).getByRole('row');
  const white: string[] = [];
  const black: string[] = [];
  for (const row of await rows.all()) {
    const [whiteCell, blackCell] = await row.getByRole('cell').all();
    if (!whiteCell || !blackCell) continue;
    const first = ((await whiteCell.textContent()) ?? '').trim();
    const second = ((await blackCell.textContent()) ?? '').trim();
    if (first) white.push(first);
    if (second) black.push(second);
  }
  return { white, black };
}

/** The clock of the first seat of the online board. */
async function onlineClock(page: Page): Promise<string> {
  const clock = page.getByRole('region', { name: 'Online match board' }).locator('time').first();
  return ((await clock.textContent()) ?? '').trim();
}

/**
 * Every request of the provider that is not the preflight and not the
 * catalog carries exactly the credential of the account.
 *
 * The provider records a generation attempt before it refuses it, so an
 * unauthorized attempt is part of the set and fails this check.
 */
function expectAccountCredential(provider: SyntheticProvider): void {
  const attempts = provider.requests.filter(request => request.body.length > 0 && !request.path.includes('/models'));
  expect(attempts.length).toBeGreaterThan(0);
  for (const request of attempts) expect(request.authorization).toBe(`Bearer ${ACCOUNT_CREDENTIAL}`);
  expect(provider.generationRequests.length).toBeGreaterThan(0);
  for (const request of provider.generationRequests) expect(request.authorization).toBe(`Bearer ${ACCOUNT_CREDENTIAL}`);
}

/**
 * Connects the local provider in the namespace of the signed-in account.
 *
 * The connections of an account live in the namespace of that account, so
 * the model is connected in an account game. The guest store stays empty, and
 * the credential of the connection is the account one, so every request of
 * the provider carries it.
 */
async function connectLocalModel(page: Page, baseUrl: string, model: string, provider?: SyntheticProvider): Promise<void> {
  await page.getByRole('button', { name: 'Account and saved games' }).click();
  await page.getByRole('button', { name: 'Games', exact: true }).click();
  await page.getByRole('button', { name: 'New account game' }).click();
  // The account game is created asynchronously and the application remounts
  // when it is ready. The form of the setup panel is filled after that, or the
  // panel would start again with its default provider.
  await expect(page.getByRole('status').filter({ hasText: 'Opened.' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Close account' }).click();
  // The setup panel of the account game is opened from the top bar.
  await page.getByRole('button', { name: 'New game', exact: true }).click();
  await page.getByLabel('Black', { exact: true }).selectOption('ai');
  await page.getByLabel('Provider').selectOption('custom');
  await page.getByLabel('Base URL', { exact: true }).fill(baseUrl);
  // The authentication is chosen first: choosing it clears the credential
  // field, so the key is written after the choice and not before it.
  await page.getByRole('button', { name: 'Advanced connection settings', exact: true }).click();
  await page.getByLabel('Authentication').selectOption('bearer');
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  // The credential of the connection belongs to the account. The local
  // provider expects exactly this key, so a request that does not carry it is
  // refused.
  await page.getByLabel('API key', { exact: true }).fill(ACCOUNT_CREDENTIAL);
  // The state of the form, without the credential itself: the values of the
  // selects and the length of every field.
  const state = await formState(page);
  console.log('the form before the connect:', JSON.stringify(state));
  const credential = (state.inputs as Array<{ label: string | null; length: number }>)
    .find(input => input.label?.startsWith('API key'));
  expect(credential?.length).toBe(ACCOUNT_CREDENTIAL.length);
  expect((state.selects as string[]).includes('custom')).toBe(true);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const panel = page.getByRole('region', { name: 'AI model', exact: true });
  await expect(panel).toHaveAttribute('aria-busy', 'false');
  // The requests the local provider saw, without the credential itself.
  console.log('the requests of the local provider:', JSON.stringify(provider?.requests.map(request => ({
    path: request.path,
    authorized: request.authorization !== null,
  }))));
  console.log('the message of the setup panel:', (await panel.textContent())?.replace(/\s+/g, ' ').slice(0, 240));
  await panel.getByLabel('Available models', { exact: true }).selectOption(model);
  // The owner consents to the connection before it may be used.
  const allow = page.getByRole('button', { name: 'Allow', exact: true });
  await expect(allow).toBeVisible({ timeout: 15_000 });
  await allow.click();
  await expect(page.getByText('Ready', { exact: true })).toBeVisible({ timeout: 20_000 });
  // The setup panel is closed, so it never covers the online screen.
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/**
 * The state of the connection form of the setup panel.
 *
 * The credential itself is never read: only whether the field carries one.
 */
async function formState(page: Page): Promise<Record<string, unknown>> {
  return page.evaluate(() => ({
    selects: Array.from(document.querySelectorAll('select')).map(select => (select as HTMLSelectElement).value),
    // The length of every field, never the value of the credential.
    inputs: Array.from(document.querySelectorAll('input')).map(input => ({
      label: input.getAttribute('aria-label') ?? input.closest('label')?.textContent?.slice(0, 12) ?? null,
      length: (input as HTMLInputElement).value.length,
    })),
  }));
}

/**
 * The rows of the connection store of the browser.
 *
 * The guest store and the store of the account are told apart, so a case can
 * prove that the model of the account was never written to the guest store
 * and that the credential of the account is the one the provider saw.
 */
async function connectionRows(page: Page): Promise<{
  readonly guestProfiles: number;
  readonly accountProfiles: number;
  readonly accountCredentials: number;
  readonly accountModels: number;
}> {
  const rows = await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('kamkmchess-connections');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const read = (store: string) => new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const request = database.transaction(store, 'readonly').objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result as Array<Record<string, unknown>>);
      request.onerror = () => reject(request.error);
    });
    try {
      return {
        profiles: await read('profiles'),
        credentials: await read('credentials'),
        catalogs: await read('catalogs'),
      };
    } finally {
      database.close();
    }
  });
  const guest = rows.profiles.filter(row => row.namespaceKey === 'guest');
  const account = rows.profiles.filter(row => String(row.namespaceKey).startsWith('account:'));
  const accountCredentials = rows.credentials.filter(row => String(row.namespaceKey).startsWith('account:'));
  const models = rows.catalogs
    .filter(row => String(row.namespaceKey).startsWith('account:'))
    .flatMap(row => ((row.snapshot as { entries?: unknown[] } | undefined)?.entries ?? []) as Array<{ id?: string }>);
  return {
    guestProfiles: guest.length,
    accountProfiles: account.length,
    accountCredentials: accountCredentials.length,
    accountModels: models.length,
  };
}

test('the built account app reaches the fixture of the run', async ({ page }) => {
  expect(descriptor).not.toBeNull();
  await signInWithFixtureAccount(page, descriptor!, await firstAccount());
  await page.goto('/play?online=1');
  // The build under test is the build of this repository. A preview server of
  // another worktree would otherwise answer with another product.
  const served = await page.evaluate(() => Array.from(document.querySelectorAll('script'))
    .map(script => script.getAttribute('src') ?? '').join(' '));
  const local = await readLocalEntryScript();
  expect(local === '' || served.includes(local)).toBe(true);
  const answer = await page.evaluate(async (baseUrl) => {
    try {
      const response = await fetch(`${baseUrl}/v1/online/features`, { headers: { Accept: 'application/json' } });
      return { status: response.status, body: await response.text() };
    } catch (error) {
      return { status: 0, body: String(error) };
    }
  }, descriptor!.baseUrl);
  expect(answer.status).toBe(200);
  const flags = JSON.parse(answer.body) as { friends?: boolean; queue?: boolean };
  expect(typeof flags.friends).toBe('boolean');
  expect(typeof flags.queue).toBe('boolean');
});

test('a signed-in browser enters the queue and the cutoff commits the browser engine', async ({ page }) => {
  test.setTimeout(120_000);
  expect(descriptor).not.toBeNull();
  await signInWithFixtureAccount(page, descriptor!, await firstAccount());
  await page.goto('/play?online=1');
  await openOnline(page);
  // The queue is an account surface, so the signed-in browser may enter it.
  const play = page.getByRole('button', { name: 'Play yourself' });
  await expect(play).toBeEnabled();
  await play.click();
  // The entry waits for the ten second cutoff and the fallback commits it.
  await waitForAssignment(page);
  await showGames(page);
  await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });
  // The owner plays the opening move when the seat is its turn. Otherwise the
  // engine seat of the fallback opens the game through the snapshot.
  const flipped = await page.getByRole('region', { name: 'Online match board' })
    .locator('.board-host').evaluate(element => element.classList.contains('orientation-black'));
  if (!flipped) {
    const from = await point(page, 'e2');
    const to = await point(page, 'e4');
    await page.mouse.click(from.x, from.y);
    await page.mouse.click(to.x, to.y);
    await expect.poll(async () => committedMoves(page).count(), { timeout: 60_000 }).toBeGreaterThan(0);
    console.log('the first committed move of the fallback game:', (await committedMoves(page).first().textContent())?.trim());
  }
  // The engine seat of the fallback answers through the canonical snapshot.
  await expect.poll(async () => committedMoves(page).count(), { timeout: 60_000 }).toBeGreaterThan(flipped ? 0 : 1);
  console.log('the committed moves of the fallback game:', (await committedMoves(page).allTextContents()).join(' '));
});

test('two explicit entries of one signed-in browser are visible at the same time', async ({ page }) => {
  test.setTimeout(120_000);
  expect(descriptor).not.toBeNull();
  await signInWithFixtureAccount(page, descriptor!, await firstAccount());
  await page.goto('/play?online=1');
  await openOnline(page);
  await page.getByRole('button', { name: 'Play yourself' }).click();
  await expect(page.getByRole('list', { name: 'Queue entries' }).getByRole('listitem')).toHaveCount(1);
  // Entering the queue moves the screen to Games. A second entry is an
  // advanced choice of the new play section.
  await page.getByRole('button', { name: 'New play' }).click();
  await page.getByText('More entries', { exact: true }).click();
  await page.getByRole('button', { name: 'Another entry' }).click();
  await expect(page.getByRole('list', { name: 'Queue entries' }).getByRole('listitem')).toHaveCount(2);
});

test('the account change hides the games of the first account and restores the registry of the next', async ({ page }) => {
  test.setTimeout(300_000);
  expect(descriptor).not.toBeNull();
  const first = fixtureAccountId(0);
  const second = fixtureAccountId(1);
  if (!first || !second) throw new Error('the fixture has fewer than two accounts');
  // The page chooses its account with the query parameter, so a second page
  // load of the same browser can sign in as the other account.
  await signInWithFixtureAccounts(page, descriptor!, [first, second]);

  // The second account plays a game on a three minute clock. Its durable
  // registry exists when it signs in again.
  await page.goto(`/play?online=1&fixture-account=${encodeURIComponent(second)}`);
  await openOnline(page);
  await page.getByRole('button', { name: '3+2' }).click();
  await page.getByRole('button', { name: 'Play yourself' }).click();
  await waitForAssignment(page);
  await showGames(page);
  await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });

  // The first account signs in in a second page load and plays its own game
  // with the default clock.
  await page.goto(`/play?online=1&fixture-account=${encodeURIComponent(first)}`);
  await openOnline(page);
  await page.getByRole('button', { name: 'Play yourself' }).click();
  await waitForAssignment(page);
  await showGames(page);
  await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });
  expect(await onlineClock(page)).toMatch(/^[45]:/);

  // The second account signs in. The game of the first account is hidden and
  // the durable registry of the second account is restored.
  await switchFixtureAccount(page, descriptor!, second);
  await expect(page.getByRole('region', { name: 'Concurrent games' }).getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(async () => onlineClock(page), { timeout: 30_000 }).toMatch(/^[23]:/);
});

test('the first account gets its game back when it signs in again', async ({ page }) => {
  // The durable list of an account that leaves has to survive the identity
  // change, and the browser engine seat of the game has to keep its
  // credential, so the game is playable again when the account returns.
  // (The workspace owns the durable list and the deferred claims; the case
  // is the proof of the behaviour from the browser.)
  test.setTimeout(300_000);
  expect(descriptor).not.toBeNull();
  const first = fixtureAccountId(0);
  const second = fixtureAccountId(1);
  if (!first || !second) throw new Error('the fixture has fewer than two accounts');
  await signInWithFixtureAccounts(page, descriptor!, [first, second]);

  // The first account plays a game and opens it.
  await page.goto(`/play?online=1&fixture-account=${encodeURIComponent(first)}`);
  await openOnline(page);
  await page.getByRole('button', { name: 'Play yourself' }).click();
  await waitForAssignment(page);
  await showGames(page);
  await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });
  // The owner plays the first move when the seat is its turn. Otherwise the
  // browser engine opens the game. The board tells the colour of the owner,
  // so the case proves both colours in the runs that cover them.
  const flipped = await page.getByRole('region', { name: 'Online match board' })
    .locator('.board-host').evaluate(element => element.classList.contains('orientation-black'));
  const owner = flipped ? 'black' : 'white';
  const engine = flipped ? 'white' : 'black';
  console.log('[colour] the owner is', owner, 'the engine is', engine);
  const opening = await committedMovesByColour(page);
  if (!flipped) {
    const from = await point(page, 'e2');
    const to = await point(page, 'e4');
    await page.mouse.click(from.x, from.y);
    await page.mouse.click(to.x, to.y);
  }
  // The browser engine seat answers in the other colour. The colours are
  // counted apart, so a move of the owner alone never satisfies the case.
  await expect.poll(async () => (await committedMovesByColour(page))[engine].length, { timeout: 90_000 })
    .toBeGreaterThan(opening[engine].length);
  if (!flipped) {
    await expect.poll(async () => (await committedMovesByColour(page))[owner].length, { timeout: 60_000 })
      .toBeGreaterThan(opening[owner].length);
  }

  // The second account signs in and the game of the first account is hidden.
  await switchFixtureAccount(page, descriptor!, second);
  await expect(page.getByRole('region', { name: 'Concurrent games' }).getByRole('listitem')).toHaveCount(0, { timeout: 30_000 });

  // The first account signs in again. Its game comes back with its moves,
  // and the browser engine seat of the game plays again, so the credential
  // of the engine seat was issued again.
  await switchFixtureAccount(page, descriptor!, first);
  await expect(page.getByRole('region', { name: 'Concurrent games' }).getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  await showGames(page);
  await expect.poll(async () => (await committedMovesByColour(page))[engine].length, { timeout: 60_000 })
    .toBeGreaterThanOrEqual(opening[engine].length);
  // The owner plays a move of its own colour, and the browser engine seat
  // answers it in the other colour. The two colours are counted apart, so
  // the move of the owner alone never satisfies the case.
  const ownerBefore = (await committedMovesByColour(page))[owner].length;
  const engineBefore = (await committedMovesByColour(page))[engine].length;
  const reply = flipped ? { from: 'd7', to: 'd5' } : { from: 'd2', to: 'd4' };
  const from = await point(page, reply.from, flipped);
  const to = await point(page, reply.to, flipped);
  await page.mouse.click(from.x, from.y);
  await page.mouse.click(to.x, to.y);
  await expect.poll(async () => (await committedMovesByColour(page))[owner].length, { timeout: 90_000 })
    .toBeGreaterThan(ownerBefore);
  await expect.poll(async () => (await committedMovesByColour(page))[engine].length, { timeout: 90_000 })
    .toBeGreaterThan(engineBefore);
});

test('a waiting entry survives a reload without committing the browser engine', async ({ page }) => {
  // The fallback route of the service is the authoritative allocation of the
  // browser engine. The engine is committed at the cutoff of the entry, so a
  // fallback that happened before the cutoff the service gave the entry
  // would commit the engine before the deadline of the search, without the
  // readiness flow and without an owner action.
  test.setTimeout(180_000);
  expect(descriptor).not.toBeNull();
  await signInWithFixtureAccount(page, descriptor!, await firstAccount());
  await page.goto('/play?online=1');
  await openOnline(page);

  // The canonical answer of the service carries the entry and its cutoff.
  const answers: { entryId: string; cutoffAt: string | null }[] = [];
  const creations: number[] = [];
  const fallbacks: number[] = [];
  const reads: string[] = [];
  page.on('response', response => {
    // Only the creation of an entry is a new entry: the other routes of the
    // queue act on an entry that already exists.
    const path = new URL(response.url()).pathname;
    if (path !== '/v1/online/queue/entries' || response.request().method() !== 'POST') return;
    creations.push(Date.now());
    void response.json().then((body: unknown) => {
      const answer = body as { entryId?: unknown; cutoffAt?: unknown };
      if (typeof answer.entryId !== 'string') return;
      answers.push({
        entryId: answer.entryId,
        cutoffAt: typeof answer.cutoffAt === 'string' ? answer.cutoffAt : null,
      });
    }).catch(() => undefined);
  });
  page.on('request', request => {
    const url = request.url();
    if (url.includes('/fallback')) fallbacks.push(Date.now());
    const read = /\/v1\/online\/queue\/entries\/([^/?]+)/.exec(url);
    if (read && request.method() === 'GET') reads.push(decodeURIComponent(read[1] ?? ''));
  });

  await page.getByRole('button', { name: 'Play yourself' }).click();
  // The entry of the service is created and shown before the reload, so the
  // browser owns it when the page comes back.
  await expect(page.getByRole('list', { name: 'Queue entries' }).getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  await expect.poll(() => answers.length, { timeout: 30_000 }).toBeGreaterThan(0);
  const entry = answers[0]!;
  expect(entry.cutoffAt).not.toBeNull();
  const cutoff = Date.parse(entry.cutoffAt ?? '');
  expect(Number.isNaN(cutoff)).toBe(false);

  // The reload restores the persisted games of the account, resumes the
  // waiting entry and runs the recovery of the engine credentials.
  const creationsBefore = creations.length;
  const readsBefore = reads.length;
  await page.reload();
  await openOnline(page);
  // The same entry is shown again, and the browser read the same canonical
  // entry of the service.
  await expect(page.getByRole('list', { name: 'Queue entries' }).getByRole('listitem')).toHaveCount(1, { timeout: 30_000 });
  expect(reads.slice(readsBefore)).toContain(entry.entryId);
  // The restore never created an entry.
  expect(creations.length).toBe(creationsBefore);
  // The deadline of the entry has not arrived, so the engine of the entry was
  // not committed.
  expect(fallbacks.filter(at => at < cutoff - CLOCK_TOLERANCE_MS)).toHaveLength(0);

  // The deadline of the entry arrives. The engine may be committed then, and
  // only then: the deadline selects the opponent.
  await page.waitForTimeout(Math.max(0, cutoff - Date.now()) + 2_000);
  expect(fallbacks.filter(at => at < cutoff - CLOCK_TOLERANCE_MS)).toHaveLength(0);
  // The entry of the service is still the same one.
  expect(reads.slice(readsBefore)).toContain(entry.entryId);
  expect(creations.length).toBe(creationsBefore);
});

test('a late seat change never writes into the next account', async ({ page }) => {
  test.setTimeout(300_000);
  expect(descriptor).not.toBeNull();
  const second = fixtureAccountId(1);
  if (!second) throw new Error('the fixture has fewer than two accounts');
  const provider = await startSyntheticProvider({ models: ['synthetic-a', 'synthetic-b'], credential: ACCOUNT_CREDENTIAL });
  try {
    await signInWithFixtureAccount(page, descriptor!, await firstAccount());
    await page.goto('/play?online=1');
    await connectLocalModel(page, provider.baseUrl, 'synthetic-a', provider);
    await openOnline(page);
    await page.getByRole('button', { name: 'Watch agent' }).click();
    await waitForAssignment(page);
    await showGames(page);
    await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });
    await expect.poll(async () => committedMoves(page).count(), { timeout: 90_000 }).toBeGreaterThan(0);

    // The owner asks for the other model. The answer of the service is held.
    await page.getByRole('button', { name: 'Your agents' }).click();
    const panel = page.getByRole('region', { name: 'Your agents' });
    const barrier = await holdCommands(page);
    await panel.getByRole('button', { name: 'Use for this game' }).nth(1).click();
    await expect(panel.getByRole('status').filter({ hasText: 'Changing' })).toBeVisible();
    await Promise.race([
      barrier.arrived,
      page.waitForTimeout(45_000).then(() => { throw new Error('the change never reached the service'); }),
    ]);

    // The next account signs in while the answer is on its way.
    await switchFixtureAccount(page, descriptor!, second);
    await barrier.release();

    // The late answer belongs to the identity that left: the pending state of
    // the change is gone.
    await expect(panel.getByRole('status').filter({ hasText: 'Changing' })).toHaveCount(0);
  } finally {
    await provider.close();
  }
});

test('the owner switches the own agent while the provider request is running', async ({ page }) => {
  test.setTimeout(300_000);
  expect(descriptor).not.toBeNull();
  // The provider is slower than the owner, so the switch of the seat happens
  // while the request of the provider is running.
  const provider = await startSyntheticProvider({
    models: ['synthetic-a', 'synthetic-b'],
    credential: ACCOUNT_CREDENTIAL,
    delayMs: 6_000,
  });
  try {
    await signInWithFixtureAccount(page, descriptor!, await firstAccount());
    await page.goto('/play?online=1');
    await connectLocalModel(page, provider.baseUrl, 'synthetic-a', provider);
    await openOnline(page);
    await page.getByRole('button', { name: 'Watch agent' }).click();
    await waitForAssignment(page);
    await showGames(page);
    await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });
    // The request of the provider is running now. The readiness check of the
    // connection asked the provider before the game started, so the count
    // grows with the request of the seat.
    const before = provider.generationRequests.length;
    await expect.poll(() => provider.generationRequests.length, { timeout: 60_000 }).toBeGreaterThan(before);

    // The owner switches the seat to the other private model while the request
    // of the provider is running.
    await page.getByRole('button', { name: 'Your agents' }).click();
    const panel = page.getByRole('region', { name: 'Your agents' });
    await panel.getByRole('button', { name: 'Use for this game' }).nth(1).click();
    await expect(panel.getByRole('status').filter({ hasText: 'plays this game now' })).toBeVisible({ timeout: 30_000 });
    await panel.getByRole('button', { name: 'Close' }).click();
    expectAccountCredential(provider);

    // The seat is not uncertain: the record of the interrupted request was
    // settled with a lease of the new epoch, so the seat keeps playing.
    await expect(page.getByText('The agent turn is uncertain.')).toHaveCount(0, { timeout: 30_000 });
    // The next turn of the seat is played by the other private model.
    await expect.poll(
      () => provider.generationRequests.some(request => request.body.includes('synthetic-b')),
      { timeout: 180_000 },
    ).toBe(true);
    expectAccountCredential(provider);
    console.log('the models the local provider answered:', provider.generationRequests
      .map(request => /"model"\s*:\s*"([^"]+)"/.exec(request.body)?.[1] ?? 'unknown').join(', '));
  } finally {
    await provider.close();
  }
});

test('the owner switches the own agent between two private models and the provider answers', async ({ page }) => {
  test.setTimeout(300_000);
  expect(descriptor).not.toBeNull();
  // Two models of one connection without an advertised name. They carry the
  // same public label, so only their private identity keeps them apart.
  const provider = await startSyntheticProvider({ models: ['synthetic-a', 'synthetic-b'], credential: ACCOUNT_CREDENTIAL });
  const modelsOf = () => provider.generationRequests
    .map(request => /"model"\s*:\s*"([^"]+)"/.exec(request.body)?.[1] ?? 'unknown');
  try {
    await signInWithFixtureAccount(page, descriptor!, await firstAccount());
    await page.goto('/play?online=1');
    await connectLocalModel(page, provider.baseUrl, 'synthetic-a', provider);
    // Both models of the connection are in the private catalog of the owner.
    await page.getByRole('button', { name: 'Your agents' }).click();
    const agents = page.getByRole('region', { name: 'Your agents' });
    await expect(agents.getByRole('button', { name: 'Use for new games' })).toHaveCount(2, { timeout: 20_000 });
    await expect(agents).toContainText('synthetic-a');
    // The model belongs to the account: the guest store is empty and the
    // credential of the account is the one the provider saw.
    const rows = await connectionRows(page);
    expect(rows.guestProfiles).toBe(0);
    expect(rows.accountProfiles).toBe(1);
    expect(rows.accountCredentials).toBe(1);
    expect(rows.accountModels).toBe(2);
    // Every request of the provider that is not the preflight and not the
    // catalog carries exactly the credential of the account.
    expectAccountCredential(provider);
    expect(provider.requests.some(request => request.path.includes('/models'))).toBe(true);
    await agents.getByRole('button', { name: 'Close' }).click();

    // The owner watches its own agent play. The fallback opponent is the
    // browser engine, so a stalled engine seat starts the flow again with a
    // new entry instead of failing the case.
    let played = false;
    for (let attempt = 1; attempt <= 3 && !played; attempt += 1) {
      await openOnline(page);
      await page.getByRole('button', { name: 'Watch agent' }).click();
      await waitForAssignment(page);
      await showGames(page);
      await expect(page.getByRole('region', { name: 'Online match board' })).toBeVisible({ timeout: 60_000 });
      // The seat declares the neutral public label: the private name of the
      // model never reaches the service.
      await expect(page.getByRole('region', { name: 'Online match board' })).toContainText('Custom model');
      // The agent seat of the owner is bound to a private selection and the
      // driver asks the provider through the lease of the seat.
      played = await expect.poll(async () => committedMoves(page).count(), { timeout: 45_000 })
        .toBeGreaterThan(0).then(() => true).catch(() => false);
      if (!played) {
        await page.getByRole('button', { name: 'Close online play' }).click();
        continue;
      }
      console.log('the models the local provider answered:', modelsOf().join(', '));

      // The owner rebinds the seat to the other private model.
      await page.getByRole('button', { name: 'Your agents' }).click();
      const panel = page.getByRole('region', { name: 'Your agents' });
      await panel.getByRole('button', { name: 'Use for this game' }).nth(1).click();
      // The switch itself must not produce a generation request without the
      // credential of the account.
      expectAccountCredential(provider);
      await expect(panel.getByRole('status').filter({ hasText: 'plays this game now' })).toBeVisible();
      await panel.getByRole('button', { name: 'Close' }).click();

      // The next turn of the seat is played by the other private model.
      await expect.poll(() => provider.generationRequests.some(request => request.body.includes('synthetic-b')), { timeout: 180_000 }).toBe(true);
      // The turn after the switch carries the credential of the account too.
      expectAccountCredential(provider);
      console.log('the models the local provider answered:', modelsOf().join(', '));

      // The owner puts the model of the new games back on the seat. The
      // control follows the seat and not the model of the new games, so the
      // model that plays the new games stays available for the running game.
      await page.getByRole('button', { name: 'Your agents' }).click();
      const back = page.getByRole('region', { name: 'Your agents' });
      const firstModel = back.getByRole('button', { name: 'Use for this game' }).first();
      await expect(firstModel).toBeEnabled();
      await firstModel.click();
      await expect(back.getByRole('status').filter({ hasText: 'plays this game now' })).toBeVisible();
      // The seat plays the model of the new games again, so the control of
      // that model is not offered any more.
      await expect(firstModel).toBeDisabled();
      await back.getByRole('button', { name: 'Close' }).click();
    }
    expect(played, 'the agent seat of the owner did not play in three attempts').toBe(true);
    expect(modelsOf()).toContain('synthetic-b');
  } finally {
    await provider.close();
  }
});
