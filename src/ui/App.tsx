import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent } from 'react';
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { ChessBoard } from './ChessBoard.js';
import { EvaluationBar } from './EvaluationBar.js';
import { ScreenshotButton } from './ScreenshotButton.js';
import { MoveList } from './MoveList.js';
import { OnlineWorkspace } from './online-workspace.js';
import type { ProfileClient } from '../profile/client.js';
import type { OnlineComposition } from '../online/composition.js';
import { privateAgentEntryFor, privateAgentEntryForBinding, privateAgentId, publicAgentLabel, readPrivateAgentCatalog, seatChoiceAvailable } from '../accounts/agent-catalog.js';
import type { PrivateAgentEntry } from '../accounts/agent-catalog.js';
import type { ConnectionNamespace, ConnectionStore } from '../providers/connections/index.js';
import { createAgentReadinessCheck } from '../online/agent-readiness.js';
import type { OnlineAgentCheck } from '../online/readiness.js';
import { OpponentService } from '../opponents/index.js';
import { fetchProvider } from '../providers/transport.js';

/**
 * The invitation of a published link, when the composition publishes it.
 *
 * The composition reads the link out of the address of the page. The shell
 * of the application opens the online screen with it, so the invitation is
 * previewed and accepted with the identity of the owner.
 */
interface PendingInvitationPort {
  readonly pendingInvitation: string | null;
}

/**
 * The invitation of a published link, when the address carries one.
 *
 * The link is published as `/invite/<id>` and as `?invite=<id>`. The shell
 * opens the online screen with it, so a guest and a signed-in owner reach
 * the same invitation.
 */
function readInvitationFromAddress(): string | null {
  if (typeof window === 'undefined') return null;
  const query = new URLSearchParams(window.location.search).get('invite');
  if (query) return query;
  const segments = window.location.pathname.split('/').filter(Boolean);
  const index = segments.indexOf('invite');
  return index >= 0 ? segments[index + 1] ?? null : null;
}

/** The public name the owner's own agent carries in an online match. */
const ONLINE_AGENT_PUBLIC_LABEL = 'My agent';
import { useBoardHistory } from './use-board-history.js';
import type { ControllerSnapshotV1 } from '../controller/index.js';
import type { GameResultDeclarationV1, ModelSelection } from '../controller/index.js';
import { importedMoveCount } from '../controller/index.js';
import { legalMoves } from '../rules/index.js';
import type { CoordinateMove, Promotion } from '../rules/index.js';
import { checkedColor, isLocalBoardInputDisabled, parseCoordinateMove, startClassifiedLocalGame, submitBoardMove } from './board-input.js';
import type { LocalGameSession, MatchComposition } from './match-composition.js';
import { useTheme } from '../use-theme.js';
import { OpponentPanel } from './OpponentPanel.js';
import { OpponentBadge } from './OpponentBadge.js';
import { EnginePanel } from './EnginePanel.js';
import { createEngineSelection, isEngineSelection, recommendEngine, runEngineTurn } from '../engines/local.js';
import { AGENT_TIME_CONTROL, agentBridge, createAgentSelection, isAgentSelection, registerAgentTools, runAgentTurn } from '../agents/index.js';
import type { AgentGameView, AgentStartOptions } from '../agents/index.js';
import { remoteEndpoint, seatPrompt } from '../agents/remote.js';
import { AGENT_RULES_PATH } from '../agents/rules.js';
import { fetchAgentBoardsAvailability } from '../agents/boards.js';
import { reportAgentGame } from '../agents/report.js';
import type { PlayerSelectionV1 } from '../storage/index.js';
import { BROWSER_ENGINES, stopBrowserEngines, stopUnusedBrowserEngines } from '../engines/browser.js';
import { engineSettings } from '../engines/local.js';
import { Icon, IconButton } from './Icon.js';
import { GameResultCard } from './GameResultCard.js';
import { buildReplay, captureReplay } from '../review/replay.js';
import type { ImportedGame } from '../import/pgn.js';
import type { ImportSession } from './ImportGamePage.js';
import type { RecapInput } from './RecapPage.js';
import { describeResult } from './game-result.js';
import type { ResultTone } from './game-result.js';
import { isSoundEnabled, playResultSound, setSoundEnabled } from './sounds.js';
import type { SoundCue } from './sounds.js';
import { pieceImage } from './piece-image.js';
import { CapturedPieces } from './CapturedPieces.js';
import { capturedSummary } from './captured-material.js';
import { formatClock } from './clock-format.js';
import { PROMOTIONS } from './promotion-options.js';
import { usePieceStyle } from './use-piece-style.js';
import { useBoardStyle } from './use-board-style.js';
import { SettingsPage } from './SettingsPage.js';
import { flyBoard } from './view-transition.js';
import { CopyButton } from './copy-button.js';
import { ReactionStage, SpectatorPanel } from './SpectatorPanel.js';
import { useUnreadSpectatorMessages } from './spectator-unread.js';
import { accountChatName } from './spectator-feed.js';
import { createAccountControls } from '../accounts/account-controls.js';
import { publicConfig } from '../public-config.js';
import { conciseError, conciseTurnError } from './concise-error.js';
import { controllerRevisionForConfig, matchesOpponentSelection } from './opponent-selection.js';
import { getGenerationJournal } from '../integration/generation-runner.js';
import type { GenerationJournalV1 } from '../integration/generation-runner.js';
import type { HandoffSnapshotV1, OpponentIdentityV1 } from '../opponents/index.js';
import { RightGameSidebar } from '../navigation/RightGameSidebar.js';
import { LeftGameRail } from '../navigation/LeftGameRail.js';
import { readSidebarPreferences } from '../navigation/sidebar-preferences.js';
import { NewGameSetup } from './NewGameSetup.js';
import { ModelMindPanel } from './ModelMindPanel.js';
import { extractMovePlans } from '../history-cost/inspector.js';
import { exportCheckpointPgn } from '../pgn/index.js';
import type { GameReplay } from '../review/replay.js';
import type { AnalysisMove } from './AnalysisPage.js';
const RecapPage = lazy(() => import('./RecapPage.js'));
const GameReviewPage = lazy(() => import('./GameReviewPage.js'));
const ImportGamePage = lazy(() => import('./ImportGamePage.js'));
import type { NewGameDraft, SetupImport, StartedSidebarGame } from './NewGameSetup.js';
const AnalysisPage = lazy(() => import('./AnalysisPage.js'));
const PgnImportPage = lazy(() => import('./PgnImportPage.js'));
const SavedGamesPage = lazy(() => import('./SavedGamesPage.js'));
const PuzzlesPage = lazy(() => import('./PuzzlesPage.js'));
const GauntletPage = lazy(() => import('./GauntletPage.js'));
import { resultDeclarationAvailability, resultDeclarationCopy } from './result-declaration.js';
import type { ResultDeclarationChoice } from './result-declaration.js';

type PromotionMove = Omit<CoordinateMove, 'promotion'>;
interface AppProps {
  readonly composition: MatchComposition;
  readonly initialSession: LocalGameSession;
  readonly initialSnapshot: ControllerSnapshotV1;
  readonly onOpenAccountGame?: (gameId: string) => Promise<void>;
  readonly onOpenAccount?: () => void;
  /** The online composition. It is absent when online play is not configured. */
  readonly online?: OnlineComposition | null;
  /** Opens the profile and history of the owner. */
  readonly onOpenProfile?: () => void;
  /** The signed-in account's profile reads, for the record shown in online play. */
  readonly profileClient?: ProfileClient | null;
  /** Starts the sign-in, when this browser is signed out and accounts are on. */
  readonly onSignIn?: () => void;
  /**
   * The namespace of the connections the online agent plays with.
   *
   * The namespace is resolved when it is needed, so the connections of the
   * signed-in account are used and the guest connections of another identity
   * never are.
   */
  readonly onlineResolveNamespace?: () => ConnectionNamespace;
  /**
   * The connection store the online agent plays with.
   *
   * The local composition of the application can be an account game while
   * the online composition still uses the store of the workspace. The catalog
   * has to come from the store the online composition uses.
   */
  readonly onlineConnectionStore?: Promise<ConnectionStore>;
  /**
   * The signed-in account of the browser.
   *
   * A change of the account fences the work of the owner, so an answer that
   * arrives after the change belongs to an identity that is gone.
   */
  readonly accountIdentity?: string | null;
}
const RESULT_CUES: Record<ResultTone, SoundCue> = { win: 'win', loss: 'loss', draw: 'draw', neutral: 'draw' };
/** Final results that leave the human ahead and the game worth continuing as practice. */
const PRACTICE_REASONS = new Set<string>(['resignation', 'illegal-move', 'timeout']);
const PROJECT_URL = 'https://github.com/Kamkmgamer/kamkmchess';

function finalEventId(snapshot: ControllerSnapshotV1): string | null {
  return snapshot.checkpoint.result.kind === 'final' ? snapshot.checkpoint.result.eventId : null;
}
function statusLabel(snapshot: ControllerSnapshotV1): string {
  if (snapshot.readiness === 'restore-recovery-pending') return 'Restoring saved game';
  if (snapshot.readiness === 'expiry-persistence-pending') return 'Saving clock result';
  if (snapshot.readiness === 'clock-reconciliation-required') return 'Clock needs review';
  if (snapshot.checkpoint.result.kind === 'final') {
    const result = snapshot.checkpoint.result;
    if (result.winner === 'draw') return result.reason === 'draw-agreement' ? 'Draw agreed' : 'Draw';
    return (result.winner === 'white' ? 'White' : 'Black') + ' wins';
  }
  if (snapshot.checkpoint.result.kind === 'pending-adjudication') return 'Position check pending';
  const turn = (snapshot.position.sideToMove === 'w' ? 'White' : 'Black') + ' to move';
  return checkedColor(snapshot.position) === undefined ? turn : `Check — ${turn}`;
}

/** What agent tools may see of the open game: the committed position, never a draft or premove. */
function agentGameView(snapshot: ControllerSnapshotV1): AgentGameView {
  const players = snapshot.checkpoint.selections.players;
  const result = snapshot.checkpoint.result;
  const reading = snapshot.clockReading;
  return {
    gameId: snapshot.checkpoint.gameId,
    agentSides: (['white', 'black'] as const).filter(side => isAgentSelection(players[side])),
    sideToMove: snapshot.position.sideToMove === 'w' ? 'white' : 'black',
    fen: snapshot.checkpoint.rules.currentFen,
    moves: snapshot.checkpoint.rules.moves.map(move => move.san).join(' '),
    status: result.kind === 'final' ? 'finished' : snapshot.readiness === 'ready' && reading?.status === 'running' ? 'active' : 'waiting',
    result: result.kind === 'final' ? `${statusLabel(snapshot)} (${result.reason})` : null,
    clock: reading?.status === 'running' ? { whiteMs: Math.round(reading.remaining.whiteMs), blackMs: Math.round(reading.remaining.blackMs),
      incrementMs: snapshot.checkpoint.clocks.timeControl.incrementMs } : null,
  };
}

export function App({ composition, initialSession, initialSnapshot, onOpenAccount, onOpenAccountGame, online, onOpenProfile, profileClient = null, onSignIn, onlineResolveNamespace, onlineConnectionStore, accountIdentity }: AppProps) {
  const onlineRoute = new URLSearchParams(window.location.search).get('online');
  const toolRoute = new URLSearchParams(window.location.search).get('tool');
  const initialTool = (toolRoute === 'pgn' || toolRoute === 'analysis' || toolRoute === 'puzzles' || toolRoute === 'gauntlet' || toolRoute === 'library') ? toolRoute : null;
  const routedOnlineTab = onlineRoute === 'profile' ? 'profile' : onlineRoute === 'new' ? 'new' : 'games';
  const [session, setSession] = useState(initialSession);
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [orientation, setOrientation] = useState<'white' | 'black'>(() =>
    initialSnapshot.checkpoint.selections.players.white.kind === 'model' && initialSnapshot.checkpoint.selections.players.black.kind === 'human' ? 'black' : 'white');
  const { theme, setTheme, appearance, setAppearance } = useTheme();
  const pieceStyle = usePieceStyle();
  const boardStyle = useBoardStyle();
  const [coordinate, setCoordinate] = useState('');
  const [coordinateError, setCoordinateError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [sound, setSound] = useState(isSoundEnabled);
  const [promotion, setPromotion] = useState<PromotionMove | null>(null);
  // A hosted agent link opens on the game itself, never on the setup panel.
  const [setupOpen, setSetupOpen] = useState(() => !initialSession.hosted && !onlineRoute && !initialTool &&
    (new URLSearchParams(window.location.search).get('setup') === 'new' || !readSidebarPreferences().collapsed));
  const [setupRequest, setSetupRequest] = useState(0);
  const [setupStartingFen, setSetupStartingFen] = useState<string | undefined>();
  const [setupFocus, setSetupFocus] = useState<'opponent' | 'time' | 'position' | null>(null);
  const [setupDraft, setSetupDraft] = useState<NewGameDraft | undefined>();
  const [setupImport, setSetupImport] = useState<SetupImport | undefined>();
  // The import screen keeps its game while a video or review of it is open.
  const [importOpen, setImportOpen] = useState(false);
  const [importSession, setImportSession] = useState<ImportSession | null>(null);
  const [tool, setTool] = useState<'settings' | 'position' | 'archive' | 'move' | 'agents' | 'library' | 'analysis' | 'pgn' | 'puzzles' | 'gauntlet' | null>(initialTool);
  const [analysisInput, setAnalysisInput] = useState<{
    readonly startingFen: string;
    readonly initialMoves: readonly AnalysisMove[];
    readonly whiteLabel: string;
    readonly blackLabel: string;
  } | null>(null);
  const [recap, setRecap] = useState<RecapInput | null>(null);
  const [recapError, setRecapError] = useState<string | null>(null);
  const [resultPrompt, setResultPrompt] = useState<ResultDeclarationChoice | null>(null);
  const [working, setWorking] = useState(false);
  const checkedIdentities = useRef(new Map<string, OpponentIdentityV1>());
  const [modelSelection, setModelSelection] = useState<ModelSelection | null>(null);
  // The signed-in account of this browser, read the same way the navigation
  // drawer reads it, so the player rows can name its seat.
  const [accountControls] = useState(() => createAccountControls(publicConfig.accountsEnabled ? publicConfig.clerkPublishableKey : null));
  const account = useSyncExternalStore(accountControls.subscribe, accountControls.getSnapshot, accountControls.getSnapshot);
  const clerkUser = account.user;
  const [hostedPlayerName, setHostedPlayerName] = useState('');
  const [opponentIdentity, setOpponentIdentity] = useState<OpponentIdentityV1 | null>(null);
  const [handoff, setHandoff] = useState<HandoffSnapshotV1>({ committed: null, queued: null, producing: null });
  const [autoGeneration, setAutoGeneration] = useState(true);
  const [generationAttempt, setGenerationAttempt] = useState(0);
  const [generationState, setGenerationState] = useState<'idle' | 'producing' | 'failed' | 'stopped'>('idle');
  const [generationDetail, setGenerationDetail] = useState('');
  const [generationJournal, setGenerationJournal] = useState<GenerationJournalV1 | null>(null);
  const [journalRefresh, setJournalRefresh] = useState(0);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [sidebarTab, setSidebarTab] = useState<'moves' | 'chat'>('moves');
  /** The finished game this browser reported to the agent leaderboard, if it did. */
  const [agentReport, setAgentReport] = useState<{ gameId: string; sent: boolean } | null>(null);
  const [agentBoardsAvailable, setAgentBoardsAvailable] = useState<boolean | null>(null);
  /** The engine seat's realized think times of one game, accumulated while it moved, for the browser-board report. */
  const [engineThink, setEngineThink] = useState<{ gameId: string; sumMs: number; moves: number } | null>(null);
  const [onlineOpen, setOnlineOpen] = useState(() => onlineRoute === 'new' || onlineRoute === 'profile');
  const [menuOpen, setMenuOpen] = useState(false);
  const [onlineInitialTab, setOnlineInitialTab] = useState<'games' | 'new' | 'profile'>(routedOnlineTab);
  /** The online game the owner is looking at. */
  const focusedMatchId = online?.workspace.focusedMatchId ?? null;
  /** The generation of the identity of the composition. */
  const identityGeneration = online?.identityGeneration ?? null;
  /** The invitation of a published link, when there is one. */
  const pendingInvitation = (online as unknown as Partial<PendingInvitationPort> | null)?.pendingInvitation
    ?? readInvitationFromAddress();
  /** The invitation the owner closed. It opens again with another link. */
  const [dismissedInvitation, setDismissedInvitation] = useState<string | null>(null);
  /**
   * The online screen is open.
   *
   * A published invitation link opens it, so the invitation is previewed and
   * accepted with the identity of the owner. The account is already booted
   * and the catalog of the owner is already there.
   */
  const onlineVisible = onlineOpen || (pendingInvitation !== null && dismissedInvitation !== pendingInvitation);
  function closeOnline(): void {
    setOnlineOpen(false);
    if (pendingInvitation) setDismissedInvitation(pendingInvitation);
  }
  function openOnline(tab: 'games' | 'new' | 'profile' = 'games'): void {
    setRecap(null);
    setOnlineInitialTab(tab);
    setOnlineOpen(true);
  }
  // The private model catalog of the owner. Every entry is a connected model
  // of the browser owned connection store. The identity of an entry is its own
  // private id, never a public label, so two models that the service
  // canonicalizes to the same public name stay two models.
  const [agentCatalog, setAgentCatalog] = useState<readonly PrivateAgentEntry[]>([]);
  const [agentChoice, setAgentChoice] = useState<string | null>(null);
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [agentNotice, setAgentNotice] = useState('');
  /** The seat change the interface shows. */
  const [pendingAgent, setPendingAgent] = useState<{
    readonly id: string;
    readonly request: number;
    readonly generation: number | null;
    readonly identity: string | null;
    readonly online: OnlineComposition | null;
    readonly matchId: string | null;
  } | null>(null);
  /**
   * The number of the last seat change.
   *
   * It fences the answers: a new change, a new identity, a new composition,
   * a new focus and the end of the page all move it, so a late answer
   * belongs to a state that is gone and writes nothing.
   */
  const agentRequest = useRef(0);
  /** The seat change that runs at this moment. It gates a second one. */
  const agentAction = useRef<{ readonly id: string; readonly request: number; readonly generation: number | null } | null>(null);
  /** True while the page of the application exists. */
  const mounted = useRef(true);
  /**
   * The context of the browser.
   *
   * A late answer compares itself with this context and not with the values
   * of the render that started it: those are the values of an identity that
   * may be gone.
   */
  const agentContext = useRef<{
    readonly identity: string | null;
    readonly online: OnlineComposition | null;
    readonly matchId: string | null;
    readonly identityGeneration: number | null;
  }>({ identity: accountIdentity ?? null, online: online ?? null, matchId: null, identityGeneration: null });
  // The context is written while the page renders, so it is current at the
  // moment a late answer arrives.
  // eslint-disable-next-line react-hooks/refs
  agentContext.current = {
    identity: accountIdentity ?? null,
    online: online ?? null,
    matchId: focusedMatchId ?? null,
    identityGeneration: online?.identityGeneration ?? null,
  };
  useEffect(() => {
    mounted.current = true;
    return () => {
      // The page is gone. A late answer must not write into it.
      mounted.current = false;
      agentRequest.current += 1;
      agentAction.current = null;
    };
  }, []);
  useEffect(() => {
    // A new identity, a new composition, a new focus or a new generation of
    // the identity ends the running change: its answer belongs to a state
    // that is gone. The pending state of the interface follows the context of
    // the change, so it disappears with it.
    agentRequest.current += 1;
    agentAction.current = null;
    return () => { agentRequest.current += 1; };
  }, [accountIdentity, online, focusedMatchId, identityGeneration]);
  // The own agent of the owner is one of the connected models. The public
  // label is the name the other participants see; the private selection stays
  // in the browser and never reaches the service.
  useEffect(() => {
    if (!online) return;
    let current = true;
    void readPrivateAgentCatalog({
      connectionStore: onlineConnectionStore ?? composition.connectionStore,
      namespace: onlineResolveNamespace?.() ?? composition.namespace,
    }).then(entries => {
      if (current) setAgentCatalog(entries);
    }).catch(() => {
      if (current) setAgentCatalog([]);
    });
    return () => { current = false; };
    // The catalog is read again when the online screen opens and when the
    // account changes, so a model that was connected after the page loaded
    // is known without opening the panel first.
  }, [composition, online, onlineResolveNamespace, onlineConnectionStore, catalogRefresh, onlineOpen, accountIdentity]);
  /**
   * The readiness check of one selected own model.
   *
   * The check runs in the browser, so the credential of the model never
   * reaches the service. The namespace is resolved when the check runs, so
   * the check of a signed-in owner reads the connections of that account and
   * never the guest connections. A failed check blocks an agent seat: the
   * owner is never given a human seat instead of the model it chose.
   */
  const checkOnlineAgent = useCallback(async (selection: ModelSelection): Promise<OnlineAgentCheck> => {
    const namespace = onlineResolveNamespace?.() ?? composition.namespace;
    const connections = await (onlineConnectionStore ?? composition.connectionStore);
    const service = new OpponentService({ connections, namespace, fetch: fetchProvider });
    return createAgentReadinessCheck({
      opponentService: service,
      connectionStore: Promise.resolve(connections),
      namespace,
    })(selection);
  }, [composition, onlineConnectionStore, onlineResolveNamespace]);
  // The online connection picker must use the same identity namespace as the
  // readiness check. Reusing the local game's opponent service can silently
  // point an account game at guest connections.
  const onlineAgentNamespace = useMemo(() => onlineResolveNamespace?.() ?? composition.namespace,
    [onlineResolveNamespace, composition.namespace]);
  const onlineAgentService = useMemo(() => (onlineConnectionStore ?? composition.connectionStore).then(connections => new OpponentService({
    connections,
    namespace: onlineAgentNamespace,
    fetch: fetchProvider,
  })), [composition.connectionStore, onlineConnectionStore, onlineAgentNamespace]);
  // The chosen agent follows the catalog: the model of the current game when
  // it is connected, and otherwise the first connected model. The choice of
  // the owner wins over both.
  const agentChoiceId = agentChoice && agentCatalog.some(entry => entry.id === agentChoice)
    ? agentChoice
    : privateAgentEntryFor(agentCatalog, modelSelection)?.id ?? agentCatalog[0]?.id ?? null;
  useEffect(() => {
    if (!online) return;
    const chosen = agentCatalog.find(entry => entry.id === agentChoiceId) ?? null;
    // The catalog carries the private id of every entry. The id is the
    // identity of the choice, so two private models that share a public
    // label stay two entries.
    const published = agentCatalog.map(entry => ({ id: entry.id, label: entry.label, selection: entry.selection }));
    online.setAgentCatalog(published);
    const agent = chosen
      ? { label: chosen.label, selection: chosen.selection }
      : modelSelection ? { label: ONLINE_AGENT_PUBLIC_LABEL, selection: modelSelection } : null;
    online.setAgent(agent);
  }, [online, agentCatalog, agentChoiceId, modelSelection]);
  /**
   * The notice of the choice for the new games.
   *
   * It is derived from the published agent, so it reports what the product
   * applied and never a promise.
   */
  const choiceNotice = useMemo(() => {
    const chosen = agentCatalog.find(entry => entry.id === agentChoiceId) ?? null;
    if (!chosen) return '';
    const published = online?.agent ?? null;
    if (!published || privateAgentId(published.selection) !== chosen.id) return 'Applying the choice…';
    return `${chosen.displayName} plays your new games.`;
  }, [agentCatalog, agentChoiceId, online]);
  // The focused online game and the seat of the owner in it. The rebinding of
  // a seat needs both.
  const focusedGame = focusedMatchId ? online?.workspace.state(focusedMatchId) ?? null : null;
  const focusedSeat = focusedGame?.seat ?? null;
  /**
   * The model the focused seat plays now.
   *
   * The seat owns its own model. The model the owner chose for the new games
   * is a different thing: the seat may play another model, and the owner may
   * put any model of the catalog on it.
   */
  const focusedBinding = focusedGame && focusedSeat
    ? online?.agentBindingFor(focusedGame.matchId, focusedSeat) ?? null
    : null;
  const focusedEntry = privateAgentEntryForBinding(agentCatalog, focusedBinding);
  /**
   * True when the binding of the focused seat names more than one model.
   *
   * Two private models may share the neutral public label, so the binding of
   * a seat does not always name one model. The owner may then choose again.
   */
  const focusedAmbiguous = focusedBinding !== null &&
    agentCatalog.filter(entry => entry.label === focusedBinding).length > 1;
  /**
   * The key the composition resolves a choice of the owner with.
   *
   * A composition that publishes the private identity of every entry resolves
   * the choice by it. A composition that publishes only labels resolves the
   * choice by the unique local alias of the entry. The public label of a
   * model is never an identity: two private models may carry the same one.
   */
  const choiceKey = useCallback((entry: PrivateAgentEntry): string => entry.id, []);
  /**
   * The seats of the owner that play an agent and have no binding yet.
   *
   * The composition owns the binding of a seat: it binds the selection that
   * was captured for the entry or the invitation of the seat, and a catalog
   * that arrives later never replaces it. The interface only asks for a
   * binding when the seat has none at all, and it never replaces one.
   */
  useEffect(() => {
    if (!online) return;
    const chosen = agentCatalog.find(entry => entry.id === agentChoiceId) ?? null;
    if (!chosen) return;
    const recover = () => {
      for (const game of online.workspace.games) {
        const view = game.snapshot;
        if (!view || view.status !== 'active') continue;
        const seat = view.yourSeat;
        if (seat === null) continue;
        if (view.seats.find(candidate => candidate.seat === seat)?.control.kind !== 'agent') continue;
        // A seat that already carries a binding keeps it.
        if (online.agentBindingFor(game.matchId, seat) !== null) continue;
        online.bindAgentSeat(game.matchId, seat, choiceKey(chosen));
      }
    };
    recover();
    return online.subscribe(recover);
  }, [online, agentCatalog, agentChoiceId, choiceKey]);
  /**
   * The seat change the interface shows.
   *
   * A change that belongs to another identity, another composition, another
   * game or another generation of the identity is not shown any more, so a
   * change that was overtaken leaves no pending state behind.
   */
  const pendingVisible = pendingAgent !== null &&
    pendingAgent.identity === (accountIdentity ?? null) &&
    pendingAgent.online === online &&
    pendingAgent.matchId === focusedMatchId &&
    pendingAgent.generation === (online?.identityGeneration ?? null)
    ? pendingAgent.id
    : null;
  /**
   * Puts one model on the agent seat of the focused game.
   *
   * The answer of the composition is not trusted on its own: the seat is
   * read again afterwards, and the change is only reported as done when the
   * seat really plays the chosen model. Every answer is fenced against the
   * state that started it: a change of the account, of the composition or of
   * the focus, a newer change and the end of the page all end the answer
   * without a notice and without a pending state.
   */
  async function switchAgentForGame(entry: PrivateAgentEntry): Promise<void> {
    if (!online || !focusedGame || !focusedSeat) return;
    // A second change in the same tick is refused.
    if (agentAction.current !== null) return;
    const composition = online;
    const matchId = focusedGame.matchId;
    const seat = focusedSeat;
    const identity = accountIdentity ?? null;
    /**
     * The generation of the identity, captured before the request.
     *
     * The generation of the composition is read again after the answer, so an
     * identity that left and came back in the meantime would carry a new one.
     * The captured generation is the one the answer belongs to.
     */
    const generation = composition.identityGeneration;
    const request = (agentRequest.current += 1);
    agentAction.current = { id: entry.id, request, generation };
    setPendingAgent({ id: entry.id, request, generation, identity, online: composition, matchId });
    setAgentNotice('');
    /** True when the answer belongs to a state that is gone. */
    const stale = (): boolean => {
      if (!mounted.current || request !== agentRequest.current) return true;
      if (composition.identityGeneration !== generation) return true;
      const context = agentContext.current;
      return context.identity !== identity || context.online !== composition ||
        context.matchId !== matchId || context.identityGeneration !== generation;
    };
    try {
      const outcome = await composition.agentDecision(matchId, seat, 'switch-model', choiceKey(entry));
      if (stale()) return;
      // The composition answers with the outcome of the decision. A refused or
      // an unknown outcome keeps the model the seat plays.
      if (outcome.kind !== 'accepted') {
        setAgentNotice(outcome.detail);
        return;
      }
      const bound = privateAgentEntryForBinding(agentCatalog, composition.agentBindingFor(matchId, seat));
      if (!bound || bound.id !== entry.id) {
        setAgentNotice('The seat kept its model. The change was not accepted.');
        return;
      }
      setAgentNotice(`${entry.displayName} plays this game now.`);
    } catch (error) {
      if (stale()) return;
      setAgentNotice(error instanceof Error ? error.message : 'The agent could not be changed.');
    } finally {
      // A stale answer may clear its own bookkeeping only. It never clears
      // the pending state of a newer request.
      if (mounted.current && request === agentRequest.current) {
        agentAction.current = null;
        setPendingAgent(null);
      }
    }
  }
  // The online screen covers the local game and owns the arrow keys while it is open.
  const history = useBoardHistory(snapshot, !setupOpen && !promotion && !recoveryOpen && !tool && !recap && !importOpen && resultPrompt === null && !onlineVisible);
  // The trays follow the reviewed ply, so stepping back also steps the captures back.
  const captures = useMemo(() => capturedSummary(
    snapshot.checkpoint.rules.startingFen,
    history.position,
    snapshot.checkpoint.rules.moves.slice(0, history.ply),
  ), [snapshot.checkpoint.rules.startingFen, snapshot.checkpoint.rules.moves, history.position, history.ply]);
  const checkColor = useMemo(() => checkedColor(snapshot.position), [snapshot.position]);
  const generationController = useRef<AbortController | null>(null);
  const practiceController = useRef<AbortController | null>(null);
  const generationFenceKey = useRef('');
  const sessionRef = useRef(session);
  // A restored game already announced its result; only a result reached on this page plays a sound.
  const announcedResult = useRef(finalEventId(initialSnapshot));
  const movesPanel = useRef<HTMLElement>(null);
  const boardPanel = useRef<HTMLElement>(null);
  const keepPlaying = useRef<HTMLButtonElement>(null);
  const resultTrigger = useRef<HTMLButtonElement | null>(null);
  const resultConfirmed = useRef(false);
  const resultStatus = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get('setup') !== 'new') return;
    url.searchParams.delete('setup');
    window.history.replaceState(window.history.state, '', url);
  }, []);
  const refresh = useCallback((next: ControllerSnapshotV1) => {
    setSnapshot(next);
    if (next.checkpoint.result.kind === 'final') {
      // A final result can arrive while the confirmation is open, for example on an AI checkmate.
      resultConfirmed.current = true;
      setResultPrompt(null);
      setFeedback(statusLabel(next));
    }
  }, []);
  useEffect(() => { sessionRef.current = session; }, [session]);
  useEffect(() => () => {
    generationController.current?.abort();
    practiceController.current?.abort();
    generationController.current = null;
    stopBrowserEngines();
  }, [session.gameId]);
  const whitePlayer = snapshot.checkpoint.selections.players.white;
  const blackPlayer = snapshot.checkpoint.selections.players.black;
  const queuedPlayer = snapshot.modelHandoff.queued?.selection;
  const whiteEngineId = isEngineSelection(whitePlayer) ? engineSettings(whitePlayer).engineId : null;
  const blackEngineId = isEngineSelection(blackPlayer) ? engineSettings(blackPlayer).engineId : null;
  const queuedEngineId = queuedPlayer && isEngineSelection(queuedPlayer) ? engineSettings(queuedPlayer).engineId : null;
  useEffect(() => {
    const keep = snapshot.checkpoint.result.kind === 'final' || generationState === 'stopped'
      ? [] : [whiteEngineId, blackEngineId, queuedEngineId].filter(id => id !== null);
    stopUnusedBrowserEngines(keep);
  }, [whiteEngineId, blackEngineId, queuedEngineId, snapshot.checkpoint.result.kind, generationState]);
  useEffect(() => session.controller.subscribe(refresh), [refresh, session.controller]);
  useEffect(() => {
    let current = true;
    let unsubscribe: (() => void) | undefined;
    void composition.opponentService.then((service) => {
      if (!current) return;
      setHandoff(service.getSnapshot());
      unsubscribe = service.subscribe(setHandoff);
    });
    return () => { current = false; unsubscribe?.(); };
  }, [composition]);
  useEffect(() => {
    let current = true;
    void composition.readSavedGame(session.gameId).then((saved) => {
      if (current) setGenerationJournal(saved ? getGenerationJournal(saved) : null);
    }).catch((error: unknown) => {
      if (current) setGenerationDetail(error instanceof Error ? error.message : 'Saved archive status is unavailable.');
    });
    return () => { current = false; };
  }, [composition, session.gameId, journalRefresh]);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let reconciling = false;
    const tick = async () => {
      if (!reconciling) {
        reconciling = true;
        try {
          const observed = session.controller.snapshot();
          const needsReconciliation = observed.readiness === 'expiry-persistence-pending' ||
            observed.readiness === 'restore-recovery-pending' || observed.clockReading?.status === 'expired';
          const next = needsReconciliation ? await session.controller.reconcile() : observed;
          if (!stopped) setSnapshot(next);
        } catch {
          if (!stopped) setSnapshot(session.controller.snapshot());
        } finally { reconciling = false; }
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), 1_000);
    };
    timer = window.setTimeout(() => void tick(), 1_000);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [session.controller]);

  useEffect(() => {
    const current = session.controller.snapshot();
    if (current.checkpoint.result.kind !== 'unresolved' || current.checkpoint.clocks.activeSide !== null) return;
    const players = current.checkpoint.selections.players;
    const selection = players.white.kind === 'model' ? players.white : players.black.kind === 'model' ? players.black : undefined;
    if (selection && selection.diagnostic !== 'passed-current-session') return;
    if (Object.values(players).some(player => player.kind === 'model' && player.diagnostic !== 'passed-current-session')) return;
    void startClassifiedLocalGame(session.controller, current).then(refresh).catch(error => {
      setFeedback(error instanceof Error ? error.message : 'The game could not start.');
    });
  }, [session, refresh, snapshot.checkpoint.result.kind, snapshot.checkpoint.clocks.activeSide]);

  const generationSide = snapshot.position.sideToMove === 'w' ? 'white' : 'black';
  const generationSelection = snapshot.checkpoint.selections.players[generationSide];
  const queuedGenerationSelection = snapshot.modelHandoff.queued?.selection;
  const queuedGenerationIdentity = queuedGenerationSelection
    ? [queuedGenerationSelection.connectionId, queuedGenerationSelection.configurationRevision,
      queuedGenerationSelection.modelRoutingId, queuedGenerationSelection.protocol,
      queuedGenerationSelection.reasoningEffort ?? 'low'].join('/')
    : '';
  const generationResultKind = snapshot.checkpoint.result.kind;
  const generationReadiness = snapshot.readiness;
  const generationClockStatus = snapshot.clockReading?.status;
  const generationKey = [snapshot.checkpoint.gameId, snapshot.checkpoint.segmentId,
    snapshot.checkpoint.positionRevision, generationSide,
    snapshot.fence.modelConfigurationIdentity ?? '',
    generationSelection.kind === 'model' ? generationSelection.connectionId : '',
    generationSelection.kind === 'model' ? generationSelection.modelRoutingId : '',
    generationSelection.kind === 'model' ? generationSelection.reasoningEffort ?? 'low' : '',
    queuedGenerationIdentity].join('/');
  useEffect(() => {
    if (!autoGeneration || session.hosted || generationController.current !== null || generationSelection.kind !== 'model' ||
      generationResultKind !== 'unresolved' || generationReadiness !== 'ready' ||
      generationClockStatus !== 'running') return;
    const selection = generationSelection;
    const queuedSelection = queuedGenerationSelection ?? selection;
    const queuedIdentityAtStart = queuedGenerationIdentity;
    const key = generationKey;
    if (generationFenceKey.current === key) return;
    // Deferring the start lets React StrictMode's setup/cleanup probe cancel a
    // not-yet-started run without leaving a controller or fence locked.
    let cancelled = false;
    let abort: AbortController | null = null;
    const timer = window.setTimeout(() => {
      if (cancelled || generationFenceKey.current === key) return;
      generationFenceKey.current = key;
      abort = new AbortController();
      generationController.current = abort;
      setGenerationState('producing');
      setGenerationDetail('Thinking…');
      void (async () => {
        let service: Awaited<typeof composition.opponentService> | null = null;
        let continueAutomatically = false;
        try {
          if (isAgentSelection(queuedSelection)) {
            setGenerationDetail('Waiting for agent…');
            const turn = await runAgentTurn(session.controller, agentBridge, abort!.signal);
            if (sessionRef.current.gameId !== session.gameId) return;
            setJournalRefresh(revision => revision + 1);
            const outcome = turn.kind === 'settled' ? turn.outcome : null;
            if (outcome?.kind === 'illegal' && !outcome.lost || outcome?.kind === 'format' && !outcome.paused) {
              // Same automatic recovery as an API model: the next turn carries the correction.
              continueAutomatically = true;
              setGenerationState('idle');
              setGenerationDetail(outcome.message);
            } else if (outcome?.kind === 'format') {
              setGenerationState('failed');
              setGenerationDetail(outcome.message);
              setAutoGeneration(false);
            } else {
              setGenerationState(outcome !== null && outcome.kind !== 'not-accepted' ? 'idle' : 'failed');
              setGenerationDetail(outcome?.kind === 'accepted' ? 'Move saved.' : outcome?.kind === 'not-accepted' ? outcome.message : 'Agent move unavailable. Retry.');
            }
            return;
          }
          if (isEngineSelection(queuedSelection)) {
            setGenerationDetail('Thinking…');
            const turn = await runEngineTurn(session.controller, abort!.signal);
            if (sessionRef.current.gameId !== session.gameId) return;
            if (turn.accepted) setEngineThink(state => state?.gameId === session.gameId
              ? { gameId: session.gameId, sumMs: state.sumMs + turn.thinkMs, moves: state.moves + 1 }
              : { gameId: session.gameId, sumMs: turn.thinkMs, moves: 1 });
            setGenerationState(turn.accepted ? 'idle' : 'failed');
            setGenerationDetail(turn.accepted ? 'Move saved.' : 'Move unavailable. Retry.');
            setJournalRefresh(revision => revision + 1);
            return;
          }
          const identities = [...checkedIdentities.current.values(), opponentIdentity, handoff.producing, handoff.queued?.identity, handoff.committed];
          let identity = identities.find(candidate => matchesOpponentSelection(candidate, queuedSelection)) ?? null;
          const store = await composition.connectionStore;
          const profile = await store.getProfile(composition.namespace, queuedSelection.connectionId);
          if (!profile) throw new Error('The model connection was removed.');
          service = await composition.opponentService;
          const credentials = await store.resolveCredentials(composition.namespace, profile);
          if (!identity || identity.configRevision !== profile.configRevision || identity.protocol !== profile.protocol ||
              credentials.status !== 'bound' || identity.credentialRevision !== credentials.credentials.credentialRevision) {
            setGenerationDetail('Checking connection…');
            const result = await service.runCompatibilityDiagnostic({ profileId: profile.id, modelId: queuedSelection.modelRoutingId, ...(queuedSelection.reasoningEffort === undefined ? {} : { reasoningEffort: queuedSelection.reasoningEffort }) }, abort!.signal);
            if (abort!.signal.aborted || sessionRef.current.gameId !== session.gameId) return;
            if (result.evidence.state !== 'passed-current-session') throw new Error(result.evidence.detail);
            const prepared = await service.prepareSelection({ profileId: profile.id, modelId: queuedSelection.modelRoutingId });
            identity = prepared.queued?.identity ?? prepared.committed;
            if (!identity || identity.modelId !== queuedSelection.modelRoutingId || identity.profileId !== profile.id) throw new Error('Connection changed.');
            const checked = { ...queuedSelection, diagnostic: 'passed-current-session' as const, configurationRevision: controllerRevisionForConfig(profile.configRevision), protocol: profile.protocol };
            const next = await session.controller.queueModelSelection(session.controller.snapshot().fence, checked);
            if (abort!.signal.aborted || sessionRef.current.gameId !== session.gameId) return;
            refresh(next);
            checkedIdentities.current.set(JSON.stringify(checked), identity);
            identities.push(identity);
            setOpponentIdentity(identity);
          }
          service.setProducingSelection(identity);
          const result = await composition.runModelTurn(session, (requested) => {
            const expected = identities.find((candidate) => matchesOpponentSelection(candidate, requested));
            return expected?.configRevision ?? '';
          }, abort!.signal);
          if (sessionRef.current.gameId !== session.gameId) return;
          setJournalRefresh((revision) => revision + 1);
          if (result.kind === 'completed' && result.dispatch === 'accepted') {
            const currentHandoff = session.controller.snapshot().modelHandoff;
            const latest = currentHandoff.committed;
            const committedIdentity = latest
              ? identities.find((candidate) => matchesOpponentSelection(candidate, latest)) ?? null : null;
            if (latest && committedIdentity && currentHandoff.queued?.state !== 'failed') {
              service.setCommittedSelection(committedIdentity);
              service.recoverCandidate('resume-prior');
              setModelSelection(latest);
              setOpponentIdentity(committedIdentity);
            }
            if (result.recovery) {
              continueAutomatically = result.recovery.kind === 'automatic';
              setGenerationState(continueAutomatically ? 'idle' : 'failed');
              setGenerationDetail(result.recovery.detail);
              setFeedback(result.recovery.detail);
              if (!continueAutomatically) setAutoGeneration(false);
            } else {
              setGenerationState('idle');
              setGenerationDetail(result.persistence === 'saved-locally'
                ? `Model reply saved locally via ${latest?.modelRoutingId ?? queuedSelection.modelRoutingId}.`
                : `Model reply accepted via ${latest?.modelRoutingId ?? queuedSelection.modelRoutingId}; archive status: ${result.persistence}.`);
              setFeedback('Move saved.');
            }
          } else if (result.kind === 'interrupted' || result.kind === 'capacity-rejected') {
            setGenerationState(abort!.signal.aborted ? 'stopped' : 'failed');
            setGenerationDetail(result.kind === 'interrupted'
              ? (result.protocol?.httpStatus ?? 0) >= 400
                ? `Provider returned HTTP ${result.protocol!.httpStatus}.`
                : result.protocol && result.protocol.terminal !== 'complete'
                  ? `Reply ${result.protocol.terminal}.`
                  : result.detail ?? `Generation ${result.reason}.`
              : result.capacity.status === 'rejected' && result.capacity.reason === 'capacity-unverifiable'
                ? 'The request token capacity could not be verified for this model.'
                : 'The chess position request exceeds the configured request limit. Choose another model or start a new game.');
          } else {
            setGenerationState('failed');
            setGenerationDetail(result.kind === 'not-started' ? statusLabel(result.snapshot) : 'The model reply was not accepted. Use Retry or Switch.');
          }
        } catch (error) {
          if (sessionRef.current.gameId === session.gameId) {
            setGenerationState('failed');
            setGenerationDetail(error instanceof Error ? error.message : 'The model request failed. The clock is held until you retry.');
          }
        } finally {
          service?.producingReplySettled();
          if (generationController.current === abort) generationController.current = null;
          if (sessionRef.current.gameId === session.gameId) {
            const latest = session.controller.snapshot();
            if (abort?.signal.aborted) {
              setGenerationState(latest.checkpoint.result.kind === 'final' ? 'idle' : 'stopped');
            }
            const latestQueued = latest.modelHandoff.queued?.selection;
            const latestQueuedIdentity = latestQueued
              ? [latestQueued.connectionId, latestQueued.configurationRevision,
                latestQueued.modelRoutingId, latestQueued.protocol,
                latestQueued.reasoningEffort ?? 'low'].join('/')
              : '';
            if (continueAutomatically && !abort?.signal.aborted) {
              generationFenceKey.current = '';
              setGenerationAttempt((attempt) => attempt + 1);
            } else if (latest.checkpoint.positionRevision !== snapshot.checkpoint.positionRevision ||
              latestQueuedIdentity !== queuedIdentityAtStart) {
              setGenerationAttempt((attempt) => attempt + 1);
            }
          }
        }
      })();
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  // Generation is fenced to game/position/model identity. Stream and clock snapshots
  // are display updates and must not clean up a request that is already in flight.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoGeneration, composition, generationAttempt, generationKey, generationResultKind,
    generationReadiness, generationClockStatus, opponentIdentity?.configRevision, session]);

  const submitMove = useCallback(async (move: CoordinateMove) => {
    setWorking(true);
    setFeedback('');
    try {
      const result = await submitBoardMove(session.controller, session.controller.snapshot(), move);
      refresh(result.snapshot);
      if (result.kind === 'accepted') setJournalRefresh((revision) => revision + 1);
      if (result.kind === 'rejected') {
        setFeedback(result.reason === 'illegal-move' ? 'Illegal move.' : 'Position changed. Retry.');
      } else if (result.kind === 'expired') setFeedback('Time expired.');
      else if (result.kind === 'clock-reconciliation-required') setFeedback('Checking clock…');
      else setFeedback('Move saved.');
      return result.kind === 'accepted';
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The move could not be saved.');
      return false;
    } finally { setWorking(false); }
  }, [refresh, session.controller]);

  const openSetup = (fen?: string, focus: 'opponent' | 'time' | 'position' | null = null, imported?: SetupImport) => {
    setRecap(null);
    // A closing popup can still be mounted when another setup request arrives.
    setSetupRequest(request => request + 1);
    setSetupStartingFen(imported ? undefined : fen);
    setSetupImport(imported);
    setSetupFocus(fen && !imported ? 'position' : focus);
    setImportOpen(false);
    setTool(null);
    setRecoveryOpen(false);
    setSetupOpen(true);
  };

  const attemptBoardMove = useCallback((move: CoordinateMove) => {
    const hasPromotions = legalMoves(snapshot.position).some((candidate) =>
      candidate.from === move.from && candidate.to === move.to && candidate.promotion);
    // A queued premove already carries the piece chosen at queue time.
    if (hasPromotions && !move.promotion) {
      setPromotion(move);
      setFeedback('Choose a piece for promotion from ' + move.from + ' to ' + move.to + '.');
      return Promise.resolve(false);
    }
    return submitMove(move);
  }, [snapshot.position, submitMove]);

  const selectPromotion = (piece: Promotion) => {
    if (!promotion) return;
    const move = { ...promotion, promotion: piece };
    setPromotion(null);
    void submitMove(move);
    window.setTimeout(() => document.getElementById('coordinate-move')?.focus(), 0);
  };
  const submitCoordinate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const move = parseCoordinateMove(coordinate);
    if (!move) {
      setCoordinateError('Use e2e4 format.');
      return;
    }
    const matchingMoves = legalMoves(snapshot.position).filter((candidate) =>
      candidate.from === move.from && candidate.to === move.to);
    if (!matchingMoves.length) { setCoordinateError('Illegal move.'); return; }
    setCoordinateError('');
    if (matchingMoves.some((candidate) => candidate.promotion) && move.promotion === undefined) {
      setPromotion({ from: move.from, to: move.to });
      setFeedback('Promote a pawn.');
      setTool(null);
      return;
    }
    void submitMove(move).then(accepted => { if (accepted) { setTool(null); setCoordinate(''); } else setCoordinateError('Move unavailable.'); });
  };

  const revalidateSavedOpponent = async (selection: ModelSelection, identity: OpponentIdentityV1) => {
    const saved = snapshot.checkpoint.selections.players.white.kind === 'model' && snapshot.checkpoint.selections.players.black.kind === 'model'
      ? snapshot.checkpoint.selections.players[sideKey]
      : snapshot.checkpoint.selections.players.white.kind === 'model'
      ? snapshot.checkpoint.selections.players.white
      : snapshot.checkpoint.selections.players.black.kind === 'model'
        ? snapshot.checkpoint.selections.players.black : snapshot.checkpoint.selections.players[sideKey];
    if (saved.kind !== 'model' || !matchesOpponentSelection(identity, selection)) {
      setFeedback('Select a model and complete its current-session compatibility check first.');
      return;
    }
    if (!final) {
      try {
        const result = await session.controller.dispatch({
          schemaVersion: 1, kind: 'queue-model-selection',
          fence: session.controller.snapshot().fence, candidate: selection,
        });
        refresh(result.snapshot);
        if (result.kind !== 'accepted') {
          throw new Error('The game changed before the model could be queued. Check the match status and choose the model again.');
        }
        const sameAsSaved = saved.kind === 'model' && saved.connectionId === selection.connectionId &&
          saved.modelRoutingId === selection.modelRoutingId && saved.protocol === selection.protocol &&
          saved.configurationRevision === selection.configurationRevision;
        if (sameAsSaved) {
          const service = await composition.opponentService;
          service.setCommittedSelection(identity);
          service.recoverCandidate('resume-prior');
        }
      } catch (error) {
        setFeedback(error instanceof Error ? error.message : 'The model selection could not be queued.');
        return;
      }
    }
    setModelSelection(selection);
    checkedIdentities.current.set(JSON.stringify(selection), identity);
    setOpponentIdentity(identity);
    setRecoveryOpen(false);
    if (!final) setAutoGeneration(true);
    setGenerationState('idle');
    setGenerationDetail('Model ready.');
  };

  const beginPractice = async () => {
    const savedModel = snapshot.checkpoint.selections.players.white.kind === 'model'
      ? snapshot.checkpoint.selections.players.white
      : snapshot.checkpoint.selections.players.black.kind === 'model' ? snapshot.checkpoint.selections.players.black : null;
    if (!savedModel) return;
    practiceController.current?.abort();
    const abort = new AbortController(); practiceController.current = abort;
    setWorking(true);
    try {
      const store = await composition.connectionStore;
      const profile = await store.getProfile(composition.namespace, savedModel.connectionId);
      if (!profile) throw new Error('Connection removed.');
      const credentials = await store.resolveCredentials(composition.namespace, profile);
      let identity = [...checkedIdentities.current.values(), opponentIdentity].find(candidate =>
        matchesOpponentSelection(candidate, savedModel) && candidate?.configRevision === profile.configRevision &&
        credentials.status === 'bound' && candidate.credentialRevision === credentials.credentials.credentialRevision);
      const service = await composition.opponentService;
      if (!identity) {
        const result = await service.runCompatibilityDiagnostic({ profileId: profile.id, modelId: savedModel.modelRoutingId, ...(savedModel.reasoningEffort === undefined ? {} : { reasoningEffort: savedModel.reasoningEffort }) }, abort.signal);
        if (abort.signal.aborted || sessionRef.current.gameId !== session.gameId) return;
        if (result.evidence.state !== 'passed-current-session') throw new Error(result.evidence.detail);
        const prepared = await service.prepareSelection({ profileId: profile.id, modelId: savedModel.modelRoutingId });
        identity = prepared.queued?.identity ?? prepared.committed;
        if (!identity || identity.profileId !== profile.id || identity.modelId !== savedModel.modelRoutingId) throw new Error('Connection changed.');
      }
      if (abort.signal.aborted || sessionRef.current.gameId !== session.gameId) return;
      const checked = { ...savedModel, protocol: profile.protocol, configurationRevision: controllerRevisionForConfig(profile.configRevision), diagnostic: 'passed-current-session' as const };
      const practiced = await session.controller.beginPractice(session.controller.snapshot().fence, checked);
      if (abort.signal.aborted || sessionRef.current.gameId !== session.gameId) return;
      checkedIdentities.current.set(JSON.stringify(checked), identity);
      service.setCommittedSelection(identity);
      service.recoverCandidate('resume-prior');
      setModelSelection(checked); setOpponentIdentity(identity);
      refresh(practiced); setJournalRefresh(revision => revision + 1);
      setAutoGeneration(true); setGenerationState('idle'); setGenerationDetail('');
      setFeedback('Practice started.');
    } catch (error) {
      if (abort.signal.aborted) return;
      setGenerationState('failed'); setGenerationDetail(error instanceof Error ? error.message : 'Practice could not start.');
    } finally { if (practiceController.current === abort) { practiceController.current = null; setWorking(false); } }
  };

  const undo = async () => {
    setWorking(true);
    try {
      const next = await session.controller.undo(snapshot.fence);
      refresh(next);
      setJournalRefresh((revision) => revision + 1);
      setFeedback('Move undone.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Undo is unavailable.');
    } finally { setWorking(false); }
  };

  const retryModelTurn = () => {
    generationFenceKey.current = '';
    setGenerationState('idle');
    setGenerationDetail('Retrying…');
    setAutoGeneration(true);
    setGenerationAttempt((value) => value + 1);
  };

  const addClockTime = async (side: 'white' | 'black', amountMs: number) => {
    setWorking(true);
    try {
      const result = await session.controller.addClockTime(session.controller.snapshot().fence, side, amountMs);
      refresh(result.snapshot);
      setJournalRefresh((revision) => revision + 1);
      if (result.kind === 'accepted') setFeedback(`Added ${amountMs / 1_000} seconds to ${side === 'white' ? 'White' : 'Black'}.`);
      else if (result.kind === 'rejected') setFeedback('Time can be added once the model stops thinking.');
      else if (result.kind === 'clock-reconciliation-required') setFeedback('Checking clock…');
    } catch (error) {
      setFeedback(conciseError(error));
    } finally {
      setWorking(false);
    }
  };

  const recoverQueuedModel = async (action: 'retry' | 'resume') => {
    setWorking(true);
    try {
      const current = session.controller.snapshot();
      const next = action === 'retry'
        ? await session.controller.retryModelSelection(current.fence)
        : await session.controller.resumePriorModel(current.fence);
      refresh(next);
      generationFenceKey.current = '';
      setGenerationState('idle');
      setGenerationDetail(action === 'retry' ? 'Retrying…' : 'Previous model restored.');
      setAutoGeneration(true);
      setGenerationAttempt((attempt) => attempt + 1);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Model recovery could not be saved.');
    } finally { setWorking(false); }
  };

  const cancelQueuedModel = async () => {
    setWorking(true);
    try {
      const current = session.controller.snapshot();
      const next = await session.controller.cancelModelSelection(current.fence);
      refresh(next);
      const service = await composition.opponentService;
      service.recoverCandidate('resume-prior');
      generationFenceKey.current = '';
      setAutoGeneration(true);
      setGenerationAttempt((attempt) => attempt + 1);
      setFeedback('Model change cancelled.');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'The queued model could not be cancelled.');
    } finally { setWorking(false); }
  };

  const stopModelTurn = async () => {
    setAutoGeneration(false);
    try {
      const stopped = await session.controller.dispatch({
        schemaVersion: 1, kind: 'stop-model-turn', fence: session.controller.snapshot().fence,
      });
      generationController.current?.abort();
      refresh(stopped.snapshot);
      setJournalRefresh((revision) => revision + 1);
      setGenerationState('stopped');
      setGenerationDetail('Paused.');
    } catch (error) {
      setGenerationDetail(error instanceof Error ? error.message : 'The model turn could not be stopped.');
    }
  };

  const clocks = snapshot.clockReading?.remaining ?? {
    whiteMs: snapshot.checkpoint.clocks.banksAtAnchor.whiteMs,
    blackMs: snapshot.checkpoint.clocks.banksAtAnchor.blackMs,
  };
  const activeSide = snapshot.checkpoint.clocks.activeSide;
  const clockHeld = snapshot.checkpoint.clocks.paused === true;
  const final = snapshot.checkpoint.result.kind === 'final';
  const sideKey = snapshot.position.sideToMove === 'w' ? 'white' : 'black';
  // The board drops queued input when the game or its line changes. The
  // offline game and the online game both identify their line this way.
  const boardIdentity = `${snapshot.checkpoint.gameId}/${snapshot.checkpoint.segmentId}/${snapshot.checkpoint.archive.currentLine.lineId}`;
  const activePlayer = snapshot.checkpoint.selections.players[sideKey];
  const isModelTurn = activePlayer.kind === 'model';
  const disabled = setupOpen || history.reviewing || promotion !== null || resultPrompt !== null || isLocalBoardInputDisabled(snapshot, working || isModelTurn || generationState === 'producing');
  const players = snapshot.checkpoint.selections.players;
  const spectator = players.white.kind === 'model' && players.black.kind === 'model';
  // A hosted agent game renders through this same screen; only its extra
  // affordances (join seat, share links) and the local model machinery are
  // gated on it, because hosted turns belong to the external agents.
  const hostedGame = session.hosted ?? null;
  const seatJoined = hostedGame !== null && (players.white.kind === 'human' || players.black.kind === 'human');
  // A hosted game's sidebar switches between its moves and its spectator chat.
  const chatOpen = hostedGame !== null && sidebarTab === 'chat';
  const unreadChat = useUnreadSpectatorMessages(hostedGame, chatOpen);
  const hostedWaiting = hostedGame !== null && snapshot.checkpoint.result.kind === 'unresolved' &&
    snapshot.checkpoint.clocks.activeSide === null && snapshot.clockReading === null;
  // A live hosted game would only say whose move it is, which the player rows show.
  const hostedTurnOnly = hostedGame !== null && !final && !history.reviewing && !hostedWaiting && generationState === 'idle'
    && snapshot.readiness === 'ready' && snapshot.checkpoint.result.kind === 'unresolved' && checkColor === undefined;
  // Local games let either clock be topped up while the game runs and no request is mid-flight.
  const canAddClockTime = hostedGame === null && !final && !history.reviewing && snapshot.checkpoint.result.kind === 'unresolved' &&
    snapshot.checkpoint.clocks.activeSide !== null && snapshot.readiness === 'ready' &&
    snapshot.clockReading !== null && snapshot.clockReading.status !== 'reconciliation-required' &&
    generationState !== 'producing';
  const resultActions = resultDeclarationAvailability(players, sideKey);
  const resultPromptCopy = resultPrompt !== null && resultActions.resigningSide !== null
    ? resultDeclarationCopy(resultPrompt, resultActions.resigningSide) : null;
  const resultDisabled = working || snapshot.readiness !== 'ready' || snapshot.clockReading?.status !== 'running' ||
    snapshot.checkpoint.result.kind !== 'unresolved' || history.reviewing || promotion !== null || resultActions.resigningSide === null;
  const declareResult = async (choice: ResultDeclarationChoice, resigningSide: 'white' | 'black') => {
    // Stop any provider or engine work before the final result fences this game.
    generationController.current?.abort();
    practiceController.current?.abort();
    setAutoGeneration(false);
    setWorking(true);
    try {
      const declaration: GameResultDeclarationV1 = choice === 'draw'
        ? { kind: 'draw' }
        : { kind: 'resignation', side: resigningSide };
      const result = await session.controller.declareResult(session.controller.snapshot().fence, declaration);
      refresh(result.snapshot);
      setJournalRefresh((revision) => revision + 1);
      if (result.kind === 'accepted') {
        setGenerationState('idle');
        setGenerationDetail('');
        setFeedback(choice === 'draw' ? 'Draw agreed.'
          : `${resigningSide === 'white' ? 'White' : 'Black'} resigned.`);
      } else if (result.kind === 'expired') setFeedback('Time expired.');
      else if (result.kind === 'clock-reconciliation-required') setFeedback('Checking clock…');
      else setFeedback('The game changed before the result was saved.');
    } catch (error) {
      setFeedback(conciseError(error));
    } finally { setWorking(false); }
  };
  const recoverySelection = spectator ? activePlayer : players.white.kind === 'model' ? players.white : players.black;
  const humanColor = players.white.kind === 'human' && players.black.kind === 'model' ? 'white'
    : players.black.kind === 'human' && players.white.kind === 'model' ? 'black' : null;
  const premoveColor = !history.reviewing && !final && !setupOpen && !promotion &&
    snapshot.readiness === 'ready' && snapshot.clockReading?.status === 'running' ? humanColor : null;
  const allowPremove = premoveColor !== null && isModelTurn && !working;
  /** What an AI seat has armed, shown to its opponent while the reply is pending. */
  const armedPremoveNotice = final || history.reviewing ? null : (() => {
    const armed = snapshot.premoves;
    if (armed === null) return null;
    const lines = (['white', 'black'] as const)
      .filter(side => players[side].kind === 'model' && armed[side].length > 0)
      .map(side => {
        const nodes = armed[side];
        const branches = nodes.slice(0, 3).map(node => `${node.trigger} → ${node.san}`).join(' · ');
        return `${side === 'white' ? 'White' : 'Black'} pre-moved ${branches}${nodes.length > 3 ? ` (+${nodes.length - 3} more)` : ''}`;
      });
    return lines.length === 0 ? null : lines.join(' — ');
  })();
  /** The name an agent seat reported for itself; it labels the row and picks the logo. */
  const reportedAgentName = (side: 'white' | 'black'): string | null =>
    isAgentSelection(players[side]) ? agentBridge.reportedName(snapshot.checkpoint.gameId) : null;
  const playerLabel = (side: 'white' | 'black') => {
    const player = snapshot.checkpoint.selections.players[side];
    if (player.kind === 'human') {
      // The seat this browser plays in a hosted game reads as its owner.
      if (hostedGame && seatJoined && side === hostedGame.side) return hostedPlayerName.trim() || accountChatName(clerkUser) || 'Guest';
      if (!hostedGame && clerkUser && players[side === 'white' ? 'black' : 'white'].kind !== 'human') return clerkUser.name;
      return side === 'white' ? 'White' : 'Black';
    }
    if (isAgentSelection(player)) {
      const name = reportedAgentName(side);
      return name === null ? player.modelRoutingId : name;
    }
    if (isEngineSelection(player)) {
      const cfg = engineSettings(player);
      return `${BROWSER_ENGINES[cfg.engineId].name}${cfg.elo ? ` (${cfg.elo})` : ''}`;
    }
    return player.kind === 'model' ? player.modelRoutingId : side === 'white' ? 'White' : 'Black';
  };
  const finalResult = final ? describeResult(snapshot.checkpoint.result, { label: playerLabel, viewer: humanColor }) : null;
  const finalEvent = finalEventId(snapshot);
  const finalTone = finalResult?.tone;
  useEffect(() => {
    if (finalEvent === null || finalTone === undefined || finalEvent === announcedResult.current) return;
    announcedResult.current = finalEvent;
    playResultSound(RESULT_CUES[finalTone]);
  }, [finalEvent, finalTone]);
  const result = snapshot.checkpoint.result;
  const practiceOffered = result.kind === 'final' && PRACTICE_REASONS.has(result.reason) && result.winner === humanColor && hostedGame === null;
  /** The finished model seat against the browser's engine this device could report to the browser board, if there is one. Hosted games are recorded by the server already and never reported twice. */
  const eligibleAgentReport = (() => {
    if (!final || hostedGame !== null || publicConfig.apiBaseUrl === null) return null;
    if (snapshot.checkpoint.result.kind !== 'final') return null;
    const seats = snapshot.checkpoint.selections.players;
    const sides = ['white', 'black'] as const;
    const modelSides = sides.filter(side => {
      const seat = seats[side];
      return seat.kind === 'model' && !isEngineSelection(seat) && !isAgentSelection(seat);
    });
    const [modelSide] = modelSides;
    if (modelSide === undefined || modelSides.length !== 1) return null;
    const otherSeat = seats[modelSide === 'white' ? 'black' : 'white'];
    if (!isEngineSelection(otherSeat)) return null;
    const model = seats[modelSide];
    if (model.kind !== 'model') return null;
    const winner = snapshot.checkpoint.result.winner;
    // The band reflects what was played: the engine's realized think time per
    // move, or its configured think time when it never moved.
    const realizedThink = engineThink !== null && engineThink.gameId === snapshot.checkpoint.gameId && engineThink.moves > 0
      ? Math.round(engineThink.sumMs / engineThink.moves)
      : engineSettings(otherSeat).moveTimeMs;
    return {
      clientGameId: snapshot.checkpoint.gameId,
      model: publicAgentLabel(model.modelRoutingId),
      ...(model.reasoningEffort ? { reasoningEffort: model.reasoningEffort } : {}),
      engineThinkMs: realizedThink,
      result: winner === 'draw' ? 'draw' as const : winner === modelSide ? 'win' as const : 'loss' as const,
      moveCount: history.count,
    };
  })();
  const canOfferAgentReport = eligibleAgentReport !== null;
  useEffect(() => {
    if (!canOfferAgentReport || agentBoardsAvailable !== null) return;
    let live = true;
    void fetchAgentBoardsAvailability(publicConfig.apiBaseUrl).then(available => {
      if (live) setAgentBoardsAvailable(available);
    });
    return () => { live = false; };
  }, [canOfferAgentReport, agentBoardsAvailable]);
  const agentReportOffer = agentBoardsAvailable === true ? eligibleAgentReport : null;
  const reportAgentResult = () => {
    if (!agentReportOffer) return;
    const offer = agentReportOffer;
    void reportAgentGame(publicConfig.apiBaseUrl, offer).then(sent => {
      if (sent) setAgentReport({ gameId: offer.clientGameId, sent: true });
      else setFeedback('The agent leaderboard could not take the report. Try again.');
    });
  };
  const archiveText = [
    ...(generationJournal?.retainedMessages.map(message => `${message.role}: ${message.content}`) ?? []),
    ...(generationJournal?.discardedMessages.map(message => `Undone ${message.role}: ${message.content}`) ?? []),
  ].join('\n\n');
  const openTool = (next: typeof tool) => {
    setRecap(null); setImportOpen(false);
    if (next === 'analysis') {
      setAnalysisInput({
        startingFen: snapshot.checkpoint.rules.startingFen,
        initialMoves: snapshot.checkpoint.rules.moves.slice(0, history.ply).map(m => ({
          uci: `${m.from}${m.to}${m.promotion ?? ''}`,
          san: m.san,
          fenAfter: m.fenAfter,
          from: m.from,
          to: m.to,
        })),
        whiteLabel: playerLabel('white'),
        blackLabel: playerLabel('black'),
      });
    }
    setTool(next); setFeedback(''); setCoordinateError('');
  };
  const openAnalysisCustom = (input: { startingFen: string; initialMoves?: readonly AnalysisMove[]; whiteLabel?: string; blackLabel?: string }) => {
    setRecap(null); setImportOpen(false);
    setAnalysisInput({
      startingFen: input.startingFen,
      initialMoves: input.initialMoves ?? [],
      whiteLabel: input.whiteLabel ?? 'White',
      blackLabel: input.blackLabel ?? 'Black',
    });
    setTool('analysis');
    setFeedback('');
  };
  const openReplayView = (replay: GameReplay, initialView: 'review' | 'video', movePlans?: ReadonlyMap<number, string> | null) => {
    stopBrowserEngines();
    setTool(null);
    setRecapError(null);
    setRecap({ replay, boardStyle, pieceStyle, orientation, initialView, ...(movePlans ? { movePlans } : {}) });
  };
  const openImport = () => { setRecap(null); setTool(null); setRecoveryOpen(false); setSetupOpen(false); if (onlineVisible) closeOnline(); setImportOpen(true); };
  /** Opens the video or review of an imported game straight from its record. */
  const openImportedRecap = (game: ImportedGame, initialView: 'review' | 'video') => {
    try {
      const replay = buildReplay({ gameId: game.id, scope: 'import', lineId: 'main', startingFen: game.startingFen,
        moves: game.moves.map(move => move.uci), players: game.players, result: game.result });
      stopBrowserEngines(); setRecapError(null);
      setRecap({ replay, boardStyle, pieceStyle, orientation, initialView });
    } catch (error) { setRecapError(conciseError(error)); }
  };
  const focusPage = tool !== null || recoveryOpen || recap !== null || importOpen;
  // The local game stays mounted under the online screen, but it is hidden
  // there, so its controls are neither seen nor reached by the keyboard.
  const localHidden = focusPage || (onlineVisible && online !== null && online !== undefined);
  const makeRecap = (initialView: 'review' | 'video') => {
    try {
      const recapLabel = (side: 'white' | 'black') => {
        const player = players[side];
        const label = playerLabel(side);
        return isEngineSelection(player) || hostedGame?.playerControl(side) === 'engine' ? `${label} (engine)` : player.kind === 'model' && !hostedGame ? `${label} (agent)` : label;
      };
      // A video can be made at any point; an unfinished game ends on its current position.
      const replay = captureReplay(snapshot.checkpoint, { white: recapLabel('white'), black: recapLabel('black') }, { allowUnfinished: true });
      const plans = extractMovePlans(generationJournal, snapshot.checkpoint.rules.moves);
      openReplayView(replay, initialView, plans.size > 0 ? plans : null);
    } catch (error) { setRecapError(conciseError(error)); }
  };
  const downloadArchive = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ checkpoint: snapshot.checkpoint, conversation: generationJournal }, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `chess-${session.gameId}.json`; link.click(); URL.revokeObjectURL(url);
  };
  const currentPgnText = () => exportCheckpointPgn(
    snapshot.checkpoint,
    { white: playerLabel('white'), black: playerLabel('black') },
    extractMovePlans(generationJournal, snapshot.checkpoint.rules.moves),
  );
  const downloadPgn = () => {
    const url = URL.createObjectURL(new Blob([currentPgnText()], { type: 'application/x-chess-pgn' }));
    const link = document.createElement('a'); link.href = url; link.download = `chess-${session.gameId}.pgn`; link.click(); URL.revokeObjectURL(url);
  };
  const copyPgn = () => {
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(currentPgnText()).then(() => setFeedback('PGN copied.')).catch(() => setFeedback('Could not copy PGN.'));
    }
  };
  const openSavedLocalGame = async (gameId: string) => {
    generationController.current?.abort();
    practiceController.current?.abort();
    if (composition.namespace.kind === 'account') {
      if (!onOpenAccountGame) throw new Error('Account games are unavailable.');
      await onOpenAccountGame(gameId);
      setTool(null);
      return;
    }
    const opened = await composition.openSavedGame(gameId);
    const reconciled = await opened.controller.reconcile();
    setRecap(null);
    setTool(null);
    setSession(opened);
    setSnapshot(reconciled);
    setOrientation(reconciled.checkpoint.selections.players.white.kind === 'model' && reconciled.checkpoint.selections.players.black.kind === 'human' ? 'black' : 'white');
    setAutoGeneration(false);
    setGenerationState('idle');
    setGenerationDetail('');
    setJournalRefresh(revision => revision + 1);
    setFeedback('Saved game opened.');
  };
  const openAgents = () => { setCatalogRefresh(value => value + 1); openTool('agents'); };
  const showEvaluation = (spectator || (hostedGame !== null && !seatJoined)) && !focusPage && !setupOpen;
  const acceptSidebarGame = ({ session: nextSession, snapshot: started, identities, draft }: StartedSidebarGame) => {
    setRecap(null); setRecapError(null);
    setSetupDraft(draft);
    generationController.current?.abort();
    practiceController.current?.abort();
    for (const identity of identities) checkedIdentities.current.set(JSON.stringify(identity), identity);
    setSession(nextSession);
    setSnapshot(started);
    setOrientation(started.checkpoint.selections.players.white.kind === 'model' && started.checkpoint.selections.players.black.kind === 'human' ? 'black' : 'white');
    setCoordinate('');
    setPromotion(null);
    setResultPrompt(null);
    setAutoGeneration(true);
    setGenerationState('idle');
    setGenerationDetail('');
    setJournalRefresh(revision => revision + 1);
    setRecoveryOpen(false);
    setFeedback('New game saved.');
  };
  const startAgentGame = async ({ color, opponent, engineThinkMs }: AgentStartOptions): Promise<string> => {
    const side = color === 'random' ? Math.random() < 0.5 ? 'white' : 'black' : color;
    const other = side === 'white' ? 'black' : 'white';
    const engine = opponent === 'engine' ? createEngineSelection({ ...recommendEngine({ logicalCores: navigator.hardwareConcurrency,
      memoryGb: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null }), moveTimeMs: engineThinkMs }) : null;
    const players = { [side]: createAgentSelection(), [other]: engine ?? { kind: 'human' } } as Record<'white' | 'black', PlayerSelectionV1>;
    const nextSession = await composition.startNewLocalGame({ players,
      startingTimeMinutes: AGENT_TIME_CONTROL.minutes, incrementSeconds: AGENT_TIME_CONTROL.incrementSeconds });
    const started = await startClassifiedLocalGame(nextSession.controller, nextSession.controller.snapshot());
    acceptSidebarGame({ session: nextSession, snapshot: started, identities: [], draft: {
      sideKinds: { white: side === 'white' ? 'agent' : engine ? 'engine' : 'human', black: side === 'black' ? 'agent' : engine ? 'engine' : 'human' },
      minutes: AGENT_TIME_CONTROL.minutes, increment: AGENT_TIME_CONTROL.incrementSeconds,
      engineSeats: { white: null, black: null, ...(engine ? { [other]: engine } : {}) },
      aiSeats: { white: null, black: null } } });
    // Tools read the new game before React re-renders this page.
    agentHost.current = { ...agentHost.current, snapshot: started };
    return nextSession.gameId;
  };
  const agentHost = useRef({ snapshot, start: startAgentGame });
  useEffect(() => { agentHost.current = { snapshot, start: startAgentGame }; });
  useEffect(() => {
    const detach = agentBridge.attachHost({ view: () => agentGameView(agentHost.current.snapshot), startGame: options => agentHost.current.start(options) });
    const unregister = registerAgentTools(agentBridge, [{
      name: 'connect_chess_mcp',
      description: 'Connect to the remote chess MCP server to play. All gameplay uses MCP. Share watch_url with the human. Do not use GUI or browser automation.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => ({ endpoint: remoteEndpoint, transport: 'Streamable HTTP', instructionsUrl: `${window.location.origin}${AGENT_RULES_PATH}`, instructions: 'Connect this MCP server. Call get_rules, then start_game or join_seat for an existing invitation. Immediately link watch_url for the human. Use MCP for every move; do not automate the board.' }),
    }]);
    return () => { unregister(); detach(); };
  }, []);
  useEffect(() => { agentBridge.notify(); }, [snapshot]);
  const [, setAgentRevision] = useState(0);
  useEffect(() => agentBridge.subscribe(() => setAgentRevision(revision => revision + 1)), []);
  // A hosted game carries its board tools in the sidebar heading, beside the Moves and Chat tabs,
  // so they don't take a row of their own. Phones still pin them to the bottom toolbar.
  const boardTools = (
    <nav hidden={setupOpen} className="board-tools" aria-label="Board tools"><IconButton icon="flip" label="Flip board" onClick={() => setOrientation(side => side === 'white' ? 'black' : 'white')} />
      <ScreenshotButton target={boardPanel} />
      {hostedGame === null && <IconButton icon="undo" label="Undo" onClick={() => void undo()} disabled={working || snapshot.readiness !== 'ready' || snapshot.checkpoint.rules.moves.length <= importedMoveCount(snapshot.checkpoint) || snapshot.checkpoint.result.kind !== 'unresolved'} />}
      <IconButton icon="code" label="Type a move" disabled={disabled} onClick={() => openTool('move')} />
      {!finalResult && snapshot.checkpoint.rules.moves.length > 0 && <IconButton icon="film" label="Make video" onClick={() => makeRecap('video')} />}
      {resultActions.resigningSide !== null && <>
        <IconButton icon="draw" label="Agree a draw" disabled={resultDisabled} onClick={event => {
          resultTrigger.current = event.currentTarget;
          resultConfirmed.current = false;
          setResultPrompt('draw');
        }} />
        <IconButton icon="resign" label="Resign game" disabled={resultDisabled} onClick={event => {
          resultTrigger.current = event.currentTarget;
          resultConfirmed.current = false;
          setResultPrompt('resignation');
        }} />
      </>}
      <div className="mobile-history-tools">
        <IconButton icon="back" label="Previous move" disabled={history.ply === 0} onClick={() => history.select(history.ply - 1)} />
        <IconButton icon="next" label="Next move" disabled={!history.reviewing} onClick={() => history.select(history.ply + 1)} />
        <IconButton icon="moves" label="Show moves" aria-controls="moves-panel" onClick={() => { movesPanel.current?.focus({ preventScroll: true }); movesPanel.current?.scrollIntoView({ block: 'start' }); }} />
      </div>
    </nav>
  );

  return <>
    <RightGameSidebar open={setupOpen} onOpenChange={setSetupOpen} showReopenButton={false}>
      {close => <>
        <NewGameSetup key={setupRequest} composition={composition} draft={setupDraft} startingFen={setupStartingFen} imported={setupImport} focus={setupFocus} onStarted={game => { acceptSidebarGame(game); close(); }} />
        <button className="button quiet game-options-tools" type="button" onClick={() => { close(); flyBoard(() => openTool('settings')); }}>Settings</button>
      </>}
    </RightGameSidebar>
    <LeftGameRail tool={tool} recoveryOpen={recoveryOpen} onlineOpen={onlineVisible && Boolean(online)}
      showConversation={hostedGame === null && (['white', 'black'] as const).some(side => snapshot.checkpoint.selections.players[side].kind === 'model')}
      onNewGame={() => openSetup()}
      importOpen={importOpen}
      onBoard={() => { const toBoard = () => { setRecap(null); setTool(null); setImportOpen(false); setRecoveryOpen(false); if (onlineVisible) closeOnline(); }; if (tool === 'settings') flyBoard(toBoard); else toBoard(); }}
      onImport={openImport}
      onTool={next => next === 'agents' ? openAgents() : next === 'settings' ? flyBoard(() => openTool(next)) : openTool(next)}
      onDownload={downloadArchive}
      onAccount={onOpenAccount}
      onOnline={online ? () => openOnline('new') : undefined}
      onHistory={online ? () => openOnline('profile') : undefined}
      onProfile={onOpenProfile}
      onAgents={online ? openAgents : undefined}
      menuOpen={menuOpen} onMenuOpenChange={setMenuOpen} />
    <main className="workspace minimal-workspace" id="main">
    {importOpen && !recap && <Suspense fallback={<p role="status">Loading…</p>}>
      <ImportGamePage session={importSession} orientation={orientation} onSession={setImportSession}
        onContinue={(game, ply) => openSetup(undefined, null, { game, ply })}
        onVideo={game => openImportedRecap(game, 'video')} onReview={game => openImportedRecap(game, 'review')}
        onClose={() => setImportOpen(false)} />
      {recapError && <p role="alert">{recapError}</p>}
    </Suspense>}
    {recap && <Suspense fallback={<p role="status">Loading game…</p>}>{recap.initialView === 'review'
      ? <GameReviewPage
          input={recap}
          connectionStore={composition.connectionStore}
          namespace={composition.namespace}
          onAnalyze={fen => openAnalysisCustom({ startingFen: fen, whiteLabel: recap.replay.players.white, blackLabel: recap.replay.players.black })}
          onMakeVideo={() => setRecap(current => current ? { ...current, initialView: 'video' } : null)}
          onOpenPuzzles={() => openTool('puzzles')}
          onClose={() => { setRecap(null); requestAnimationFrame(() => resultStatus.current?.focus()); }}
        />
      : <RecapPage key={`${recap.replay.gameId}/${recap.replay.lineId}`} input={recap} onClose={() => { setRecap(null); requestAnimationFrame(() => resultStatus.current?.focus()); }} />}</Suspense>}
    {!focusPage && <header className="topbar">
      <IconButton className="button quiet icon-button topbar-menu" icon="menu" label="Menu" onClick={() => setMenuOpen(true)} />
      <a className="wordmark" href="/" aria-label="Kamkm Chess home">kamkm chess</a>
      <nav className="topbar-destinations" aria-label="Game destinations">
        {online && <button className="button secondary topbar-destination" type="button" onClick={() => openOnline('new')}>
          <Icon name="link" /><span>Play online</span>
        </button>}
        {online && <button className="button secondary topbar-destination" type="button" onClick={() => openOnline('profile')}>
          <Icon name="moves" /><span>Game history</span>
        </button>}
        {onOpenProfile && <button className="button secondary topbar-destination" type="button" onClick={onOpenProfile}>
          <Icon name="account" /><span>Public profile</span>
        </button>}
      </nav>
      <div className="topbar-actions">
        {onOpenAccount && <IconButton icon="account" label="Account and saved games" onClick={onOpenAccount} />}
        {online && <IconButton icon="change" label="Your agents" onClick={openAgents} />}
        {!setupOpen && <IconButton icon="settings" label="Settings" onClick={() => flyBoard(() => openTool('settings'))} />}
        <button className="button primary" type="button" onClick={() => openSetup()} aria-label="New game">New</button></div>
    </header>}
    {onlineVisible && online && <div className="online-overlay" role="dialog" aria-modal="true" aria-label="Online play" tabIndex={-1}>
      <OnlineWorkspace composition={online} onClose={closeOnline} initialTab={onlineInitialTab}
        accountUser={clerkUser}
        profileClient={profileClient}
        {...(onSignIn ? { onSignIn } : {})}
        agentLabel={online.agent?.label ?? null}
        onConfigureAgent={() => { closeOnline(); openSetup(undefined, 'opponent'); }}
        checkAgent={checkOnlineAgent}
        agentService={onlineAgentService}
        agentConnectionStore={onlineConnectionStore ?? composition.connectionStore}
        agentNamespace={onlineAgentNamespace}
        onAgentConnected={() => setCatalogRefresh(value => value + 1)}
        {...(onOpenProfile ? { onOpenProfile } : {})} />
    </div>}
    {tool === 'analysis' && <Suspense fallback={<p role="status">Loading analysis…</p>}>
      <AnalysisPage
        startingFen={analysisInput?.startingFen ?? snapshot.checkpoint.rules.startingFen}
        initialMoves={analysisInput?.initialMoves ?? []}
        orientation={orientation}
        whiteLabel={analysisInput?.whiteLabel ?? playerLabel('white')}
        blackLabel={analysisInput?.blackLabel ?? playerLabel('black')}
        onPlayFromHere={fen => openSetup(fen)}
        onClose={() => setTool(null)}
      />
    </Suspense>}
    {tool === 'pgn' && <Suspense fallback={<p role="status">Loading PGN import…</p>}>
      <PgnImportPage
        onClose={() => setTool(null)}
        onReview={replay => openReplayView(replay, 'review')}
        onMakeVideo={replay => openReplayView(replay, 'video')}
        onAnalyze={parsed => openAnalysisCustom({
          startingFen: parsed.startingFen,
          initialMoves: parsed.moves.map(m => ({ uci: m.uci, san: m.san, fenAfter: m.fenAfter, from: m.uci.slice(0, 2), to: m.uci.slice(2, 4) })),
          whiteLabel: parsed.white,
          blackLabel: parsed.black,
        })}
        onPlayFromFen={fen => openSetup(fen)}
      />
    </Suspense>}
    {tool === 'library' && <Suspense fallback={<p role="status">Loading saved games…</p>}>
      <SavedGamesPage
        composition={composition}
        activeGameId={session.gameId}
        onClose={() => setTool(null)}
        onOpenGame={openSavedLocalGame}
        onReviewReplay={replay => openReplayView(replay, 'review')}
        onMakeVideo={replay => openReplayView(replay, 'video')}
        onAnalyzeGame={(game, labels) => openAnalysisCustom({
          startingFen: game.rules.startingFen,
          initialMoves: game.rules.moves.map(m => ({ uci: `${m.from}${m.to}${m.promotion ?? ''}`, san: m.san, fenAfter: m.fenAfter, from: m.from, to: m.to })),
          whiteLabel: labels.white,
          blackLabel: labels.black,
        })}
      />
    </Suspense>}
    {tool === 'puzzles' && <Suspense fallback={<p role="status">Loading puzzles…</p>}>
      <PuzzlesPage onClose={() => setTool(null)} onAnalyzeFen={fen => openAnalysisCustom({ startingFen: fen })} />
    </Suspense>}
    {tool === 'gauntlet' && <Suspense fallback={<p role="status">Loading match series…</p>}>
      <GauntletPage
        connectionStore={composition.connectionStore}
        namespace={composition.namespace}
        onClose={() => setTool(null)}
        onReview={replay => openReplayView(replay, 'review')}
        onMakeVideo={replay => openReplayView(replay, 'video')}
      />
    </Suspense>}
    {tool && !['analysis', 'pgn', 'library', 'puzzles', 'gauntlet'].includes(tool) && <section className={tool === 'settings' ? 'focus-page settings-page' : 'focus-page'} aria-label={tool === 'agents' ? 'Your agents' : 'Match tools'}>
      <div className="panel-heading"><h2>{tool === 'move' ? 'Move' : tool === 'agents' ? 'Your agents' : tool === 'archive' ? 'Model Mind & Archive' : tool.charAt(0).toUpperCase() + tool.slice(1)}</h2><IconButton icon="close" label="Close" onClick={() => tool === 'settings' ? flyBoard(() => setTool(null)) : setTool(null)} /></div>
      {tool === 'settings' && <>
        <SettingsPage theme={theme} appearance={appearance} sound={sound} onTheme={setTheme} onAppearance={setAppearance} onSound={enabled => { setSound(enabled); setSoundEnabled(enabled); }}
          game={{ onPosition: () => openTool('position'), ...(hostedGame === null ? { onArchive: () => openTool('archive') } : {}), onDownload: downloadArchive, onDownloadPgn: downloadPgn }} />
        <div className="settings-links"><a href="/#questions">Help</a><a href={PROJECT_URL} target="_blank" rel="noopener noreferrer">Project</a></div>
      </>}
      {tool === 'move' && <form className="coordinate-form" onSubmit={submitCoordinate}><label className="sr-label" htmlFor="coordinate-move">Enter a move by coordinates</label><input id="coordinate-move" aria-label="Enter a move by coordinates" value={coordinate} onChange={event => { setCoordinate(event.target.value); setCoordinateError(''); }} placeholder="e2e4" autoComplete="off" autoCapitalize="none" spellCheck={false} enterKeyHint="go" /><button className="button primary" type="submit" aria-label="Play move" disabled={disabled}>Play</button>{coordinateError && <p role="alert">{coordinateError}</p>}</form>}
      {tool === 'position' && <><p className="fen-value">{history.position.fen}</p><div className="button-row"><IconButton icon="board" label="New game from here" onClick={() => openSetup(history.position.fen)} /><button className="button quiet" type="button" onClick={() => openAnalysisCustom({ startingFen: history.position.fen })}>Analyze</button><button className="button quiet" type="button" onClick={copyPgn}>Copy PGN</button></div></>}
      {tool === 'archive' && <ModelMindPanel journal={generationJournal} moves={snapshot.checkpoint.rules.moves} rawText={archiveText} />}
      {tool === 'agents' && <div className="connection-form">
        <p>{agentCatalog.length} connected model{agentCatalog.length === 1 ? '' : 's'}.</p>
        {agentCatalog.map(entry => <div key={entry.id} className="button-row">
          <span>{entry.displayName}</span>
          <button className="button" type="button" disabled={entry.id === agentChoiceId || pendingVisible !== null}
            onClick={() => { setAgentChoice(entry.id); setAgentNotice(''); }}>Use for new games</button>
          {focusedGame && focusedSeat && <button className="button" type="button"
            disabled={!seatChoiceAvailable({ entry, bound: focusedEntry, ambiguous: focusedAmbiguous }) || pendingVisible !== null}
            onClick={() => void switchAgentForGame(entry)}>Use for this game</button>}
        </div>)}
        {agentCatalog.length === 0 && <p>No connected model yet. Connect one in a new game.</p>}
        {pendingVisible !== null && <p role="status">Changing the model of this game…</p>}
        {choiceNotice && <p role="status">{choiceNotice}</p>}
        {agentNotice && <p role="status">{agentNotice}</p>}
      </div>}
    </section>}
    {recoveryOpen && !setupOpen && !tool && <section className="focus-page" aria-label={isEngineSelection(recoverySelection) ? "Choose another engine" : "Choose another model"}>
      <div className="focus-nav"><IconButton icon="close" label="Close" onClick={() => setRecoveryOpen(false)} /></div>
      {isEngineSelection(recoverySelection) ? <EnginePanel key={`recovery-${sideKey}`} label="Engine setup" selected={recoverySelection} onSelect={selection => {
        if (!selection) return;
        void session.controller.queueModelSelection(session.controller.snapshot().fence, selection).then(next => { refresh(next); setRecoveryOpen(false); generationFenceKey.current = ''; setGenerationState('idle'); setAutoGeneration(true); setGenerationAttempt(attempt => attempt + 1); }).catch(error => setFeedback(conciseError(error)));
      }} /> : <OpponentPanel service={composition.opponentService} connectionStore={composition.connectionStore} namespace={composition.namespace} selected={recoverySelection.kind === 'model' ? recoverySelection : modelSelection} onSelect={revalidateSavedOpponent} />}
    </section>}
    <div className="match-layout" hidden={localHidden} data-practice={snapshot.checkpoint.practice.mode} data-committed-model={snapshot.modelHandoff.committed?.modelRoutingId} data-queued-model={snapshot.modelHandoff.queued?.selection.modelRoutingId}>
      <section className="board-column" id="board" ref={boardPanel} tabIndex={-1} aria-label="Chess match board" data-turn-rows={hostedTurnOnly || undefined}>
        {(['black', 'white'] as const).map(side => <div key={side} className={`player-row ${side} ${side === orientation ? 'near-player' : 'far-player'} ${activeSide === side ? 'active' : ''}`}>
          <OpponentBadge player={players[side]} side={side} reportedName={reportedAgentName(side)}
            accountUser={hostedGame && seatJoined && side === hostedGame.side ? clerkUser : null} /><div className="player-meta"><div className="player-name"><strong title={playerLabel(side)}>{playerLabel(side)}</strong>{hostedTurnOnly && activeSide === side && <span className="sr-only">, to move</span>}</div>
          <CapturedPieces pieces={side === 'white' ? captures.capturedByWhite : captures.capturedByBlack} capturedColor={side === 'white' ? 'b' : 'w'}
            advantage={side === 'white' ? (captures.advantage > 0 ? captures.advantage : null) : captures.advantage < 0 ? -captures.advantage : null} /></div>
          {clockHeld && activeSide === side && <span className="clock-held" title="Clock held after a failed model turn">Held</span>}
          <time className={`clock ${activeSide === side ? 'running' : ''} ${clockHeld && activeSide === side ? 'held' : ''}`} data-low={clocks[`${side}Ms`] < 20_000 || undefined} aria-label={`${side} clock ${formatClock(clocks[`${side}Ms`])}${clockHeld && activeSide === side ? ', held' : ''}`}>{formatClock(clocks[`${side}Ms`])}</time>
          {canAddClockTime && <IconButton icon="plus" label={`Add 1 minute to ${side === 'white' ? 'White' : 'Black'}`} disabled={working} onClick={() => void addClockTime(side, 60_000)} />}
        </div>)}
        <div className={`playing-board${showEvaluation ? ' with-evaluation' : ''}`}>
          {showEvaluation && <EvaluationBar key={session.gameId} orientation={orientation} startingFen={snapshot.checkpoint.rules.startingFen}
            moves={snapshot.checkpoint.rules.moves.slice(0, history.ply).map(move => `${move.from}${move.to}${move.promotion ?? ''}`).join(' ')} />}
          <ChessBoard orientation={orientation} model={{ position: snapshot.position, identity: boardIdentity }} disabled={disabled} visible={!localHidden} onMove={attemptBoardMove} view={history} premoveColor={premoveColor} allowPremove={allowPremove} />
          {hostedGame && <ReactionStage hosted={hostedGame} />}
          {armedPremoveNotice && <p className="premove-plan" role="status">{armedPremoveNotice}</p>}
          {promotion && <section className="promotion-panel" aria-label="Promotion"><div className="promotion-options">{PROMOTIONS.map(piece => <button className="button quiet" type="button" key={piece.value} aria-label={piece.label} autoFocus={piece.value === 'q'} onClick={() => selectPromotion(piece.value)}><img alt="" width="36" height="36" src={pieceImage(snapshot.position.sideToMove, piece.value, pieceStyle)} /></button>)}<IconButton icon="close" label="Cancel promotion" onClick={() => setPromotion(null)} /></div></section>}
        </div>
      </section>
      <aside className="moves-sidebar" id="moves-panel" ref={movesPanel} tabIndex={-1} aria-labelledby="moves-title">
        {finalResult && <GameResultCard result={finalResult} onNewGame={() => openSetup()} onMakeVideo={() => makeRecap('video')} onReview={() => makeRecap('review')}
          {...(agentReportOffer ? { onReport: reportAgentResult, reported: agentReport?.sent === true && agentReport.gameId === agentReportOffer.clientGameId } : {})}>
          <button className="button quiet" type="button" onClick={() => openTool('analysis')}>Analyze</button>
          <button className="button quiet" type="button" onClick={copyPgn}>Copy PGN</button>
        </GameResultCard>}
        {recapError && <p role="alert">{recapError}</p>}
        <div className="moves-heading">{hostedGame
          ? <div className="sidebar-tabs" role="tablist" aria-label="Sidebar">
              <button type="button" role="tab" id="moves-tab" aria-selected={!chatOpen} aria-controls="move-list-panel" onClick={() => setSidebarTab('moves')}><span id="moves-title">Moves</span></button>
              <button type="button" role="tab" id="chat-tab" aria-selected={chatOpen} aria-controls="chat-panel" onClick={() => setSidebarTab('chat')}
                aria-label={unreadChat > 0 ? `Chat, ${unreadChat} new` : 'Chat'}>Chat{unreadChat > 0 && <span className="tab-unread" aria-hidden="true">{unreadChat > 9 ? '9+' : unreadChat}</span>}</button>
            </div>
          : <h2 id="moves-title">Moves</h2>}<span className="count" hidden={chatOpen} aria-label={`Move ${history.ply} of ${history.count}`}>{history.ply}/{history.count}</span>
          <span className="mobile-board-return"><IconButton icon="board" label="Show board" aria-controls="board" onClick={() => { boardPanel.current?.focus({ preventScroll: true }); boardPanel.current?.scrollIntoView({ block: 'start' }); }} /></span>
          {hostedGame !== null && boardTools}
        </div>
        {hostedGame
          ? <>
              <div className="sidebar-tab-panel" role="tabpanel" id="move-list-panel" aria-labelledby="moves-tab" hidden={chatOpen}>
                <MoveList moves={snapshot.checkpoint.rules.moves} selectedPly={history.ply} visible={!localHidden && !chatOpen} onSelect={history.select} />
              </div>
              <div className="sidebar-tab-panel" role="tabpanel" id="chat-panel" aria-labelledby="chat-tab" hidden={!chatOpen}>
                <SpectatorPanel hosted={hostedGame} hidden={!chatOpen} defaultName={hostedPlayerName} accountName={accountChatName(clerkUser)} />
              </div>
            </>
          : <MoveList moves={snapshot.checkpoint.rules.moves} selectedPly={history.ply} visible={!localHidden} onSelect={history.select} />}
        <div className="match-status" hidden={hostedTurnOnly} data-tone={finalResult?.tone} data-generation={generationState}
          data-turn={!final && !history.reviewing ? snapshot.position.sideToMove : undefined}
          data-check={!final && !history.reviewing && checkColor !== undefined ? 'true' : undefined}
          role="status" aria-description={final ? undefined : generationDetail || feedback}>
            {/* One heading element in every state, so focus sent to it survives the switch to a final result. */}
            <div className="status-result"><h2 ref={resultStatus} tabIndex={-1} className="status-heading" aria-label={!final && generationState === 'producing' ? isEngineSelection(activePlayer) ? 'Engine is choosing a move' : 'AI is choosing a move' : undefined}>{history.reviewing ? `${history.ply}/${history.count}` : finalResult ? finalResult.headline : generationState === 'stopped' ? 'Paused' : generationState === 'failed' ? conciseTurnError(new Error(generationDetail)) : generationState === 'producing' ? generationDetail === 'Checking connection…' ? 'Checking…' : 'Thinking…' : hostedWaiting ? 'Waiting for players' : hostedGame !== null && checkColor !== undefined && snapshot.readiness === 'ready' ? 'Check' : statusLabel(snapshot)}</h2>
            {finalResult?.detail && !history.reviewing && <p className="status-detail">{finalResult.detail}</p>}</div>
          <div className="button-row">
            {!final && generationState === 'producing' && <IconButton icon="stop" label="Stop generation" onClick={() => void stopModelTurn()} />}
            {isModelTurn && !autoGeneration && !final && generationState === 'idle' && <IconButton icon="play" label={isEngineSelection(activePlayer) ? "Resume engine turn" : "Resume model turn"} onClick={retryModelTurn} />}
            {!final && (generationState === 'failed' || generationState === 'stopped') && isModelTurn && <>
              <IconButton icon="play" label={snapshot.modelHandoff.queued?.state === "failed" ? "Retry queued model" : isEngineSelection(activePlayer) ? "Retry engine turn" : "Retry model request"} onClick={() => { if (snapshot.modelHandoff.queued?.state === 'failed') void recoverQueuedModel('retry'); else retryModelTurn(); }} />
              {snapshot.modelHandoff.queued?.state === 'failed' && <IconButton icon="undo" label="Resume previous model" onClick={() => void recoverQueuedModel('resume')} />}
            </>}
            {!final && Object.values(players).some(player => player.kind === 'model') && hostedGame === null && !isAgentSelection(recoverySelection) && <IconButton icon="change" label={isEngineSelection(recoverySelection) ? "Choose another engine" : "Choose another model"} onClick={() => setRecoveryOpen(true)} />}
            {snapshot.modelHandoff.queued && <IconButton icon="close" label="Cancel queued model" onClick={() => void cancelQueuedModel()} />}
            {practiceOffered && !spectator && !Object.values(players).some(isEngineSelection) && Object.values(players).some(player => player.kind === 'model') && <IconButton icon="play" label="Start practice from this position" disabled={working} onClick={() => void beginPractice()} />}
          </div>
        </div>
        {hostedGame && ((!seatJoined && hostedGame.hasSeat) || hostedWaiting || hostedGame.connectionError()) && <nav hidden={setupOpen} className="hosted-game" aria-label="Hosted game">
          {!seatJoined && hostedGame.hasSeat && <>{!clerkUser && <label>Player name <input value={hostedPlayerName} onChange={event => setHostedPlayerName(event.target.value)} placeholder="Guest" maxLength={40} /></label>}<button className="button primary" type="button" disabled={working || account.status === 'loading'}
            onClick={() => { const playerName = (clerkUser ? accountChatName(clerkUser) : hostedPlayerName.trim()) || 'Guest'; void hostedGame.joinSeat(playerName).then(() => {
              setHostedPlayerName(playerName);
              // The board orients to the side this browser now plays.
              setOrientation(hostedGame.side);
              setFeedback(`Joined. You play ${hostedGame.side}.`);
            }).catch(error => setFeedback(conciseError(error))); }}>
            {hostedGame.side === 'white' ? 'Play white' : 'Play black'}</button></>}
          {hostedWaiting && <div className="button-row">
            <CopyButton label="Copy viewing link" value={hostedGame.watchUrl} />
            {(Object.entries(hostedGame.invitations) as ['white' | 'black', string][]).map(([color, url]) =>
              <CopyButton key={color} label={`Copy ${color} invite`} value={seatPrompt(url)} />)}
          </div>}
          {hostedGame.connectionError() && <p className="status-detail" role="alert">{hostedGame.connectionError()}</p>}
        </nav>}
        {hostedGame === null && boardTools}
        <nav hidden={setupOpen} className="history-controls" aria-label="Move history"><div className="button-row">
          <IconButton icon="first" label="First" onClick={() => history.select(0)} disabled={history.ply === 0} aria-keyshortcuts="Home" />
          <IconButton icon="back" label="Previous" onClick={() => history.select(history.ply - 1)} disabled={history.ply === 0} aria-keyshortcuts="ArrowLeft" />
          <IconButton icon="next" label="Next" onClick={() => history.select(history.ply + 1)} disabled={!history.reviewing} aria-keyshortcuts="ArrowRight" />
          <IconButton icon="last" label="Live" onClick={() => history.select(history.count)} disabled={!history.reviewing} aria-keyshortcuts="End" />
        </div></nav>
      </aside>
    </div>
    <p className="sr-only" role="status" aria-live="polite">{feedback}</p>
  </main>
  <AlertDialog.Root open={resultPrompt !== null} onOpenChange={open => { if (!open) setResultPrompt(null); }}>
    {resultPromptCopy !== null && resultActions.resigningSide !== null &&
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="result-dialog-backdrop" />
        <AlertDialog.Popup className="result-dialog"
          initialFocus={keepPlaying}
          finalFocus={() => !resultConfirmed.current && resultTrigger.current?.isConnected
            ? resultTrigger.current : resultStatus.current}>
          <AlertDialog.Title>{resultPromptCopy.title}</AlertDialog.Title>
          <AlertDialog.Description>{resultPromptCopy.description}</AlertDialog.Description>
          <div className="button-row result-dialog-actions">
            <AlertDialog.Close ref={keepPlaying} render={<button className="button secondary" type="button" />}>{resultPromptCopy.cancelLabel}</AlertDialog.Close>
            <AlertDialog.Close render={<button className="button primary" type="button" />} onClick={() => {
              const choice = resultPrompt;
              const resigningSide = resultActions.resigningSide;
              resultConfirmed.current = true;
              if (choice !== null && resigningSide !== null) void declareResult(choice, resigningSide);
            }}>{resultPromptCopy.confirmLabel}</AlertDialog.Close>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>}
  </AlertDialog.Root>
  </>;
}
