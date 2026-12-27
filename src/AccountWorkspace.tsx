import { IconButton } from './ui/Icon.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { accountGameDatabaseName, createAccountSession, createIndexedDbAccountData, readClerkRuntimeConfig } from './accounts/index.js';
import type { AccountIdentity, AccountSession, GuestGameSummary, IdentityFence } from './accounts/index.js';
import { createCloudCoordination, createCloudSyncManager, createIndexedDbCloudLocal, GoCloudClient, readCloudRuntimeConfig } from './cloud/index.js';
import { openGameStore } from './storage/index.js';
import type { ControllerSnapshotV1 } from './controller/index.js';
import type { ModelSelection } from './controller/index.js';
import { App } from './ui/App.js';
import { AccountPanel } from './ui/AccountPanel.js';
import { ProfilePanel } from './ui/ProfilePanel.js';
import { MatchComposition } from './ui/match-composition.js';
import type { LocalGameSession } from './ui/match-composition.js';
import { createProfileClient } from './profile/client.js';
import { seedDefaultPublicName } from './profile/seed.js';
import { createOwnerSwitches } from './online/owner-switches.js';
import type { GuestSeatBinding } from './profile/client.js';
import { createProfileIdentityTracker } from './profile/identity.js';
import type { ProfileIdentityBinding, ProfileIdentityTracker } from './profile/identity.js';
import { createParticipantSession } from './online/session.js';
import type { ParticipantSession } from './online/session.js';
import { createOnlineComposition } from './online/composition.js';
import type { OnlineComposition } from './online/composition.js';
import type { ConnectionNamespace } from './providers/connections/index.js';
import { createAgentReadinessCheck } from './online/agent-readiness.js';
import type { OnlineAgentCheck } from './online/readiness.js';
import { createBrowserEnginePreparation } from './online/engine-preparation.js';
import { OpponentService } from './opponents/index.js';
import { fetchProvider } from './providers/transport.js';
import { agentServiceForNamespace } from './accounts/agent-services.js';
import type { GuestOnlineCredential } from './online/auth.js';
import { publicConfig } from './public-config.js';
import './account-workspace.css';

/**
 * The compile-time flag of the synthetic account session.
 *
 * The build defines the constant, so the branch that loads the bridge is
 * removed from an ordinary bundle instead of only being switched off.
 */
declare const __KAMKM_TEST_SESSION__: boolean;

interface WorkspaceView {
  /** The online composition of the guest workspace. */
  readonly online?: OnlineComposition | null;
  readonly composition: MatchComposition;
  readonly initialSession: LocalGameSession;
  readonly initialSnapshot: ControllerSnapshotV1;
}

const repositories = createIndexedDbAccountData();
const accountCompositions = new Map<string, MatchComposition>();
const retiringCompositions = new Map<string, Promise<void>>();

async function releaseAccountCompositions(keep?: MatchComposition): Promise<void> {
  const pending = [...retiringCompositions.values()];
  for (const [key, composition] of accountCompositions) {
    if (composition === keep) continue;
    accountCompositions.delete(key);
    const retirement = composition.dispose().finally(() => retiringCompositions.delete(key));
    retiringCompositions.set(key, retirement);
    pending.push(retirement);
  }
  await Promise.all(pending);
}

/** Mounted only by an explicitly configured account build. Guest startup stays local. */
export function AccountWorkspace(initialView: WorkspaceView) {
  const [accountPage, setAccountPage] = useState<'account' | 'games' | 'profile' | null>(null);
  const [gamePage, setGamePage] = useState(0);
  const [guestView] = useState(initialView);
  const guestResumeView = useRef(guestView);
  const [session, setSession] = useState<AccountSession | null>(null);
  const [identity, setIdentity] = useState<AccountIdentity | null>(null);
  const [guestCredential, setGuestCredential] = useState<GuestOnlineCredential | null>(null);
  const [view, setView] = useState<WorkspaceView>(guestView);
  const [games, setGames] = useState<readonly GuestGameSummary[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [conflicts, setConflicts] = useState<Record<string, { revision: number; epoch: number }>>({});
  const activeRequests = useRef(new Set<AbortController>());
  const accountSession = useRef<AccountSession | null>(null);
  const participantSession = useRef<ParticipantSession | null>(null);
  const identityGeneration = useRef(0);
  const activeView = useRef(view);
  const profileIdentities = useRef<ProfileIdentityTracker | null>(null);
  const identityRef = useRef<AccountIdentity | null>(null);
  /**
   * The namespace of the connections of the active identity.
   *
   * The namespace is resolved when a request needs it, so the connections of
   * the signed-in account are used and the guest connections of another
   * identity never are.
   */
  const resolveNamespace = useCallback((): ConnectionNamespace => {
    const active = identityRef.current;
    return active ? { kind: 'account', accountId: active.accountId } : { kind: 'guest' };
  }, []);
  /**
   * The provider service of the active identity.
   *
   * The service resolves the connection, the credential and the disclosure of
   * its namespace, so the diagnostic of an account reads the connections of
   * that account and never the guest ones.
   */
  const accountServices = useRef(new Map<string, Promise<OpponentService>>());
  const resolveOpponentService = useCallback((namespace: ConnectionNamespace): OpponentService | Promise<OpponentService> | null => {
    if (namespace.kind === 'guest') return guestView.composition.opponentService;
    const known = accountServices.current.get(namespace.accountId);
    if (known) return known;
    const created = guestView.composition.connectionStore.then((connections) => new OpponentService({
      connections,
      namespace,
      fetch: fetchProvider,
    }));
    accountServices.current.set(namespace.accountId, created);
    return created;
  }, [guestView]);
  const guestCredentialRef = useRef<GuestOnlineCredential | null>(null);
  const [profileIdentity, setProfileIdentity] = useState<ProfileIdentityBinding | null>(null);
  // The account composition owns the online surface while an account is
  // signed in. The guest composition keeps the surface reachable while the
  // browser is signed out.
  const guestOnline = initialView.online ?? null;
  const [accountOnline, setAccountOnline] = useState<OnlineComposition | null>(null);
  const onlineRef = useRef<OnlineComposition | null>(null);
  useEffect(() => { activeView.current = view; }, [view]);

  useEffect(() => {
    const requests = activeRequests.current;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    let unsubscribeParticipant: (() => void) | undefined;
    let initialized: AccountSession | null = null;
    const clearProfileIdentity = () => {
      if (cancelled) return;
      identityRef.current = null;
      const identities = profileIdentities.current;
      if (identities) setProfileIdentity(identities.update(null, guestCredentialRef.current));
    };
    void (async () => {
      const credentials = await guestView.composition.connectionStore;
      const fence: IdentityFence = {
        async fencePendingRequests() {
          clearProfileIdentity();
          identityGeneration.current += 1;
          for (const request of activeRequests.current) request.abort();
          activeRequests.current.clear();
          await releaseAccountCompositions();
        },
        clearInMemoryIdentity() { if (!cancelled) { setIdentity(null); clearProfileIdentity(); } },
        hidePrivateViews() { if (!cancelled) { setGames([]); setView(guestResumeView.current); } },
      };
      let created: AccountSession;
      if (__KAMKM_TEST_SESSION__) {
        // A fixture build signs in with the synthetic session of the local
        // fixture. The bridge is only reachable in a build that was flagged
        // for it, it reads the identity from the page and it never acts for a
        // service that is not the local fixture.
        const { createTestAccountSession } = await import('./accounts/test-session.js');
        created = createTestAccountSession({ credentials, fence, apiBaseUrl: publicConfig.apiBaseUrl });
      } else {
        created = await createAccountSession({
          config: readClerkRuntimeConfig({ publishableKey: publicConfig.clerkPublishableKey }),
          credentials,
          fence,
        });
      }
      if (cancelled) { created.dispose(); return; }
      initialized = created;
      accountSession.current = created;
      setSession(created);
      // The online workspace follows the *active* identity. A signed-out
      // browser keeps the guest composition, a signed-in browser uses the
      // account composition, and the superseded one is suspended so it never
      // keeps a heartbeat or a provider request alive.
      const applyIdentity = (next: AccountIdentity | null) => {
        if (cancelled) return;
        if (!next || !publicConfig.apiBaseUrl) {
          onlineRef.current?.dispose();
          onlineRef.current = null;
          setAccountOnline(null);
          guestOnline?.resume();
          return;
        }
        if (onlineRef.current) {
          // The identity changed under the same composition. The composition
          // fences the previous identity and restores the durable games of the
          // new one, so the browser follows the account that is signed in now.
          onlineRef.current.resume();
          onlineRef.current.resumeMatches();
          guestOnline?.suspend();
          return;
        }
        // The browser engine and the own-agent check are browser-owned. The
        // service never sees a provider credential and never runs an engine.
        const enginePreparation = createBrowserEnginePreparation();
        const checkModel = async (selection: ModelSelection): Promise<OnlineAgentCheck> => {
          // The check runs in the namespace of the identity that is signed in
          // now, with the service of that namespace.
          const namespace = resolveNamespace();
          const service = agentServiceForNamespace({
            guest: guestView.composition.opponentService,
            account: resolveOpponentService(namespace),
          }, namespace);
          if (!service) return { ready: false, detail: 'The account has no model connections yet.' };
          const check = createAgentReadinessCheck({
            opponentService: service,
            connectionStore: guestView.composition.connectionStore,
            resolveNamespace: () => namespace,
          });
          return check(selection);
        };
        const composition = createOnlineComposition({
          baseUrl: publicConfig.apiBaseUrl,
          accountSession: created,
          prepareEngine: () => enginePreparation.prepare(),
          checkModel,
          connectionStore: guestView.composition.connectionStore,
          resolveNamespace,
        });
        onlineRef.current = composition;
        setAccountOnline(composition);
        void composition.loadFeatures();
        composition.resumeMatches();
        guestOnline?.suspend();
      };
      // The profile surface is bound to the signed-in account and to the
      // guest seat this browser holds. A new account makes a new binding and
      // fences the old one, so a call started under the previous account is
      // settled and discarded instead of publishing under the new one.
      const identities = createProfileIdentityTracker();
      profileIdentities.current = identities;
      const publishIdentity = () => {
        if (cancelled) return;
        setProfileIdentity(identities.update(identityRef.current, guestCredentialRef.current));
      };
      // The account subscription is registered first, so a session change
      // reaches the binding before the participant session reports it.
      unsubscribe = created.subscribe((next) => {
        if (cancelled) return;
        identityGeneration.current += 1;
        for (const request of activeRequests.current) request.abort();
        identityRef.current = next;
        setIdentity(next);
        setGames([]);
        setConflicts({});
        setView(guestResumeView.current);
        setRevision((value) => value + 1);
        publishIdentity();
        applyIdentity(next);
      });
      applyIdentity(created.identity);
      // The participant session holds the guest seat credential, if this
      // browser controls one. It never merges into the signed-in account.
      const participants = createParticipantSession({ accountSession: created });
      participantSession.current = participants;
      unsubscribeParticipant = participants.subscribe((state) => {
        if (cancelled) return;
        const credential = state.credential;
        guestCredentialRef.current = credential && credential.kind === 'guest' ? credential : null;
        setGuestCredential(guestCredentialRef.current);
        publishIdentity();
      });
    })().catch((error: unknown) => { if (!cancelled) setMessage(errorText(error)); });
    return () => {
      cancelled = true;
      unsubscribe?.();
      unsubscribeParticipant?.();
      participantSession.current?.dispose();
      participantSession.current = null;
      onlineRef.current?.dispose();
      onlineRef.current = null;
      initialized?.dispose();
      identityGeneration.current += 1;
      for (const request of requests) request.abort();
      // Disposing the workspace fences every profile call that is still in
      // flight, so a pending answer settles instead of hanging.
      profileIdentities.current?.dispose();
      profileIdentities.current = null;
      identityRef.current = null;
      guestCredentialRef.current = null;
      void releaseAccountCompositions().catch(() => undefined);
    };
  }, [guestOnline, guestView, resolveNamespace, resolveOpponentService]);

  // The public profile client. It needs the service origin and the identity
  // binding it acts for; without them there is no profile surface to show.
  // The client is bound to the binding, so a new account makes a new client
  // and the old one can never answer for the new account.
  const profileClient = useMemo(() => {
    if (!publicConfig.apiBaseUrl || !profileIdentity?.account) return null;
    return createProfileClient({ baseUrl: publicConfig.apiBaseUrl, identity: profileIdentity });
  }, [profileIdentity]);

  // The public name starts from the account itself, so a profile never asks
  // for a setup step before it has a name anybody can see. The seed runs once
  // per signed-in identity and stays quiet: a failure changes nothing, and the
  // next sign-in tries again.
  const seededIdentities = useRef(new Set<string>());
  useEffect(() => {
    if (!profileClient || !identity) return;
    const user = session?.client?.user;
    if (!user || user.id !== identity.accountId) return;
    const key = `${identity.accountId}:${profileIdentity?.generation ?? 0}`;
    if (seededIdentities.current.has(key)) return;
    seededIdentities.current.add(key);
    void seedDefaultPublicName(profileClient, user).catch(() => undefined);
  }, [profileClient, identity, session, profileIdentity]);

  // The site owner's online switches. The service refuses every account that
  // is not an owner, and the panel then shows nothing.
  const ownerSwitches = useMemo(() => {
    const account = profileIdentity?.account;
    if (!publicConfig.apiBaseUrl || !account) return null;
    return createOwnerSwitches({ baseUrl: publicConfig.apiBaseUrl, token: () => account.token() });
  }, [profileIdentity]);

  // The guest seat this browser controls, when there is one.
  const guestSeat = useMemo<GuestSeatBinding | null>(
    () => (guestCredential ? { matchId: guestCredential.matchId, seat: guestCredential.seat } : null),
    [guestCredential],
  );

  /**
   * What the profile page shows.
   *
   * A signed-out browser and a browser in the middle of a session change ask
   * for a sign-in. Only a build without a service origin says that the
   * profile service is not configured.
   */
  /** Starts the sign-in from a surface outside the account page. */
  const signIn = session?.enabled && !identity
    ? () => { void session.signInWithGoogle().catch(() => setAccountPage('account')); }
    : undefined;

  const profileSurface = !publicConfig.apiBaseUrl
    ? <p>The profile service is not configured.</p>
    : !session
      ? <p role="status">Loading…</p>
      : profileClient
        ? <ProfilePanel key={profileIdentity?.generation ?? 'signed-out'} client={profileClient} guestSeat={guestSeat} historyBaseUrl={publicConfig.apiBaseUrl} />
        : <section className="profile-signed-out" aria-labelledby="profile-signed-out-title">
          <h2 id="profile-signed-out-title">Your profile</h2>
          <p>Sign in to choose a public name and avatar, and to keep your online record and finished games in one place.</p>
          {session.enabled
            ? <button className="button primary" type="button" onClick={signIn ?? (() => setAccountPage('account'))}>Sign in</button>
            : <p>Accounts are not available on this site. You can still play friends as a guest.</p>}
        </section>;

  useEffect(() => {
    if (!identity) return;
    let current = true;
    void repositories.listAccountGames(identity.accountId).then((next) => {
      if (current) setGames(next);
    }).catch((error: unknown) => { if (current) setMessage(errorText(error)); });
    return () => { current = false; };
  }, [identity, revision]);

  async function compositionFor(accountId: string, generation: number, gameId?: string): Promise<MatchComposition> {
    const databaseName = gameId ? await repositories.resolveActiveGameDatabaseName(accountId, gameId) : accountGameDatabaseName(accountId);
    const cacheKey = JSON.stringify([accountId, databaseName]);
    await retiringCompositions.get(cacheKey);
    if (accountSession.current?.identity?.accountId !== accountId || identityGeneration.current !== generation) {
      throw new Error('The signed-in account changed. Open the workspace again.');
    }
    let composition = accountCompositions.get(cacheKey);
    if (!composition) {
      composition = new MatchComposition({
        namespace: { kind: 'account', accountId },
        registryScope: JSON.stringify({ namespace: { kind: 'account', accountId }, databaseName }),
        accountGames: repositories,
        gameStore: openGameStore({ databaseName, syncConfigured: true }),
        connectionStore: guestView.composition.connectionStore,
      });
      accountCompositions.set(cacheKey, composition);
    }
    return composition;
  }

  async function openAccountGame(gameId?: string, fromLibrary = false) {
    if (!identity) {
      if (fromLibrary) throw new Error('Sign in to open this game.');
      return;
    }
    const owner = identity.accountId;
    const generation = identityGeneration.current;
    setBusy(true);
    try {
      if (activeView.current.composition.namespace.kind === 'guest') {
        await guestView.composition.suspend();
        const guestSession = await guestView.composition.openActiveGame();
        guestResumeView.current = { composition: guestView.composition, initialSession: guestSession, initialSnapshot: await guestSession.controller.reconcile() };
      } else await activeView.current.composition.suspend();
      const selectedId = gameId ?? window.localStorage.getItem(`kamkmchess.active-game.v1:account:${encodeURIComponent(owner)}`) ?? undefined;
      if (selectedId && await createIndexedDbCloudLocal({ accountId: owner, games: repositories }).pendingTakeoverAdoption(selectedId)) {
        throw new Error('This game has an unfinished cloud takeover. Use Sync game to finish recovery before opening it.');
      }
      const composition = await compositionFor(owner, generation, selectedId);
      const initialSession = gameId ? await composition.openSavedGame(gameId) : await composition.openActiveGame();
      const initialSnapshot = await initialSession.controller.reconcile();
      if (accountSession.current?.identity?.accountId !== owner || identityGeneration.current !== generation) return;
      await releaseAccountCompositions(composition);
      if (accountSession.current?.identity?.accountId !== owner || identityGeneration.current !== generation) return;
      activeView.current = { composition, initialSession, initialSnapshot };
      setView({ composition, initialSession, initialSnapshot });
      setMessage('Account game opened. AI connections must be configured separately for this account.');
    } catch (error) {
      if (fromLibrary) throw error;
      if (identityGeneration.current === generation) setMessage(errorText(error));
    }
    finally { setBusy(false); }
  }

  async function openGuestWorkspace() {
    setBusy(true);
    try {
      await releaseAccountCompositions();
      const initialSession = await guestView.composition.openActiveGame();
      const initialSnapshot = await initialSession.controller.reconcile();
      const next = { composition: guestView.composition, initialSession, initialSnapshot };
      guestResumeView.current = next;
      activeView.current = next;
      setView(next);
      setMessage('Guest workspace opened. Account games remain separate.');
    } catch (error) { setMessage(errorText(error)); }
    finally { setBusy(false); }
  }

  async function syncGame(gameId: string, action: 'sync' | 'takeover' = 'sync') {
    if (!identity || !publicConfig.apiBaseUrl) return;
    const owner = identity.accountId;
    const generation = identityGeneration.current;
    const abort = new AbortController();
    activeRequests.current.add(abort);
    setBusy(true);
    const coordination = createCloudCoordination({ databaseName: `kamkmchess-coordination-${encodeURIComponent(owner)}` });
    try {
      const connections = await guestView.composition.connectionStore;
      const local = createIndexedDbCloudLocal({
        accountId: owner,
        games: repositories,
        knownCredentials: () => connections.snapshotKnownCredentials({ kind: 'account', accountId: owner }),
      });
      const client = new GoCloudClient({
        accountId: owner,
        config: readCloudRuntimeConfig({ apiBaseUrl: publicConfig.apiBaseUrl }),
        async getToken() {
          const active = accountSession.current?.identity;
          if (!active || active.accountId !== owner || identityGeneration.current !== generation) throw new Error('The signed-in account changed.');
          return active.token();
        },
        fetcher: (input, init) => fetch(input, { ...init, signal: abort.signal }),
      });
      const metadata = await local.readMetadata(gameId);
      const manager = createCloudSyncManager({
        accountId: owner, client, coordination, local,
        async beforeTakeoverAdoption() {
          if (identityGeneration.current !== generation) throw new Error('The signed-in account changed.');
          await releaseAccountCompositions();
          if (identityGeneration.current !== generation) throw new Error('The signed-in account changed.');
        },
      });
      const head = conflicts[gameId];
      if (action === 'takeover' && !head) throw new Error('Refresh the cloud conflict before taking over.');
      if (action === 'takeover' && activeView.current.composition.namespace.kind === 'account') await activeView.current.composition.suspend();
      const result = action === 'takeover' && head
        ? await manager.takeover(gameId, head.revision, head.epoch)
        : await manager.sync(gameId, metadata?.acknowledgedRevision ?? null, metadata?.ownershipEpoch ?? 0);
      if (identityGeneration.current !== generation) return;
      if (result.kind === 'conflict' && result.conflict.cloud) {
        setConflicts((current) => ({ ...current, [gameId]: { revision: result.conflict.cloud!.revision, epoch: result.conflict.cloud!.epoch } }));
      }
      if (result.kind === 'synced' && result.adopted) {
        setConflicts((current) => { const next = { ...current }; delete next[gameId]; return next; });
        await openAccountGame(gameId);
        setMessage('The accepted cloud game is open. Your previous local continuation remains saved separately.');
        setRevision((value) => value + 1);
        return;
      }
      setMessage(result.kind === 'synced' ? 'Complete game and archive saved to your account.' : result.kind === 'conflict'
        ? 'Cloud history changed. Your local continuation and the cloud snapshot were preserved separately. No history was overwritten.' : result.message);
    } catch (error) { if (identityGeneration.current === generation) setMessage(errorText(error)); }
    finally { coordination.close(); activeRequests.current.delete(abort); setBusy(false); }
  }

  return <>
    {accountPage && <section className="focus-page account-workspace" aria-label="Account and saved games">
      <div className="panel-heading"><IconButton icon="back" label="Back" onClick={() => setAccountPage('account')} disabled={accountPage === 'account'} /><IconButton icon="close" label="Close account" onClick={() => setAccountPage(null)} /></div>
      {accountPage === 'account' ? session ? <AccountPanel session={session} guestImport={repositories} onIdentityChanged={() => setRevision(value => value + 1)} onOpenGames={() => { setGamePage(0); setAccountPage('games'); }} onOpenProfile={profileClient ? () => setAccountPage('profile') : undefined} ownerSwitches={ownerSwitches} /> : <p>Loading…</p>
        : accountPage === 'profile' ? profileSurface : <>
        <h2>Saved games</h2>
        <div className="account-actions">
          <IconButton icon="plus" label="New account game" disabled={busy} onClick={() => void openAccountGame()} />
          <IconButton icon="account" label="Guest workspace" disabled={busy} onClick={() => void openGuestWorkspace()} />
          <IconButton icon="change" label="Refresh saved games" disabled={busy} onClick={() => setRevision(value => value + 1)} />
        </div>
        {games.slice(gamePage, gamePage + 1).map(game => <div key={game.gameId}>
          <p>{game.gameId}</p><p>{game.result}</p>
          <div className="account-actions"><button disabled={busy} onClick={() => { void openAccountGame(game.gameId); setAccountPage(null); }}>Open</button><button disabled={busy} onClick={() => void syncGame(game.gameId)}>Sync</button>
            {conflicts[game.gameId] && <button disabled={busy} onClick={() => void syncGame(game.gameId, 'takeover')}>Take over</button>}
          </div>
        </div>)}
        {games.length === 0 && <p>No games yet.</p>}
        <div className="account-actions"><IconButton icon="back" label="Previous game" disabled={gamePage === 0} onClick={() => setGamePage(value => value - 1)} /><IconButton icon="next" label="Next game" disabled={gamePage + 1 >= games.length} onClick={() => setGamePage(value => value + 1)} /></div>
        {message && <p role="status">{busy ? 'Syncing…' : message.startsWith('Complete game') ? 'Synced.' : message.startsWith('Cloud history') ? 'Sync conflict. Choose continuation.' : message.startsWith('Account game opened') || message.startsWith('Guest workspace opened') || message.startsWith('The accepted cloud game') ? 'Opened.' : 'Sync failed. Retry.'}</p>}
      </>}
    </section>}
    <div hidden={accountPage !== null}><App onOpenAccountGame={gameId => openAccountGame(gameId, true)} key={JSON.stringify([view.composition.registryScope, view.initialSession.gameId])} {...view} onOpenAccount={() => setAccountPage('account')} online={accountOnline ?? guestOnline} onOpenProfile={() => setAccountPage('profile')} profileClient={profileClient} {...(signIn ? { onSignIn: signIn } : {})} onlineResolveNamespace={resolveNamespace} onlineConnectionStore={guestView.composition.connectionStore} accountIdentity={identity?.accountId ?? null} /></div>
  </>;
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : 'The account operation could not complete. Your local game remains available.'; }
