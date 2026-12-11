/**
 * The online workspace screen (KHA-74).
 *
 * The screen extends the current board-and-moves workspace with compact
 * access to new play, the concurrent games and the profile and history. It
 * renders the canonical online snapshot of the focused match with the same
 * board, the same move list and the same keyboard history tools as the
 * offline game.
 *
 * The rules this module keeps:
 *
 * - The offline game is never replaced. The online screen is a focus page
 *   above it, and the offline game keeps its own controller, its own clock
 *   and its own state.
 * - Switching tabs never joins a queue and never drops a live game. Every
 *   attached match keeps its subscription while another tab is shown.
 * - Every new entry is explicit. The owner may wait with several entries at
 *   once, and the screen offers an explicit new entry for the human seat and
 *   for the seat of the own agent. The default actions keep the shared entry
 *   of the browser, so a game never authorizes another entry on its own.
 * - The screen uses the shared board and the shared move list. The online
 *   position and the online moves are the canonical ones of the service.
 * - The clearly represented actions are icons with an accessible name and a
 *   hover label. The visible copy stays inside the twenty-word convention,
 *   and the regression of the screen counts the words of the new-play panel
 *   and of the profile panel, so a later copy change cannot pass the
 *   convention by claim alone.
 * - The separate declared-models block does not exist. A seat shows one
 *   compact control label.
 * - The profile panel keeps the two removals apart. The ordinary account
 *   deletion removes the account data and keeps the shared games, and it asks
 *   for a confirmation before it sends anything. The explicit removal of the
 *   shared replays stays a separate action, and it asks for its own
 *   confirmation too: the erasure removes the shared replays of both
 *   participants, so the question names that consequence before the owner
 *   confirms it, and the owner may keep the shared replays.
 * - The public history shows the published games of the profile. Every game
 *   names its public opponent, its kind, its outcome and the time of its
 *   completion, and its public replay is one action away. An abort is named
 *   as an abort and it is marked as unscored.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { captureOnlineReplay } from '../review/online-replay.js';
import type { RecapInput } from './RecapPage.js';
import { getBoardStyle } from './board-style.js';
import { getPieceStyle } from './piece-style.js';
import { createRequestOwner } from './request-owner.js';
import { createGuestCredential } from '../online/auth.js';
import { Icon, IconButton } from './Icon.js';
import { ChessBoard } from './ChessBoard.js';
import { ScreenshotButton } from './ScreenshotButton.js';
import { MoveList } from './MoveList.js';
import { OpponentPanel } from './OpponentPanel.js';
import { OpponentLogo } from './OpponentBadge.js';
import { CapturedPieces } from './CapturedPieces.js';
import { capturedSummary } from './captured-material.js';
import { CopyButton } from './copy-button.js';
import { GameResultCard } from './GameResultCard.js';
import { onlineResultAnnouncement } from './online-result.js';
import { playResultSound } from './sounds.js';
import { pieceImage } from './piece-image.js';
import { ProfileAvatarView } from './profile-avatar.js';
import { profileLookupLabels, useSeatProfiles } from './online-identities.js';
import { createProfileClient } from '../profile/client.js';
import type { ProfileClient } from '../profile/client.js';
import { ProfileGameList, ProfileHistorySection, ProfileStats, PublicGameReviewPage } from './ProfileHistory.js';
import { useOwnProfile, useProfileHistory, usePublicGameReview } from './use-profile-history.js';
import { profileJoinedLabel } from './profile-history.js';
import { FriendInvitationPreview } from './friend-preview.js';
import { friendInvitationRequest } from './friend-setup.js';
import {
  ownedInvitationAcceptable,
  ownedInvitationCancelTarget,
  ownedInvitationCancelable,
  ownedInvitationStateLabel,
  ownedInvitationSummary,
} from './online-owned-invitations.js';
import { legalMoves, parsePosition } from '../rules/index.js';
import type { CoordinateMove, Promotion } from '../rules/index.js';
import { PROMOTIONS } from './promotion-options.js';
import { formatOnlineClock, onlineClockReading } from '../online/clock.js';
import type { OnlineClockReading } from '../online/clock.js';
import { onlineSideToMove } from '../online/turn.js';
import type { ProviderRunnerPhase } from '../online/provider-runner.js';
import type { OnlineComposition } from '../online/composition.js';
import type { OnlinePresenceView } from '../online/presence-client.js';
import type { Seat, SeatControl, TimeControl } from '../online/contracts.js';
import type { FriendInvitation, FriendRematch } from '../online/friend-routes.js';
import { rematchAction } from '../online/friends.js';
import type { OnlineHistoryEntry, OnlineProfileHistory } from '../online/history.js';
import { onlineQueueDefaultDetail } from '../online/readiness.js';
import type { OnlineAgentCheck } from '../online/readiness.js';
import type { ModelSelection } from '../controller/index.js';
import type { ConnectionNamespace, ConnectionStore } from '../providers/connections/index.js';
import type { OpponentService } from '../opponents/index.js';
import type { OnlineOfferView, OnlineMatchView } from '../online/updates.js';
import type { OnlineSeatRow } from './online-view.js';
import {
  acceptOnlineDraw,
  acceptOnlineTakeback,
  claimOnlineWin,
  keepOnlineWaiting,
  offerOnlineDraw,
  offerOnlineTakeback,
  onlineConfirmCopy,
  onlineConfirmLabel,
  onlineIncomingOfferNote,
  onlineIncomingOffers,
  onlineOwnOfferNote,
  onlineOwnOffers,
  onlineRecoveryState,
  onlineTakebackAllowed,
  onlineTakebackTarget,
} from './online-match-controls.js';
import type { OnlineConfirmAction } from './online-match-controls.js';
import {
  onlineAppliedMoves,
  onlineConnectionText,
  onlineGameMeta,
  onlineGameState,
  onlinePositionFen,
  onlineSeatControlText,
  onlineSeatRows,
  onlineStatusText,
} from './online-view.js';
import { onlineSeatRunsAgent, onlineTakeoverPort, takeOverOnlineSeat } from './online-takeover.js';
import {
  onlineTakeoverErrorFeedback,
  onlineTakeoverFeedback,
  reportOnlineTakeover,
} from './online-takeover-feedback.js';
import type { OnlineTakeoverSurfaces } from './online-takeover-feedback.js';
import { handSeatToAgent, onlineAgentHandoffFeedback, onlineAgentHandoffPort, reportOnlineAgentHandoff } from './online-agent-handoff.js';
import type { OnlineAgentHandoffSurfaces } from './online-agent-handoff.js';
import { enterOnlineQueue, queueEntryContext, queueEntryControlLabel } from './online-queue-entries.js';
import { enterExplicitQueueEntry } from './online-explicit-entries.js';
import {
  createOnlineAccountDeletion,
  createOnlineReplayErasure,
  onlineAccountDeletionCancelLabel,
  onlineAccountDeletionConfirmGroup,
  onlineAccountDeletionConfirmLabel,
  onlineAccountDeletionCopy,
  onlineAccountDeletionLabel,
  onlineAccountDeletionNote,
  onlineAccountDeletionVisible,
  onlineAccountReplayRemovalLabel,
  onlineAccountReplayRemovalVisible,
  onlineGuestReplayRemovalLabel,
  onlineReplayErasureCancelLabel,
  onlineReplayErasureConfirmGroup,
  onlineReplayErasureConfirmLabel,
  onlineReplayErasureCopy,
  onlineReplayErasureNote,
} from './online-account-removal.js';
import type { OnlineAccountDeletion, OnlineReplayErasure, OnlineReplayErasureScope } from './online-account-removal.js';
import './online.css';
const RecapPage = lazy(() => import('./RecapPage.js'));
const GameReviewPage = lazy(() => import('./GameReviewPage.js'));

/** The tabs of the online screen. */
export type OnlineTab = 'games' | 'new' | 'profile';

export interface OnlineWorkspaceProps {
  readonly composition: OnlineComposition;
  readonly onClose: () => void;
  /** Opens the account profile and history of the owner. */
  readonly onOpenProfile?: () => void;
  /** The signed-in account of this browser, when the page has one. */
  readonly accountUser?: { readonly name: string; readonly imageUrl: string | null } | null;
  /** The signed-in account's profile reads, for the record in the profile section. */
  readonly profileClient?: ProfileClient | null;
  /** Starts the sign-in, when this browser is signed out and accounts are on. */
  readonly onSignIn?: () => void;
  /** Opens the browser-owned AI connection setup before queueing an agent. */
  readonly onConfigureAgent?: () => void;
  /** The public label of the owner's own agent, when one is selected. */
  readonly agentLabel?: string | null;
  /** The section the screen opens on. */
  readonly initialTab?: OnlineTab;
  /**
   * The readiness check of one selected own model.
   *
   * The check runs in the browser, so the credential of the model never
   * reaches the service. A failed check blocks an agent seat: the owner is
   * never given a human seat instead of the model it chose.
   */
  readonly checkAgent?: (selection: ModelSelection) => Promise<OnlineAgentCheck>;
  /** The local connection picker dependencies, supplied by the app shell. */
  readonly agentService?: Promise<OpponentService>;
  readonly agentConnectionStore?: Promise<ConnectionStore>;
  readonly agentNamespace?: ConnectionNamespace;
  /** Refreshes the shell's private agent catalog after a connection is saved. */
  readonly onAgentConnected?: () => void;
}

const CLOCK_CHOICES: readonly { readonly minutes: number; readonly increment: number }[] = [
  { minutes: 3, increment: 2 },
  { minutes: 5, increment: 3 },
  { minutes: 10, increment: 5 },
];

/**
 * The interval of the presence read of the focused match.
 *
 * The offline minute runs while the match version stays the same, so the
 * claim state is read again while the owner waits.
 */
const PRESENCE_REFRESH_MS = 10_000;

/** The interval of the rematch read of a finished match the owner looks at. */
const REMATCH_REFRESH_MS = 4_000;
/** The phases of a queue entry that no longer waits for an opponent. */
const SETTLED_QUEUE_PHASES: ReadonlySet<string> = new Set(['idle', 'assigned', 'matched', 'cancelled']);

function timeControl(minutes: number, increment: number): TimeControl {
  return { startingTimeMs: minutes * 60_000, incrementMs: increment * 1_000 };
}

function screenRequestContext(composition: OnlineComposition, addressInvitation: string | null): string {
  const focus = composition.workspace.focusedMatchId ?? composition.workspace.games[0]?.matchId ?? null;
  return JSON.stringify([composition.identityKey, composition.identityGeneration,
    composition.pendingInvitation ?? addressInvitation, focus]);
}

/**
 * The note of the agent decisions, when the interface renders them.
 *
 * The runner offers its decisions in the phases `uncertain`, `paused`,
 * `failed` and `stopped`. The interface renders the block for the same
 * phases, so the owner sees every decision the runner offers, and the note
 * names the phase honestly: a stopped runner waits for a decision of the
 * owner.
 */
function agentDecisionNote(phase: ProviderRunnerPhase): string | null {
  if (phase === 'uncertain') return 'The agent turn is uncertain.';
  if (phase === 'paused') return 'The agent turn waits for you.';
  if (phase === 'failed') return 'The agent turn failed.';
  if (phase === 'stopped') return 'The agent is stopped. It waits for your decision.';
  return null;
}

/**
 * The visible failure of an action of the screen.
 *
 * The failure is shown, not only announced: a sighted owner has to see that
 * the action failed and what to do about it. The region is an alert, so a
 * screen reader announces it as soon as it appears.
 */
export function OnlineFailureNotice({ failure }: { readonly failure: string }) {
  return <p className="online-error" role="alert">{failure}</p>;
}

/**
 * The confirmation of an action of the match.
 *
 * The copy tells the owner whether the action is an offer the opponent still
 * has to accept or a result that cannot be undone. The panel never describes
 * an offer as an agreement.
 */
export function OnlineConfirmPanel({
  action,
  busy,
  moveNumber,
  onConfirm,
  onCancel,
}: {
  readonly action: OnlineConfirmAction;
  readonly busy: boolean;
  /** The move a takeback offer discards, when the action is a takeback. */
  readonly moveNumber?: number;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return <div className="online-confirm" role="group" aria-label={onlineConfirmLabel(action)}>
    <p>{onlineConfirmCopy(action, moveNumber)}</p>
    <div className="button-row">
      <button className="button primary" type="button" disabled={busy} onClick={onConfirm}>Confirm</button>
      <button className="button quiet" type="button" onClick={onCancel}>Keep playing</button>
    </div>
  </div>;
}

/**
 * The confirmation of the ordinary account deletion.
 *
 * The panel asks before it sends anything, and its copy names what the
 * deletion removes and what it keeps. The panel is separate from the
 * confirmation of a match action, because the account deletion never touches
 * a game.
 */
export function OnlineAccountDeletionPanel({
  busy,
  onConfirm,
  onCancel,
}: {
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return <div className="online-confirm" role="group" aria-label={onlineAccountDeletionConfirmGroup()}>
    <p>{onlineAccountDeletionCopy()}</p>
    <div className="button-row">
      <button className="button primary" type="button" disabled={busy} onClick={onConfirm}>{onlineAccountDeletionConfirmLabel()}</button>
      <button className="button quiet" type="button" onClick={onCancel}>{onlineAccountDeletionCancelLabel()}</button>
    </div>
  </div>;
}

/**
 * The confirmation of an explicit removal of the shared replays.
 *
 * The panel asks before it sends anything, and its copy names the scope of
 * the erasure and its consequence for both participants. The erasure is
 * irreversible, so the panel offers the way back next to the question.
 */
export function OnlineReplayErasurePanel({
  scope,
  busy,
  onConfirm,
  onCancel,
}: {
  /** The scope of the erasure. */
  readonly scope: OnlineReplayErasureScope;
  readonly busy: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return <div className="online-confirm" role="group" aria-label={onlineReplayErasureConfirmGroup()}>
    <p>{onlineReplayErasureCopy(scope)}</p>
    <div className="button-row">
      <button className="button primary" type="button" disabled={busy} onClick={onConfirm}>{onlineReplayErasureConfirmLabel()}</button>
      <button className="button quiet" type="button" onClick={onCancel}>{onlineReplayErasureCancelLabel()}</button>
    </div>
  </div>;
}

/**
 * The removals of the profile panel.
 *
 * The panel offers the three removals, and it keeps them apart:
 *
 * - The ordinary account deletion removes the account data and keeps the
 *   shared games. It asks before it sends anything.
 * - The account-wide erasure removes the shared replays of the whole
 *   account. It asks before it sends anything, and its question names the
 *   consequence for both participants.
 * - The erasure of the guest seat removes the shared replays of the one seat
 *   this browser owns. It asks before it sends anything too.
 *
 * The actions are icon actions with an accessible name and a hover label, so
 * the visible copy of the panel stays inside the twenty-word convention. The
 * notes of the panel are short, and the questions of the confirmations carry
 * the full consequence.
 */
export function OnlineProfileRemovals({
  busy,
  accountSignedIn,
  guestSeatAvailable,
  accountDeletion,
  accountErasure,
  guestErasure,
  onDeleteAccount,
  onEraseAccount,
  onEraseGuest,
}: {
  readonly busy: boolean;
  /** A signed-in account owns an account to delete. */
  readonly accountSignedIn: boolean;
  /** The browser owns a seat of the focused match. */
  readonly guestSeatAvailable: boolean;
  /** The flow of the ordinary account deletion. */
  readonly accountDeletion: OnlineAccountDeletion;
  /** The flow of the account-wide erasure of the shared replays. */
  readonly accountErasure: OnlineReplayErasure;
  /** The flow of the erasure of the shared replays of the guest seat. */
  readonly guestErasure: OnlineReplayErasure;
  /** Confirms the ordinary account deletion. */
  readonly onDeleteAccount: () => void;
  /** Confirms the account-wide erasure of the shared replays. */
  readonly onEraseAccount: () => void;
  /** Confirms the erasure of the shared replays of the guest seat. */
  readonly onEraseGuest: () => void;
}) {
  return <>
    <div className="button-row">
      {onlineAccountDeletionVisible(accountSignedIn) && <IconButton icon="account" label={onlineAccountDeletionLabel()} disabled={busy} onClick={() => accountDeletion.open()} />}
      {onlineAccountReplayRemovalVisible(accountSignedIn) && <IconButton icon="close" label={onlineAccountReplayRemovalLabel()} disabled={busy} onClick={() => accountErasure.open()} />}
      <IconButton icon="close" label={onlineGuestReplayRemovalLabel()} disabled={busy || !guestSeatAvailable} onClick={() => guestErasure.open()} />
    </div>
    {onlineAccountDeletionVisible(accountSignedIn) && <p>{onlineAccountDeletionNote()}</p>}
    <p>{onlineReplayErasureNote()}</p>
    {accountDeletion.step === 'asking' && <OnlineAccountDeletionPanel
      busy={busy}
      onConfirm={onDeleteAccount}
      onCancel={() => accountDeletion.cancel()}
    />}
    {accountErasure.step === 'asking' && <OnlineReplayErasurePanel
      scope="account"
      busy={busy}
      onConfirm={onEraseAccount}
      onCancel={() => accountErasure.cancel()}
    />}
    {guestErasure.step === 'asking' && <OnlineReplayErasurePanel
      scope="guest"
      busy={busy}
      onConfirm={onEraseGuest}
      onCancel={() => guestErasure.cancel()}
    />}
  </>;
}

/**
 * The offers of this browser that the opponent has not answered yet.
 *
 * The panel names the offer and the consent it still needs, so the owner
 * never reads an open offer as a result.
 */
export function OnlineOwnOfferStatus({
  view,
  offers,
}: {
  readonly view: OnlineMatchView;
  readonly offers: readonly OnlineOfferView[];
}) {
  if (offers.length === 0) return null;
  return <div className="online-offers" role="status" aria-label="Your offers">
    {offers.map(offer => <p key={offer.offerId}>{onlineOwnOfferNote(view, offer)}</p>)}
  </div>;
}

/**
 * The offers of the opponent that the owner may answer.
 *
 * Every offer has an explicit acceptance. The ignore action is local: the
 * service keeps the offer open, so ignoring one only stops the browser from
 * asking about it again.
 */
export function OnlineOfferPanel({
  view,
  offers,
  busy,
  onAccept,
  onIgnore,
}: {
  readonly view: OnlineMatchView;
  readonly offers: readonly OnlineOfferView[];
  readonly busy: boolean;
  readonly onAccept: (offer: OnlineOfferView) => void;
  readonly onIgnore: (offer: OnlineOfferView) => void;
}) {
  if (offers.length === 0) return null;
  return <div className="online-offers" role="group" aria-label="Offers of the opponent">
    {offers.map(offer => <div key={offer.offerId} className="online-offer">
      <p>{onlineIncomingOfferNote(view, offer)}</p>
      <div className="button-row">
        <IconButton
          icon="check"
          label={offer.kind === 'draw' ? 'Accept draw offer' : 'Accept takeback offer'}
          variant="default"
          disabled={busy}
          onClick={() => onAccept(offer)}
        />
        <IconButton icon="close" label="Ignore offer" disabled={busy} onClick={() => onIgnore(offer)} />
      </div>
    </div>)}
  </div>;
}

/**
 * The recovery actions of an offline opponent.
 *
 * The claim appears only while the service published it, and the note names
 * the state the service published. The browser never infers a win from its
 * own clock, and keeping the wait never concedes a result.
 */
export function OnlineRecoveryPanel({
  presence,
  busy,
  onClaim,
  onKeepWaiting,
}: {
  readonly presence: OnlinePresenceView | null;
  readonly busy: boolean;
  readonly onClaim: () => void;
  readonly onKeepWaiting: () => void;
}) {
  const recovery = onlineRecoveryState(presence);
  if (recovery.note === '') return null;
  return <div className="online-recovery" role="group" aria-label="Opponent offline">
    <p role="status">{recovery.note}</p>
    <div className="button-row">
      {recovery.claimAllowed && <IconButton icon="check" label="Claim win" variant="default" disabled={busy} onClick={onClaim} />}
      {recovery.keepWaitingAllowed && <IconButton icon="play" label="Keep waiting" disabled={busy} onClick={onKeepWaiting} />}
    </div>
  </div>;
}

/**
 * The state of a rematch offer, as the owner sees it.
 *
 * The proposer waits for the opponent, and the opponent may accept the offer.
 * An offer that expired is named as expired, so the owner never looks at a
 * control that the service would refuse.
 */
function rematchStatusText(rematch: FriendRematch, now: number): string {
  if (rematch.status === 'accepted') return 'The rematch was accepted.';
  if (rematchExpired(rematch, now)) return 'The rematch offer expired.';
  if (rematch.proposedByViewer) return 'Rematch offered. Waiting for your opponent.';
  return `${rematch.proposerLabel} wants a rematch.`;
}

/** Whether a pending offer is past its deadline. An accepted offer never expires. */
function rematchExpired(rematch: FriendRematch, now: number): boolean {
  if (rematch.status === 'accepted') return false;
  const deadline = Date.parse(rematch.expiresAt);
  return !Number.isNaN(deadline) && deadline <= now;
}

/**
 * The published games of a public profile history (KHA-78).
 *
 * The service publishes the completed games of a profile, and the screen
 * shows them: the record of the profile and every game with its public
 * opponent, its kind, its outcome and the day it finished. A game opens in
 * the review inside the app.
 *
 * An abort is named as an abort and it is never scored, because an abort is
 * published without a scored result.
 *
 * The panel shows the public projection only. It names no field of the
 * service answer that the owner does not read, and it leaks no private
 * identity of a participant.
 */
export function OnlinePublicHistory({ history, onReview, opening = null }: {
  readonly history: OnlineProfileHistory;
  readonly onReview?: (game: OnlineHistoryEntry) => void;
  readonly opening?: string | null;
}) {
  return <>
    <ProfileStats totals={history.totals} />
    {history.games.length === 0
      ? <p className="online-muted">No finished games yet.</p>
      : <ProfileGameList games={history.games} label="Public game history" opening={opening} {...(onReview ? { onReview } : {})} />}
  </>;
}

/**
 * The online workspace screen.
 *
 * The screen owns no service state. It renders the composition and asks it to
 * act.
 */
export function OnlineWorkspace({ composition, onClose, onOpenProfile, accountUser, profileClient = null, onSignIn, onConfigureAgent, agentLabel, initialTab, checkAgent,
  agentService, agentConnectionStore, agentNamespace, onAgentConnected }: OnlineWorkspaceProps) {
  const boardPanel = useRef<HTMLDivElement>(null);
  const screen = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<OnlineTab>(initialTab ?? 'games');
  const [recap, setRecap] = useState<{ readonly input: RecapInput; readonly owner: string | null; readonly generation: number } | null>(null);
  const [clockIndex, setClockIndex] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  // The review cursor follows the live position. It only holds an earlier
  // position while the owner looks at one: a new accepted move does not throw
  // the owner back to the live end.
  const [review, setReview] = useState<{ count: number; ply: number } | null>(null);
  const [promotion, setPromotion] = useState<{ from: string; to: string } | null>(null);
  const [confirm, setConfirm] = useState<OnlineConfirmAction | null>(null);
  const [message, setMessageText] = useState('');
  /**
   * The failure of the last action, as the owner sees it.
   *
   * A failure is shown on the screen, not only announced. The owner of a
   * failed action has to read what failed and what to do about it, so the
   * failure carries the actionable message of the browser or of the service.
   */
  const [failure, setFailure] = useState('');

  const [busy, setBusy] = useState(false);
  /**
   * The presence of the focused match, as the service published it.
   *
   * The claim and the keep waiting actions exist only while the service
   * allows them, so the panel reads this state and never the local clock.
   */
  const [presence, setPresence] = useState<OnlinePresenceView | null>(null);
  /**
   * The offers of the opponent that the owner ignored.
   *
   * The service keeps such an offer open, so ignoring one only stops the
   * browser from asking about it again.
   */
  const [ignoredOffers, setIgnoredOffers] = useState<readonly string[]>([]);
  const [revision, setRevision] = useState(0);
  const [shownMatchId, setShownMatchId] = useState<string | null>(null);
  const [invitation, setInvitation] = useState<FriendInvitation | null>(null);
  const [invitationLink, setInvitationLink] = useState('');
  const [invitationCode, setInvitationCode] = useState('');
  // The setup of the invitation this browser creates. The kind decides between
  // a shareable link and a named challenge, the seat is the color of the
  // inviter, the control is the seat of the inviter and the position is the
  // custom board of the game.
  const [friendKind, setFriendKind] = useState<'link' | 'challenge'>('link');
  const [friendSeat, setFriendSeat] = useState<Seat>('white');
  const [friendControl, setFriendControl] = useState<'human' | 'agent'>('human');
  const [friendRecipient, setFriendRecipient] = useState('');
  const [friendFen, setFriendFen] = useState('');
  const [connectAgentOpen, setConnectAgentOpen] = useState(false);
  // The seat of the browser that accepts an invitation. The acceptor chooses
  // it before the acceptance, so the seat of the created match keeps it.
  const [joinControl, setJoinControl] = useState<'human' | 'agent'>('human');
  /**
   * The revision of the ordinary account deletion.
   *
   * The flow owns the step of the deletion, so the screen only needs to know
   * that the step moved.
   */
  const [, setAccountDeletionRevision] = useState(0);
  /**
   * The ordinary account deletion of the profile panel.
   *
   * The flow owns the confirmation, so the request leaves the browser only
   * after the owner confirmed it. The flow never reaches the explicit removal
   * of the shared replays.
   */
  const accountDeletion = useMemo(() => createOnlineAccountDeletion({
    privacy: composition.privacy,
    onChange: () => setAccountDeletionRevision(value => value + 1),
  }), [composition]);
  /**
   * The revisions of the two explicit erasures.
   *
   * The flows own their steps, so the screen only needs to know that a step
   * moved.
   */
  const [, setAccountErasureRevision] = useState(0);
  const [, setGuestErasureRevision] = useState(0);
  /**
   * The account-wide erasure of the shared replays.
   *
   * The flow owns the confirmation, so the request leaves the browser only
   * after the owner confirmed it. The scope is the whole account, and the
   * flow never acts for a single seat.
   */
  const accountErasure = useMemo(() => createOnlineReplayErasure({
    scope: 'account',
    privacy: composition.privacy,
    onChange: () => setAccountErasureRevision(value => value + 1),
  }), [composition]);
  // A published invitation link opens the online screen with the exact
  // invitation of the link. The composition publishes it, and the address
  // carries it too.
  const [addressInvitation] = useState(() => {
    if (typeof window === 'undefined') return null;
    const linked = new URLSearchParams(window.location.search).get('invite');
    if (linked) return linked;
    const segments = window.location.pathname.split('/').filter(Boolean);
    const index = segments.indexOf('invite');
    return index >= 0 ? segments[index + 1] ?? null : null;
  });
  const linkedInvitation = composition.pendingInvitation ?? addressInvitation;
  /**
   * The preview of the invitation a link opened, by identity.
   *
   * The link is read once per identity and kept apart from the state the
   * screen resets on a new request context: accepting the invitation focuses
   * the new match, and that must neither drop the preview nor read the link
   * again and send the player back to the setup.
   */
  const linkedPreviewKey = linkedInvitation === null ? null
    : JSON.stringify([composition.identityKey, composition.identityGeneration, linkedInvitation]);
  const [linkedPreview, setLinkedPreview] = useState<{ readonly key: string; readonly invitation: FriendInvitation | null } | null>(null);
  /**
   * The last match start the screen followed.
   *
   * The composition counts every match it starts for this browser: an
   * accepted invitation, an invitation of the owner that a friend accepted,
   * a queue pairing and a rematch. A start after the screen opened brings the
   * owner to the board.
   */
  const startedSerial = composition.startedMatch?.serial ?? 0;
  const [followedStart, setFollowedStart] = useState(startedSerial);
  /** The match the screen last showed, and whether it was finished then. */
  const seenResult = useRef<{ readonly matchId: string; readonly finished: boolean } | null>(null);
  /** The move this browser sent and has not seen in the canonical state yet. */
  const [awaitingEcho, setAwaitingEcho] = useState<{ readonly matchId: string; readonly version: number } | null>(null);
  const [rematchOffer, setRematchOffer] = useState<{ matchId: string; offer: FriendRematch } | null>(null);

  /**
   * Reports a status of the screen to the owner.
   *
   * The status is announced to a screen reader. A status also closes the
   * visible failure, so a recovered action never leaves an error behind.
   */
  function setMessage(text: string): void {
    setFailure('');
    setMessageText(text);
  }

  /**
   * Reports a failed action to the owner.
   *
   * The failure is shown and announced: the owner has to see that the action
   * failed and what to do about it. The polite status stays empty, so the
   * failure is announced once.
   */
  function reportFailure(text: string): void {
    setFailure(text);
    setMessageText('');
  }

  /**
   * The surfaces of the screen that show the outcome of a takeover.
   *
   * A proved takeover is a status of the screen. A refused takeover and an
   * unknown takeover are visible failures, so a sighted owner sees that the
   * control of the seat did not change.
   */
  const takeoverSurfaces: OnlineTakeoverSurfaces = {
    status: setMessage,
    failure: reportFailure,
  };

  /**
   * The surfaces of the screen that show the outcome of a hand-back.
   *
   * A proved hand-back is a status of the screen. A refused hand-back and an
   * unknown hand-back are visible failures, so a sighted owner sees that the
   * seat does not play the agent.
   */
  const handoffSurfaces: OnlineAgentHandoffSurfaces = {
    status: setMessage,
    failure: reportFailure,
  };

  useEffect(() => composition.subscribe(() => setRevision(value => value + 1)), [composition]);
  const games = composition.workspace.games;
  const focusedId = composition.workspace.focusedMatchId ?? games[0]?.matchId ?? null;
  const requestContext = screenRequestContext(composition, addressInvitation);
  // Each committed screen context has its own owner. Old handlers retain the
  // old owner, so they cannot finish or publish into a newer operation.
  const requestOwner = useMemo(() => createRequestOwner({
    context: requestContext,
    onPendingChange: setBusy,
    isContextCurrent: () => screenRequestContext(composition, addressInvitation) === requestContext,
  }), [composition, addressInvitation, requestContext]);
  const [shownRequestOwner, setShownRequestOwner] = useState(requestOwner);
  if (shownRequestOwner !== requestOwner) {
    setShownRequestOwner(requestOwner);
    setBusy(false);
    setInvitation(null);
    setInvitationLink('');
    setRematchOffer(null);
    setMessage('');
  }
  useLayoutEffect(() => {
    requestOwner.revive();
    return () => { requestOwner.invalidate(); };
  }, [requestOwner]);
  useEffect(() => {
    if (!linkedInvitation || linkedPreviewKey === null) return;
    let cancelled = false;
    composition.friends.preview(linkedInvitation).then(preview => {
      if (cancelled) return;
      setInvitationCode(linkedInvitation);
      setLinkedPreview({ key: linkedPreviewKey, invitation: preview });
      // An open invitation is the next thing to answer, or, when it is this
      // browser's own, to send. A used one leaves the screen where it is.
      if (preview.status === 'open') setTab('new');
    }, (error: unknown) => {
      if (cancelled) return;
      setInvitationCode(linkedInvitation);
      setLinkedPreview({ key: linkedPreviewKey, invitation: null });
      reportFailure(error instanceof Error ? error.message : 'The invitation could not be read.');
    });
    return () => { cancelled = true; };
  }, [composition, linkedInvitation, linkedPreviewKey]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  /**
   * Reads the invitations of the current identity again.
   *
   * The screen is mounted again after a reload and after a navigation, and the
   * invitations of the owner are durable: the owner token and the list of the
   * invitations stay on the device. The read therefore finds the pending
   * invitation of the owner again, so it can be cancelled there.
   *
   * The read belongs to the identity: it uses the owner token of the identity
   * scoped record, and another identity never sees the invitation of the
   * first one.
   */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    void composition.refreshOwnedInvitations();
    const onFocus = (): void => { void composition.refreshOwnedInvitations(); };
    window.addEventListener('focus', onFocus);
    return () => { window.removeEventListener('focus', onFocus); };
  }, [composition, composition.identityKey]);
  // A new match resets the review cursor. The state is adjusted while
  // rendering, so no effect ever sets state after a paint.
  if (focusedId !== shownMatchId) {
    setShownMatchId(focusedId);
    setReview(null);
    setPromotion(null);
    setConfirm(null);
    // The offers of the previous match do not belong to the new one.
    setIgnoredOffers([]);
  }
  // A match that started after the screen opened brings the owner to its
  // board, wherever the owner was: the friend accepted the invitation, the
  // queue paired the entry, or the rematch was accepted.
  if (startedSerial !== followedStart) {
    setFollowedStart(startedSerial);
    setTab('games');
    // A pairing of the queue names the opponent it found.
    const paired = composition.queueState.assignment;
    setMessage(paired && paired.matchId === composition.startedMatch?.matchId
      ? `Matched. Your game against ${paired.opponentLabel} started.`
      : 'Your game started.');
  }
  // Each visit of the profile reads the history again, so a game that ended
  // since the last visit is listed.
  const [profileVisit, setProfileVisit] = useState({ tab, count: 0 });
  if (profileVisit.tab !== tab) {
    setProfileVisit({ tab, count: profileVisit.count + (tab === 'profile' ? 1 : 0) });
  }

  const focused = focusedId === null ? null : composition.workspace.state(focusedId);
  const view = focused?.snapshot ?? null;
  const queue = composition.queueState;
  /**
   * The failure of the queue, as the owner sees it.
   *
   * A blocked entry is a failure of the screen, so its reason is shown as an
   * error and not only as a status of the entry.
   */
  const queueFailure = queue.phase === 'agent-failed' ? queue.detail : '';
  const seat: Seat | null = view?.yourSeat ?? null;
  /**
   * The rematch offer of the focused match, and the action it offers.
   *
   * The service publishes an offer only while it can still be accepted, and
   * the service tells the owner whether the owner proposed the offer. The
   * proposal is already the consent of the proposer, so the acceptance
   * control belongs to the opponent of the proposer alone.
   */
  const rematch = rematchOffer !== null && rematchOffer.matchId === focusedId ? rematchOffer.offer : null;
  const rematchChoice = rematch === null ? 'none' : rematchAction(rematch, { now });
  /**
   * The erasure of the shared replays of the guest seat of this browser.
   *
   * The flow owns the confirmation, so the request leaves the browser only
   * after the owner confirmed it. The seat is read when the owner confirms,
   * so the erasure acts for the seat of the focused match. The scope stays on
   * the guest path, and it never names an account.
   */
  const guestErasure = useMemo(() => createOnlineReplayErasure({
    scope: 'guest',
    privacy: composition.privacy,
    onChange: () => setGuestErasureRevision(value => value + 1),
  }), [composition]);
  const reading: OnlineClockReading = view
    ? onlineClockReading(view.clock, now)
    : { whiteMs: 0, blackMs: 0, activeSeat: null, expired: false, replyDeadlineAt: null, replySeat: null };
  const appliedMoves = view ? onlineAppliedMoves(view) : [];
  const moveCount = appliedMoves.length;
  // A cursor that held an earlier position keeps it while new moves arrive.
  // A cursor that was at the live end follows the live end.
  // The cursor is clamped to the moves the canonical state carries, so a
  // takeback never leaves the cursor behind the live position.
  const ply = review !== null && review.ply < review.count
    ? Math.min(review.ply, moveCount)
    : moveCount;
  const position = view ? parsePosition(onlinePositionFen(view, Math.min(ply, appliedMoves.length))) : null;
  // The turn belongs to the seat the canonical position and the opening
  // reply name. The main clock is never the authority for the turn.
  const sideToMove = view ? onlineSideToMove(view) : null;
  // A reviewed position is not the live game. The board refuses a move while
  // the owner looks at an earlier position.
  const reviewing = view !== null && ply !== moveCount;
  const rows = view ? onlineSeatRows(view, seat) : [];
  // A signed-in seat's public label is the username its owner chose, so the
  // public profile — name and avatar — is one unauthenticated lookup away.
  const lookupClient = useMemo(() => createProfileClient({ baseUrl: composition.baseUrl }), [composition.baseUrl]);
  const seatProfiles = useSeatProfiles(profileLookupLabels(rows), lookupClient);
  // The trays follow the reviewed position, so stepping back steps the
  // captures back too.
  const captures = view && position
    ? capturedSummary(view.startingFen, position, appliedMoves.slice(0, ply))
    : null;
  const shownMove = ply > 0 ? appliedMoves[ply - 1] ?? null : null;
  const lastMove = shownMove ? { from: shownMove.from, to: shownMove.to } : null;
  const result = view?.result ?? null;
  const resultAnnouncement = view && result ? onlineResultAnnouncement(result, view.yourSeat) : null;
  const myTurn = view !== null && seat !== null && view.status === 'active' && sideToMove === seat && !reviewing;
  const echoPending = awaitingEcho !== null && view !== null && awaitingEcho.matchId === view.matchId && view.version <= awaitingEcho.version;
  const agentRunner = view && seat ? composition.agentRunnerState(view.matchId, seat) : null;
  // The runner offers its decisions in the phases the interface renders them
  // in, so the owner sees every decision the runner offers.
  const agentDecisionText = agentRunner ? agentDecisionNote(agentRunner.phase) : null;
  // The control the service published for the seat of the owner.
  const ownSeatControl: SeatControl | null = view !== null && seat !== null
    ? view.seats.find(candidate => candidate.seat === seat)?.control ?? null
    : null;
  // The browser only plays the agent of the owner when the owner chose the
  // private selection of this seat. Without that choice the seat waits.
  const ownSeatIsAgent = ownSeatControl !== null && ownSeatControl.kind === 'agent';
  // The binding of the seat is published by its private identity, so the
  // display asks for the public label of that binding.
  const boundAgentLabel = view && seat ? composition.agentBindingLabelFor(view.matchId, seat) : null;
  /**
   * True when this browser plays the seat of the owner with its own agent.
   *
   * The browser holds the private selection of the seat, so it owns the
   * runner of the seat, the lease of the seat and the private binding of the
   * seat. The takeover of such a seat goes through the decision of the
   * composition, because only that decision ends them.
   */
  const ownSeatRunsAgent = onlineSeatRunsAgent(ownSeatControl, boundAgentLabel !== null);
  // The own agent of the owner. The composition publishes it, so a browser
  // without a connected model offers the human seat only and never claims an
  // agent it cannot run.
  const ownAgent = composition.agent;
  const ownAgentLabel = ownAgent?.label ?? agentLabel ?? null;
  const status = view
    ? (focused && focused.status !== 'live'
      ? onlineConnectionText(focused.status)
      : reviewing ? `Move ${ply} of ${moveCount}`
        : resultAnnouncement ? resultAnnouncement.headline
          : echoPending ? 'Sending your move…'
            : myTurn ? 'Your move'
              : onlineStatusText(view, reading))
    : '';
  // The offers of the focused match, as the canonical view publishes them.
  const incomingOffers = view ? onlineIncomingOffers(view, seat, ignoredOffers) : [];
  const ownOffers = view ? onlineOwnOffers(view, seat) : [];
  // The exact target of a takeback offer of this browser. The service needs
  // the version of the position the takeback restores.
  const takebackTarget = view ? onlineTakebackTarget(view) : null;
  const takebackAllowed = view !== null && onlineTakebackAllowed(view);
  // The presence of the focused match. A presence of another match never
  // reaches the panel of this one.
  const publishedPresence = presence !== null && presence.matchId === focusedId ? presence : null;
  /**
   * The invitations of the current identity.
   *
   * The composition publishes them with the state the service gave them, so a
   * pending invitation of the owner survives a reload and a navigation.
   */
  const ownedInvitations = composition.ownedInvitations;
  /**
   * The invitation the cancel action of the setup names.
   *
   * The invitation the owner is looking at is preferred, and a recovered
   * invitation is the next one. The action names an invitation of this
   * identity only.
   */
  /**
   * The open invitation of another player the screen offers to accept.
   *
   * An invitation the owner previewed by its code comes first; the one a
   * link opened is the next.
   */
  const linkedInvitationView = linkedPreview !== null && linkedPreview.key === linkedPreviewKey ? linkedPreview.invitation : null;
  const invitedTo = invitation !== null && !composition.ownsInvitation(invitation.invitationId)
    ? invitation
    : linkedInvitationView !== null && !composition.ownsInvitation(linkedInvitationView.invitationId) ? linkedInvitationView : null;
  const linkedInvite = invitedTo !== null && invitedTo === linkedInvitationView && invitedTo.status === 'open';
  // The link this browser opened is its own invitation: it is sent, not
  // accepted.
  const linkedOwn = linkedInvitationView !== null && linkedInvitationView.status === 'open'
    && composition.ownsInvitation(linkedInvitationView.invitationId);
  const cancelTargetId = ownedInvitationCancelTarget(
    invitation,
    ownedInvitations,
    id => composition.ownsInvitation(id),
  );

  /**
   * Reads the presence of the focused match.
   *
   * The offline minute runs while the match version stays the same, so the
   * read is repeated while the owner waits. The claim is offered only while
   * the service publishes it, and the browser never infers it from its own
   * clock.
   */
  useEffect(() => {
    if (!focusedId || !seat) return;
    let cancelled = false;
    const read = async (): Promise<void> => {
      const client = composition.presenceClient(focusedId, seat);
      if (!client) return;
      try {
        const published = await client.view();
        if (cancelled) return;
        setPresence(published);
      } catch {
        if (cancelled) return;
        // The service did not answer. The screen offers no claim it cannot
        // prove, so the state falls back to nothing.
        setPresence(null);
      }
    };
    void read();
    const timer = window.setInterval(() => { void read(); }, PRESENCE_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [composition, focusedId, seat, view?.version]);

  /**
   * Reads the match again when the accepted move does not come back.
   *
   * The service accepted the move, so the canonical state has it. When the
   * update stream has not delivered it shortly after, the subscription is
   * woken so the board never waits on a stalled stream.
   */
  const echoMatch = echoPending ? awaitingEcho?.matchId ?? null : null;
  useEffect(() => {
    if (echoMatch === null) return;
    const timer = window.setTimeout(() => composition.workspace.wake(echoMatch), 1_500);
    return () => window.clearTimeout(timer);
  }, [composition, echoMatch, view?.version]);

  /**
   * Reads the rematch offer of a finished match while the owner looks at it.
   *
   * The opponent may offer a rematch at any moment after the end, so the
   * screen asks the service again every few seconds instead of asking the
   * owner to check by hand.
   */
  // A game against the browser engine has no rematch, so it is never asked.
  const finishedMatch = view !== null && view.result !== null && view.yourSeat !== null
    && view.seats.every(seat => seat.control.kind !== 'engine') ? view.matchId : null;
  useEffect(() => {
    if (finishedMatch === null || tab !== 'games') return;
    let cancelled = false;
    let failures = 0;
    const read = async (): Promise<void> => {
      try {
        const offer = await composition.friends.pendingRematch(finishedMatch);
        if (cancelled) return;
        failures = 0;
        setRematchOffer(current => {
          if (offer) return { matchId: finishedMatch, offer };
          // Our own offer stays shown while it can still be taken; once it expires, Rematch comes back.
          return current !== null && current.matchId === finishedMatch && current.offer.proposedByViewer
            && !rematchExpired(current.offer, Date.now()) ? current : null;
        });
      } catch {
        // A queue or engine game has no rematch. A match that keeps refusing
        // the read stops being asked.
        failures += 1;
        if (failures >= 3) window.clearInterval(timer);
      }
    };
    const timer = window.setInterval(() => { void read(); }, REMATCH_REFRESH_MS);
    void read();
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [composition, finishedMatch, tab]);

  // A result that arrives while the owner watches the match is heard as well
  // as seen. Opening a game that ended earlier stays quiet.
  useEffect(() => {
    if (!view) return;
    const previous = seenResult.current;
    const finished = view.result !== null;
    seenResult.current = { matchId: view.matchId, finished };
    if (!finished || view.yourSeat === null || previous?.matchId !== view.matchId || previous.finished || view.result === null) return;
    const tone = onlineResultAnnouncement(view.result, view.yourSeat).tone;
    playResultSound(tone === 'win' ? 'win' : tone === 'loss' ? 'loss' : 'draw');
  }, [view]);

  // A new section or a newly focused game starts at the top of the screen,
  // so the board is never left below the fold.
  useEffect(() => {
    const overlay = screen.current?.closest('.online-overlay');
    if (overlay instanceof HTMLElement && typeof overlay.scrollTo === 'function') overlay.scrollTo({ top: 0 });
  }, [tab, focusedId]);

  // The arrow keys, Home and End step through the moves of the board, like
  // the offline game. A key typed into a field keeps its own meaning.
  useEffect(() => {
    if (tab !== 'games' || !view) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      const next = event.key === 'ArrowLeft' ? ply - 1 : event.key === 'ArrowRight' ? ply + 1
        : event.key === 'Home' ? 0 : event.key === 'End' ? moveCount : null;
      if (next === null) return;
      event.preventDefault();
      setReview({ count: moveCount, ply: Math.max(0, Math.min(moveCount, next)) });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, view, ply, moveCount]);

  function openGame(matchId: string): void {
    composition.workspace.focus(matchId);
    setTab('games');
  }

  async function submitMove(move: Omit<CoordinateMove, 'promotion'>): Promise<boolean> {
    if (!view || !focusedId || !position) return false;
    const candidates = legalMoves(position).filter(candidate => candidate.from === move.from && candidate.to === move.to);
    if (candidates.length === 0) {
      reportFailure('Illegal move.');
      return false;
    }
    if (candidates.some(candidate => candidate.promotion)) {
      setPromotion({ from: move.from, to: move.to });
      return false;
    }
    const client = composition.commandClient(focusedId, seat ?? 'white');
    if (!client) {
      reportFailure('The seat is not authorized.');
      return false;
    }
    const key = requestOwner.begin();
    if (!key) return false;
    try {
      client.setVersion(view.version);
      client.setControlEpoch(view.controlEpoch);
      await client.move(`${move.from}${move.to}`);
      if (!requestOwner.isCurrent(key)) return false;
      setAwaitingEcho({ matchId: view.matchId, version: view.version });
      setMessage('Move sent.');
      return true;
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return false;
      reportFailure(error instanceof Error ? error.message : 'The move was refused.');
      return false;
    } finally {
      requestOwner.finish(key);
    }
  }

  async function choosePromotion(piece: Promotion): Promise<void> {
    if (!promotion || !focusedId || !view) return;
    const client = composition.commandClient(focusedId, seat ?? 'white');
    setPromotion(null);
    if (!client) return;
    const key = requestOwner.begin();
    if (!key) return;
    try {
      client.setVersion(view.version);
      client.setControlEpoch(view.controlEpoch);
      await client.move(`${promotion.from}${promotion.to}${piece}`);
      if (!requestOwner.isCurrent(key)) return;
      setAwaitingEcho({ matchId: view.matchId, version: view.version });
      setMessage('Move sent.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The move was refused.');
    } finally {
      requestOwner.finish(key);
    }
  }

  async function sendAction(action: 'draw' | 'resign' | 'takeback'): Promise<void> {
    if (!focusedId || !view) return;
    const client = composition.commandClient(focusedId, seat ?? 'white');
    if (!client) {
      reportFailure('The seat is not authorized.');
      return;
    }
    if (action === 'takeback' && takebackTarget === null) {
      reportFailure('The match has no move to take back.');
      return;
    }
    const key = requestOwner.begin();
    if (!key) return;
    try {
      client.setVersion(view.version);
      client.setControlEpoch(view.controlEpoch);
      if (action === 'draw') await offerOnlineDraw(client);
      else if (action === 'resign') await client.resign();
      else await offerOnlineTakeback(client, takebackTarget?.targetVersion ?? 0);
      if (!requestOwner.isCurrent(key)) return;
      setMessage(action === 'draw' ? 'Draw offered.' : action === 'resign' ? 'Resigned.' : 'Takeback offered.');
      setConfirm(null);
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The action was refused.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Hands the seat of the owner to its agent.
   *
   * The hand-back goes through the decision of the composition: it asks the
   * service for the control change, keeps the private selection of the owner
   * and replaces the runner of the seat, so the seat never waits for the
   * deadline of its turn with a runner that gave up.
   *
   * The browser sends one command, never two. The outcome is explicit: the
   * screen never claims a seat the agent does not play, and a hand-back that
   * did not happen is shown as a visible failure with the reason it did not
   * happen.
   */
  async function handOverSeatToAgent(): Promise<void> {
    if (!focusedId || !seat) return;
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const outcome = await handSeatToAgent(
        { matchId: focusedId, seat },
        onlineAgentHandoffPort(composition),
      );
      if (!requestOwner.isCurrent(key)) return;
      reportOnlineAgentHandoff(handoffSurfaces, onlineAgentHandoffFeedback(outcome));
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      // The hand-back threw, so it did not happen. It is a visible failure as
      // well, and the message of the browser is kept.
      reportOnlineAgentHandoff(handoffSurfaces, {
        kind: 'failure',
        detail: error instanceof Error ? error.message : 'The hand-back was refused.',
      });
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Takes the seat of the owner over.
   *
   * A seat the browser plays with its own agent goes through the decision of
   * the composition: it stops the runner, releases the lease of the seat and
   * drops the private binding of the seat, so nothing of the agent stays
   * alive after the service changed the control. A human seat and a seat of
   * the browser engine keep the direct control change of the service: they
   * have no runner of this browser.
   *
   * The browser sends one command, never two. The outcome is explicit: the
   * screen never claims a takeover it cannot prove, and a takeover that did
   * not happen is shown as a visible failure instead of a status only a
   * screen reader reads.
   */
  async function takeOverSeat(): Promise<void> {
    if (!focusedId || !view || !seat) return;
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const outcome = await takeOverOnlineSeat({
        matchId: focusedId,
        seat,
        control: ownSeatControl,
        version: view.version,
        controlEpoch: view.controlEpoch,
        browserRunsAgent: ownSeatRunsAgent,
      }, onlineTakeoverPort(composition));
      if (!requestOwner.isCurrent(key)) return;
      // A refused takeover and an unknown takeover are visible failures: the
      // owner has to see that the control of the seat did not change.
      reportOnlineTakeover(takeoverSurfaces, onlineTakeoverFeedback(outcome));
      setConfirm(null);
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      // The takeover threw, so it did not happen. It is a visible failure as
      // well, and the message of the browser is kept.
      reportOnlineTakeover(takeoverSurfaces, onlineTakeoverErrorFeedback(error));
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Answers an offer of the opponent.
   *
   * The acceptance is explicit: the browser sends the exact offer the service
   * published, and the service decides whether it is applied.
   */
  async function acceptOffer(offer: OnlineOfferView): Promise<void> {
    if (!focusedId || !view) return;
    const client = composition.commandClient(focusedId, seat ?? 'white');
    if (!client) {
      reportFailure('The seat is not authorized.');
      return;
    }
    const key = requestOwner.begin();
    if (!key) return;
    try {
      client.setVersion(view.version);
      client.setControlEpoch(view.controlEpoch);
      if (offer.kind === 'draw') await acceptOnlineDraw(client, offer.offerId);
      else await acceptOnlineTakeback(client, offer.offerId);
      if (!requestOwner.isCurrent(key)) return;
      setMessage(offer.kind === 'draw' ? 'Draw accepted.' : 'Takeback accepted.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The offer was refused.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Claims the win after the opponent stayed offline.
   *
   * The claim belongs to the service: the browser sends the claim the service
   * offered and reports the outcome the service answered.
   */
  async function claimWin(): Promise<void> {
    if (!focusedId || !view || !seat) return;
    const client = composition.presenceClient(focusedId, seat);
    if (!client) {
      reportFailure('The seat is not authorized.');
      return;
    }
    const key = requestOwner.begin();
    if (!key) return;
    try {
      await claimOnlineWin(client, { expectedVersion: view.version, controlEpoch: view.controlEpoch });
      if (!requestOwner.isCurrent(key)) return;
      setMessage('The win was claimed.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The claim was refused.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Records that the owner keeps waiting for the offline opponent.
   *
   * The choice never concedes a result. It only tells the service that the
   * owner waits.
   */
  async function keepWaiting(): Promise<void> {
    if (!focusedId || !view || !seat) return;
    const client = composition.presenceClient(focusedId, seat);
    if (!client) {
      reportFailure('The seat is not authorized.');
      return;
    }
    const key = requestOwner.begin();
    if (!key) return;
    try {
      await keepOnlineWaiting(client);
      if (!requestOwner.isCurrent(key)) return;
      setMessage('You keep waiting.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The choice was refused.');
    } finally {
      requestOwner.finish(key);
    }
  }

  async function removeReplay(): Promise<void> {
    if (!focusedId || !view) return;
    // The owner-requested removal is a participant command of the match. The
    // service owns the removal; the browser never deletes anything itself.
    const client = composition.commandClient(focusedId, seat ?? 'white');
    if (!client) {
      reportFailure('The seat is not authorized.');
      return;
    }
    const key = requestOwner.begin();
    if (!key) return;
    try {
      client.setVersion(view.version);
      client.setControlEpoch(view.controlEpoch);
      await client.submit({ kind: 'remove_public_replay', reason: 'owner_request' });
      if (!requestOwner.isCurrent(key)) return;
      setMessage('Replay removed.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The replay was not removed.');
    } finally {
      requestOwner.finish(key);
    }
  }

  async function enterQueue(control: SeatControl, intent: 'reuse' | 'new' = 'reuse'): Promise<void> {
    // Queueing is a waiting destination, not a side effect hidden inside the
    // setup form. Move the owner to Games before the request starts so the
    // next screen explains what is happening and where the match will open.
    setTab('games');
    setMessage(control.kind === 'agent' ? 'Your agent is checking in. The queue will open the game here.' : 'You are in the queue. The game will open here when an opponent is found.');
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const choice = CLOCK_CHOICES[clockIndex] ?? CLOCK_CHOICES[1]!;
      // The failure of the attempt is the actionable message of the browser
      // or of the service, so the owner reads what to do about it.
      const failure = await enterOnlineQueue(
        composition,
        { control, timeControl: timeControl(choice.minutes, choice.increment) },
        intent,
      );
      if (!requestOwner.isCurrent(key)) return;
      if (failure !== null) reportFailure(failure);
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Creates an explicit new entry of the owner.
   *
   * The request goes through the helper of the explicit entries, so the
   * screen and the regression of the helper name the same seat and the same
   * new mode. The default entries of the owner keep the shared entry of the
   * browser, so this path never replaces the entry the owner waits with.
   */
  async function enterExplicitEntry(seat: 'human' | 'agent'): Promise<void> {
    setTab('games');
    setMessage('Your additional queue entry is being created. Track it here.');
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const choice = CLOCK_CHOICES[clockIndex] ?? CLOCK_CHOICES[1]!;
      const failure = await enterExplicitQueueEntry(
        composition,
        seat,
        ownAgentLabel,
        timeControl(choice.minutes, choice.increment),
      );
      if (!requestOwner.isCurrent(key)) return;
      if (failure !== null) reportFailure(failure);
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Applies an owner decision to the agent seat and reports its outcome.
   *
   * The outcome is explicit: the interface never claims a success it cannot
   * prove.
   */
  async function applyDecision(
    matchId: string,
    seat: Seat,
    decision: 'retry' | 'switch-model' | 'takeover',
    choice?: string,
  ): Promise<void> {
    if (busy) return;
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const outcome = await composition.agentDecision(matchId, seat, decision, choice);
      if (!requestOwner.isCurrent(key)) return;
      if (outcome.kind === 'accepted') {
        setMessage(decision === 'takeover' ? 'The seat is yours.' : `The seat plays ${outcome.publicModelLabel}.`);
      } else if (outcome.kind === 'refused') {
        reportFailure(outcome.detail);
      } else {
        reportFailure(outcome.detail);
      }
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The decision was not applied.');
    } finally {
      requestOwner.finish(key);
    }
  }

  function queueOption(option: 'retry' | 'play-yourself' | 'keep-searching' | 'cancel' | 'rejoin'): void {
    const key = requestOwner.begin();
    if (!key) return;
    void (async () => {
      try {
        if (option === 'retry') await composition.queue.retry();
        else if (option === 'play-yourself') await composition.queue.playYourself();
        else if (option === 'keep-searching') await composition.queue.keepSearching();
        else if (option === 'cancel') await composition.queue.cancel();
        else await composition.queue.rejoin();
      } catch (error) {
        if (!requestOwner.isCurrent(key)) return;
        reportFailure(error instanceof Error ? error.message : 'The queue action was refused.');
      } finally {
        requestOwner.finish(key);
      }
    })();
  }

  /**
   * Checks the own agent of a friend seat.
   *
   * The check runs in the browser, so the credential of the model never
   * reaches the service. A failed check blocks the seat: the owner is never
   * given a human seat instead of the model it chose.
   */
  async function checkOwnAgent(selection: ModelSelection): Promise<OnlineAgentCheck> {
    if (!checkAgent) return { ready: false, detail: 'The agent check is unavailable.' };
    return checkAgent(selection);
  }

  /**
   * Creates one friend invitation with the chosen setup.
   *
   * The inviter chooses the kind of the invitation, the color of its own
   * seat, the clock, the custom position and whether its own seat plays the
   * human or the own agent. The private selection of the agent is captured
   * before the service is asked, so the seat of the created match keeps the
   * model the owner chose.
   */
  async function createInvitation(): Promise<void> {
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const choice = CLOCK_CHOICES[clockIndex] ?? CLOCK_CHOICES[1]!;
      const setup = friendInvitationRequest({
        kind: friendKind,
        seat: friendSeat,
        control: friendControl,
        recipient: friendRecipient,
        startingFen: friendFen,
        timeControl: timeControl(choice.minutes, choice.increment),
        modelLabel: ownAgentLabel,
        accountSignedIn: composition.accountSignedIn,
      });
      if (!setup.ok) {
        reportFailure(setup.message);
        return;
      }
      // The private selection of the agent is captured before the service is
      // asked, so a model the owner picks later never replaces the agent of
      // the created match.
      const selection = friendControl === 'agent' ? ownAgent?.selection ?? null : null;
      if (friendControl === 'agent') {
        if (!selection) {
          reportFailure('Choose your agent first.');
          return;
        }
        const ready = await checkOwnAgent(selection);
        if (!requestOwner.isCurrent(key)) return;
        if (!ready.ready) {
          reportFailure(ready.detail || 'The agent is not ready.');
          return;
        }
        // The chosen public label is registered before the invitation exists,
        // so the service keeps the label the owner chose.
        await composition.registerAgentLabel();
        if (!requestOwner.isCurrent(key)) return;
      }
      const created = await composition.friends.create(setup.request);
      if (!requestOwner.isCurrent(key)) return;
      setInvitation(created.invitation);
      setInvitationLink(`${window.location.origin}/invite/${created.invitation.invitationId}`);
      // The inviter tracks its own invitation. When the invitee accepts, the
      // inviter claims the seat credential of the created match and follows
      // it, so it can play its own seat.
      composition.trackInvitation(created.invitation.invitationId, created.ownerToken, selection);
      // The invitation is published with the state the service gave it, so
      // it is listed with the other invitations of this identity.
      composition.publishOwnedInvitation(created.invitation);
      setMessage('Invitation created.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The invitation could not be created.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Cancels an invitation of this identity.
   *
   * The owner token of the invitation stays in the browser: the composition
   * sends it in the private header of the surface, so the service proves the
   * ownership itself. The record of the invitation is settled only when the
   * service confirms the cancellation.
   */
  async function cancelOwnedInvitation(invitationId: string): Promise<void> {
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const cancelled = await composition.cancelOwnedInvitation(invitationId);
      if (!requestOwner.isCurrent(key)) return;
      if (invitation?.invitationId === invitationId) setInvitation(cancelled);
      setMessage('Invitation cancelled.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The invitation could not be cancelled.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Cancels the invitation of this identity that the screen names.
   *
   * The invitation on the screen is preferred, and a recovered invitation is
   * the next one. The action never names an invitation of another identity.
   */
  async function cancelInvitation(): Promise<void> {
    if (!cancelTargetId) return;
    await cancelOwnedInvitation(cancelTargetId);
  }

  /**
   * Shows an invitation of this identity.
   *
   * The inviter reads the invitation again and finds its link, so it can
   * share it once more while it is still open.
   */
  function showOwnedInvitation(view: FriendInvitation): void {
    setInvitation(view);
    setInvitationCode(view.invitationId);
    setInvitationLink(`${window.location.origin}/invite/${view.invitationId}`);
  }

  /** Reads the preview of an invitation. */
  async function previewInvitation(): Promise<void> {
    const code = invitationCode.trim().split('/').filter(Boolean).pop() ?? '';
    if (code.length === 0) {
      reportFailure('Enter the invitation code.');
      return;
    }
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const preview = await composition.friends.preview(code);
      if (!requestOwner.isCurrent(key)) return;
      setInvitation(preview);
      setMessage('Invitation ready.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The invitation could not be read.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Accepts an invitation and shows the created match.
   *
   * The acceptor chooses the human seat or its own agent before the
   * acceptance, and the private selection of that agent is captured before
   * the service is asked, so the seat of the created match keeps it.
   */
  async function acceptInvitation(): Promise<void> {
    const target = invitedTo;
    if (!target) return;
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const selection = joinControl === 'agent' ? ownAgent?.selection ?? null : null;
      if (joinControl === 'agent') {
        if (!selection) {
          reportFailure('Choose your agent first.');
          return;
        }
        const ready = await checkOwnAgent(selection);
        if (!requestOwner.isCurrent(key)) return;
        if (!ready.ready) {
          reportFailure(ready.detail || 'The agent is not ready.');
          return;
        }
        await composition.registerAgentLabel();
        if (!requestOwner.isCurrent(key)) return;
      }
      const accepted = await composition.friends.accept(
        target.invitationId,
        selection ? { kind: 'agent', modelLabel: ownAgentLabel ?? 'Agent' } : { kind: 'human' },
      );
      if (!requestOwner.isCurrent(key)) return;
      if (accepted.guestCredential) {
        composition.registerGuestCredential(createGuestCredential({
          guestId: accepted.guestCredential.guestId,
          matchId: accepted.guestCredential.matchId,
          seat: accepted.guestCredential.seat,
          token: accepted.guestCredential.token,
        }), 'guest');
      }
      // The seat of the acceptor keeps the model the owner chose, so the
      // browser plays it with its own private selection.
      composition.attachAndFocus(accepted.match.matchId, accepted.seat, undefined, selection);
      // The invitation is used: neither the preview nor the link offers it
      // again.
      setInvitation(null);
      setLinkedPreview(null);
      setTab('games');
      setMessage('Match started.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The invitation could not be accepted.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /** Proposes a rematch of the focused match. */
  async function proposeRematch(): Promise<void> {
    if (!focusedId) return;
    const matchId = focusedId;
    const key = requestOwner.begin();
    if (!key) return;
    // The private selection of the agent is captured before the service is
    // asked, so the seat of the new match keeps the model of the owner.
    const selection = composition.agent?.selection ?? null;
    try {
      const rematch = await composition.friends.proposeRematch(matchId);
      if (!requestOwner.isCurrent(key)) return;
      // The proposer tracks the rematch: it claims the seat of the new match
      // after the opponent accepted it.
      composition.trackRematch(rematch.rematchId, matchId, selection);
      setRematchOffer({ matchId, offer: rematch });
      setMessage('Rematch offered.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The rematch could not be proposed.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /** Accepts a rematch offer and shows the created match. */
  async function acceptRematch(): Promise<void> {
    const offer = rematchOffer;
    if (!offer || offer.matchId !== focusedId) return;
    // The proposer cannot accept its own offer, and a dead offer is never
    // accepted. The service refuses both, so the screen does not ask for it.
    if (rematchAction(offer.offer, { now }) === 'none') return;
    const key = requestOwner.begin();
    if (!key) return;
    try {
      // The private selection of the agent is captured before the service is
      // asked, so the new seat keeps the model of the owner.
      const selection = composition.agent?.selection ?? null;
      const accepted = await composition.friends.acceptRematch(offer.offer.rematchId, { rotateCredential: true, matchId: offer.matchId });
      if (!requestOwner.isCurrent(key)) return;
      if (accepted.guestCredential) {
        composition.registerGuestCredential(createGuestCredential({
          guestId: accepted.guestCredential.guestId,
          matchId: accepted.guestCredential.matchId,
          seat: accepted.guestCredential.seat,
          token: accepted.guestCredential.token,
        }), 'guest');
      }
      composition.attachAndFocus(accepted.match.matchId, accepted.seat, undefined, selection);
      setRematchOffer(null);
      setMessage('Rematch accepted.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The rematch could not be accepted.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Deletes the online account of the owner.
   *
   * The request reaches the service only from the confirmed step of the
   * flow, so the confirmation of the panel is the only way to send it. The
   * shared replays stay: the account deletion is not the erasure of the
   * replays.
   */
  async function deleteOnlineAccount(): Promise<void> {
    const key = requestOwner.begin();
    if (!key) return;
    try {
      const report = await accountDeletion.confirm();
      if (!requestOwner.isCurrent(key)) return;
      const games = report.anonymizedMatches;
      setMessage(`The online account data was deleted. ${games} shared game${games === 1 ? '' : 's'} stay as Deleted player.`);
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The account data was not deleted.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Erases every shared replay of the signed-in account.
   *
   * The scope is the whole account, and the label says so. The removal of one
   * match is the participant command of that match. The panel offers this
   * action to a signed-in account only, so the request never reaches the
   * account route with a guest.
   *
   * The request reaches the service only from the confirmed step of the
   * flow, so the confirmation of the panel is the only way to send it. The
   * erasure removes the shared replays of both participants, and the owner
   * may keep them.
   */
  async function eraseEverySharedReplay(): Promise<void> {
    const key = requestOwner.begin();
    if (!key) return;
    try {
      await accountErasure.confirm();
      if (!requestOwner.isCurrent(key)) return;
      setMessage('Every shared replay of this account was erased.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The replays were not erased.');
    } finally {
      requestOwner.finish(key);
    }
  }

  /**
   * Erases the shared replays of the guest seat of this browser.
   *
   * The scope is the guest seat, never the account of a signed-in browser. The
   * request stays on the guest path, and it proves the ownership of the seat
   * with the guest credential.
   *
   * The request reaches the service only from the confirmed step of the
   * flow, so the confirmation of the panel is the only way to send it.
   */
  async function eraseGuestReplays(): Promise<void> {
    const key = requestOwner.begin();
    if (!key) return;
    try {
      // The scope is the guest seat of this browser, never one match and
      // never the account of a signed-in browser. The seat of the focused
      // match is read when the owner confirms.
      await guestErasure.confirm(focusedId !== null && seat !== null ? { matchId: focusedId, seat } : null);
      if (!requestOwner.isCurrent(key)) return;
      setMessage('The shared replays of this guest seat were erased.');
    } catch (error) {
      if (!requestOwner.isCurrent(key)) return;
      reportFailure(error instanceof Error ? error.message : 'The replays were not erased.');
    } finally {
      requestOwner.finish(key);
    }
  }

  const ownProfile = useOwnProfile(composition.accountSignedIn ? profileClient : null);
  // The games of this account that ended in this browser are published a
  // moment after they end; the history waits for them.
  const finishedHere = games
    .filter(game => game.result !== null && game.identityKey === composition.identityKey)
    .map(game => game.matchId);
  const ownHistory = useProfileHistory(ownProfile.profile?.profileId ?? null, tab === 'profile' ? composition.baseUrl : null,
    { revision: profileVisit.count, expected: finishedHere });
  const historyReview = usePublicGameReview(composition.baseUrl, ownProfile.profile?.username ?? null);

  function makeVideo(initialView: 'review' | 'video'): void {
    if (!view) return;
    try {
      const replay = captureOnlineReplay(view, composition.identityKey ?? 'guest');
      setRecap({ owner: composition.identityKey, generation: composition.identityGeneration,
        input: { replay, boardStyle: getBoardStyle(), pieceStyle: getPieceStyle(), orientation: seat === 'black' ? 'black' : 'white', initialView } });
    } catch (error) { reportFailure(error instanceof Error ? error.message : 'This game could not be replayed.'); }
  }
  if (recap && recap.owner === composition.identityKey && recap.generation === composition.identityGeneration) {
    return <Suspense fallback={<p role="status">Loading game…</p>}>{recap.input.initialView === 'review' ? <GameReviewPage input={recap.input} onClose={() => setRecap(null)} /> : <RecapPage input={recap.input} onClose={() => setRecap(null)} />}</Suspense>;
  }
  if (historyReview.input) return <PublicGameReviewPage input={historyReview.input} onClose={historyReview.close} />;

  const orientation: Seat = seat === 'black' ? 'black' : 'white';
  const queueActive = queue.phase !== 'idle' && queue.phase !== 'cancelled';
  // A pairing whose game is already on the screen needs no banner of its own.
  const queueBanner = queueActive && !(queue.assignment && games.some(game => game.matchId === queue.assignment?.matchId));
  const queueHeading = queue.phase === 'matched' || queue.phase === 'assigned' ? 'Match found'
    : queue.phase === 'expired' ? 'Queue paused'
      : queue.phase === 'checking-agent' ? 'Checking your agent'
        : queue.phase === 'agent-failed' ? 'Your agent is not ready'
          : queue.phase === 'engine-unavailable' ? 'No opponent yet'
            : 'Looking for an opponent';
  // The queue pairs a person with an AI agent, never with another person,
  // and the browser engine takes the seat when no agent is free in time.
  const searchingDetail = queue.entry?.control.kind === 'human'
    ? 'You play an AI agent, or Stockfish if none is free.'
    : 'Your game opens here as soon as an opponent is found.';
  const queueAvailable = composition.features.queue && composition.accountSignedIn;
  // The entries of the queue. Entering the queue moves the owner to Games, so
  // the entries still waiting are listed there as well; an entry that found
  // its game or left the queue stays only beside the queue actions, and never
  // pushes the board down.
  const queueEntriesList = (entries: typeof composition.queueEntries) => entries.length > 0 && <ul className="online-entries" aria-label="Queue entries">
    {entries.map(entry => <li key={entry.id}>
      <span className="online-entry-context">{queueEntryContext(entry)}</span>
      <span className="online-entry-state">{entry.state.detail || entry.state.phase}</span>
      <IconButton icon="moves" label={queueEntryControlLabel(entry, 'show')} onClick={() => entry.focus()} />
      <IconButton icon="close" label={queueEntryControlLabel(entry, 'cancel')} disabled={busy} onClick={() => void entry.cancel()} />
    </li>)}
  </ul>;
  // The invitation on the screen belongs to this browser and is still open,
  // so its link is the next thing the owner needs.
  const shownOwnInvitation = invitation !== null && composition.ownsInvitation(invitation.invitationId) ? invitation : null;
  const invitationReady = shownOwnInvitation !== null && shownOwnInvitation.status === 'open' && invitationLink !== '';
  // The invitation of another player that a link opened.
  const openInvitations = ownedInvitations.filter(candidate => ownedInvitationCancelable(candidate));
  // A rematch replays the setup of the finished match, and a game against
  // the browser engine has no rematch.
  const rematchable = view !== null && view.seats.every(candidate => candidate.control.kind !== 'engine');
  const tabButton = (id: OnlineTab, label: string, text: string, icon: 'plus' | 'moves' | 'account') =>
    <button className="online-tab" type="button" aria-label={label} aria-pressed={tab === id} onClick={() => setTab(id)}>
      <Icon name={icon} /><span>{text}</span>
    </button>;

  function seatRow(row: OnlineSeatRow, placement: 'far' | 'near'): ReactNode {
    // The owner's own seat reads as the account they signed in with. A
    // signed-in opponent shows the avatar their public profile chose; a
    // guest or an unnamed account keeps the neutral player badge. Engine and
    // agent seats read like they do on the offline screen.
    const mine = row.yours && accountUser ? accountUser : null;
    const profile = mine ? null : seatProfiles.get(row.label) ?? null;
    const label = mine ? mine.name : row.label;
    const badge = mine?.imageUrl
      ? <span className="opponent-logo" title={mine.name}><img src={mine.imageUrl} alt="" width={22} height={22} referrerPolicy="no-referrer" /></span>
      : row.control && row.control.kind !== 'human'
        ? <OpponentLogo modelId={row.control.modelLabel ?? ''} />
        : profile
          ? <ProfileAvatarView avatar={profile.avatar} profileId={profile.profileId} name={profile.username ?? row.label} />
          : <span className={`player-badge ${row.seat === 'white' ? 'light' : 'dark'}-piece`} aria-hidden="true"><Icon name="user" /></span>;
    const ms = row.seat === 'white' ? reading.whiteMs : reading.blackMs;
    const running = result === null && reading.activeSeat === row.seat;
    const control = onlineSeatControlText(row);
    const advantage = captures === null ? null
      : row.seat === 'white' ? (captures.advantage > 0 ? captures.advantage : null)
        : captures.advantage < 0 ? -captures.advantage : null;
    return <div key={row.seat} className={`player-row ${row.seat} ${placement}-player${running ? ' active' : ''}`}>
      {badge}
      <div className="player-meta">
        <div className="player-name"><strong title={label}>{label}</strong>{control && <span className="player-control">{control}</span>}</div>
        {captures && <CapturedPieces pieces={row.seat === 'white' ? captures.capturedByWhite : captures.capturedByBlack}
          capturedColor={row.seat === 'white' ? 'b' : 'w'} advantage={advantage} />}
      </div>
      <time className={`clock${running ? ' running' : ''}`} data-low={running && ms < 20_000 ? 'true' : undefined}
        aria-label={`${row.seat} clock ${formatOnlineClock(ms)}`}>{formatOnlineClock(ms)}</time>
    </div>;
  }

  return <section ref={screen} className="focus-page online-workspace" aria-label="Online play">
    <header className="panel-heading online-header">
      <h2>Online</h2>
      <nav className="online-tabs" aria-label="Online sections">
        {tabButton('games', 'Games', 'Games', 'moves')}
        {tabButton('new', 'New play', 'New game', 'plus')}
        {tabButton('profile', 'Profile and history', 'Profile', 'account')}
      </nav>
      <IconButton icon="close" label="Close online play" onClick={onClose} />
    </header>
    <OnlineFailureNotice failure={failure || queueFailure} />

    {tab === 'new' && <section className="online-panel online-new-panel" aria-label="New play">
      {linkedInvite && invitedTo && <section className="online-invited" aria-label="Your invitation">
        <h3>You are invited</h3>
        <FriendInvitationPreview invitation={invitedTo} />
        <p className="online-muted">Accept to start. The board opens right away.</p>
        <div className="button-row online-actions">
          <IconButton icon="check" label="Accept" variant="primary" disabled={busy || !ownedInvitationAcceptable(invitedTo, id => composition.ownsInvitation(id))} onClick={() => void acceptInvitation()} />
        </div>
      </section>}

      <div className="online-clock-row">
        <span className="online-label" id="online-clock-label">Clock</span>
        <div className="online-clock" role="group" aria-label="Clock">
          {CLOCK_CHOICES.map((choice, index) => <button
            key={`${choice.minutes}-${choice.increment}`}
            type="button"
            className={`button ${clockIndex === index ? 'primary' : 'quiet'}`}
            aria-pressed={clockIndex === index}
            onClick={() => setClockIndex(index)}>{choice.minutes}+{choice.increment}</button>)}
        </div>
      </div>

      <div className="online-paths">
        <section className="online-path online-queue-path" aria-label="Queue for a match">
          <h3>Quick match</h3>
          <div className="button-row online-actions">
            <IconButton icon="play" label="Play yourself" variant="primary" disabled={busy || !queueAvailable} onClick={() => void enterQueue({ kind: 'human' })} />
            <IconButton icon="moves" label="Watch agent" disabled={busy || !queueAvailable || !ownAgentLabel} onClick={() => void enterQueue({ kind: 'agent', modelLabel: ownAgentLabel ?? 'Agent' })} />
          </div>
          {composition.featuresStatus === 'unreachable' && <p role="status">Online play cannot reach the server right now. Check the connection and reopen this panel.</p>}
          {composition.featuresStatus === 'answered' && !composition.features.queue && !composition.features.friends && <p role="status">Online play is switched off on the server right now.</p>}
          {composition.features.queue && !composition.accountSignedIn && <div className="online-signin">
            <p role="status">Sign in to join the queue. Friend games work without an account.</p>
            {onSignIn && <button className="button secondary" type="button" onClick={onSignIn}>Sign in</button>}
          </div>}
          {ownAgentLabel
            ? <p className="online-muted" role="status">Agent ready: {ownAgentLabel}</p>
            : onConfigureAgent && queueAvailable && <button className="button quiet online-connect-agent" type="button" onClick={onConfigureAgent}>Connect an AI</button>}
          {queue.detail && queue.detail !== queueFailure && <p role="status">{queue.detail}</p>}
          {queue.assignment && <p role="status">Matched. {queue.assignment.opponentLabel}</p>}
          <details className="online-more">
            <summary>More entries</summary>
            <p className="online-muted">Wait in the queue with more than one entry at a time.</p>
            <div className="button-row online-actions">
              <IconButton icon="plus" label="Another entry" disabled={busy || !queueAvailable} onClick={() => void enterExplicitEntry('human')} />
              <IconButton icon="moves" label="Another agent entry" disabled={busy || !queueAvailable || !ownAgentLabel} onClick={() => void enterExplicitEntry('agent')} />
            </div>
          </details>
          {queueEntriesList(composition.queueEntries)}
        </section>

        <section className="online-path online-friend-path" aria-label="Play with a friend">
          <h3>Friend game</h3>
          <section className="online-friend-panel" aria-label="Invite a friend">
            {invitationReady && shownOwnInvitation
              ? <div className="online-invite-ready">
                <p className="online-strong">Invitation ready</p>
                <p className="online-muted">Send this link. The game opens here when your friend joins.</p>
                <div className="online-link-row">
                  <input readOnly value={invitationLink} aria-label="Invitation link" onFocus={event => event.currentTarget.select()} />
                  <CopyButton label="Copy link" value={invitationLink} />
                </div>
                <p className="online-muted">{ownedInvitationSummary(shownOwnInvitation)}</p>
                <div className="button-row">
                  <button className="button quiet" type="button" disabled={busy || !cancelTargetId} aria-label="Cancel invitation" onClick={() => void cancelInvitation()}>Cancel</button>
                  <button className="button quiet" type="button" onClick={() => { setInvitation(null); setInvitationLink(''); }}>New invitation</button>
                </div>
              </div>
              : <>
                <div className="button-row online-actions">
                  <IconButton icon="link" label="Invite a friend" variant="primary" disabled={busy || !composition.features.friends} onClick={() => void createInvitation()} />
                </div>
                <details className="online-more">
                  <summary>Options</summary>
                  <div className="online-options">
                    <div className="button-row" role="group" aria-label="Invitation kind">
                      <button className={`button ${friendKind === 'link' ? 'primary' : 'quiet'}`} type="button" aria-pressed={friendKind === 'link'} onClick={() => setFriendKind('link')}>Link</button>
                      <button className={`button ${friendKind === 'challenge' ? 'primary' : 'quiet'}`} type="button" aria-pressed={friendKind === 'challenge'} disabled={!composition.accountSignedIn} onClick={() => setFriendKind('challenge')}>Challenge</button>
                    </div>
                    {friendKind === 'challenge' && <label className="online-field">Account
                      <input value={friendRecipient} aria-label="Recipient account" onChange={event => setFriendRecipient(event.target.value)} />
                    </label>}
                    {composition.features.friends && !composition.accountSignedIn && <p className="online-muted" role="status">Sign in for a named challenge.</p>}
                    <div className="button-row" role="group" aria-label="Inviter color">
                      <button className={`button ${friendSeat === 'white' ? 'primary' : 'quiet'}`} type="button" aria-pressed={friendSeat === 'white'} onClick={() => setFriendSeat('white')}>White</button>
                      <button className={`button ${friendSeat === 'black' ? 'primary' : 'quiet'}`} type="button" aria-pressed={friendSeat === 'black'} onClick={() => setFriendSeat('black')}>Black</button>
                    </div>
                    <div className="button-row" role="group" aria-label="Inviter seat">
                      <button className={`button ${friendControl === 'human' ? 'primary' : 'quiet'}`} type="button" aria-pressed={friendControl === 'human'} onClick={() => setFriendControl('human')}>Human</button>
                      <button className={`button ${friendControl === 'agent' ? 'primary' : 'quiet'}`} type="button" aria-pressed={friendControl === 'agent'} disabled={!ownAgent} onClick={() => setFriendControl('agent')}>Agent</button>
                    </div>
                    <label className="online-field">Position
                      <input value={friendFen} aria-label="Starting position" placeholder="Standard" onChange={event => setFriendFen(event.target.value)} />
                    </label>
                  </div>
                </details>
              </>}
            {ownedInvitations.length > 0 && <ul className="online-entries online-invitations" aria-label="Your invitations">
              {ownedInvitations.map((owned, index) => {
                const summary = ownedInvitationSummary(owned);
                return <li key={owned.invitationId}>
                  <span className="online-entry-context">{summary}</span>
                  <span className="online-entry-state">{ownedInvitationStateLabel(owned)}</span>
                  {ownedInvitationCancelable(owned) && <IconButton icon="link" label={`Show the link of invitation ${index + 1}: ${summary}`} onClick={() => showOwnedInvitation(owned)} />}
                  {ownedInvitationCancelable(owned) && <IconButton icon="close" label={`Cancel invitation ${index + 1}: ${summary}`} disabled={busy} onClick={() => void cancelOwnedInvitation(owned.invitationId)} />}
                </li>;
              })}
            </ul>}
            {openInvitations.length > 1 && <p className="online-muted">{openInvitations.length} invitations are open.</p>}
          </section>

          <section className="online-friend-panel" aria-label="Join a friend">
            <div className="online-join-row">
              <label className="online-field">Code
                <input value={invitationCode} aria-label="Invitation code" autoComplete="off" spellCheck={false} onChange={event => setInvitationCode(event.target.value)} />
              </label>
              <button className="button quiet" type="button" disabled={busy || !composition.features.friends} onClick={() => void previewInvitation()}>Preview</button>
            </div>
            {invitedTo && !linkedInvite && <FriendInvitationPreview invitation={invitedTo} />}
            {linkedOwn && !invitedTo && <p className="online-muted" role="status">This is your own invitation. Send the link to a friend.</p>}
            <details className="online-more">
              <summary>Your seat</summary>
              <div className="button-row" role="group" aria-label="Your seat">
                <button className={`button ${joinControl === 'human' ? 'primary' : 'quiet'}`} type="button" aria-pressed={joinControl === 'human'} onClick={() => setJoinControl('human')}>Human</button>
                <button className={`button ${joinControl === 'agent' ? 'primary' : 'quiet'}`} type="button" aria-pressed={joinControl === 'agent'} disabled={!ownAgent} onClick={() => setJoinControl('agent')}>Agent</button>
              </div>
            </details>
            {invitedTo && !linkedInvite && <div className="button-row online-actions">
              <IconButton icon="check" label="Accept" variant="primary" disabled={busy || !ownedInvitationAcceptable(invitedTo, id => composition.ownsInvitation(id))} onClick={() => void acceptInvitation()} />
            </div>}
          </section>
        </section>
      </div>

      {agentService && agentConnectionStore && <section className="online-agent-panel" aria-label="Your online agent">
        <div className="online-agent-heading">
          <div>
            <h3>Your agent</h3>
            <p>{ownAgentLabel ? `${ownAgentLabel} is ready.` : 'Connect a model to let it play for you.'}</p>
          </div>
          <IconButton
            icon={connectAgentOpen ? 'close' : 'link'}
            label={connectAgentOpen ? 'Close agent connection' : 'Connect an agent'}
            variant={connectAgentOpen ? 'default' : 'primary'}
            onClick={() => setConnectAgentOpen(value => !value)}
          />
        </div>
        {connectAgentOpen && <OpponentPanel
          service={agentService}
          connectionStore={agentConnectionStore}
          namespace={agentNamespace ?? { kind: 'guest' }}
          idPrefix="online-agent"
          selected={ownAgent?.selection ?? null}
          onSelectionInvalidated={() => composition.setAgent(null)}
          onSelect={(selection, identity) => {
            composition.setAgent({ label: identity.modelId, selection });
            setConnectAgentOpen(false);
            setMessage(`${identity.modelId} is ready for online play.`);
            onAgentConnected?.();
          }}
        />}
      </section>}
    </section>}

    {tab === 'games' && <section className="online-panel online-games-panel" aria-label="Concurrent games">
      {queueBanner && <section className={`online-queue-status online-queue-status-${queue.phase}`} aria-label="Queue status">
        <div className="online-queue-status-copy">
          <h3>{queueHeading}</h3>
          <p>{!queue.detail || (queue.phase === 'searching' && onlineQueueDefaultDetail(queue.phase, queue.detail))
            ? searchingDetail : queue.detail}</p>
        </div>
        <div className="button-row">
          {queue.assignment && queue.assignment.matchId !== focusedId && <button className="button primary" type="button" onClick={() => openGame(queue.assignment?.matchId ?? focusedId ?? '')}>Open game</button>}
          {queue.options.includes('retry') && <button className="button secondary" type="button" onClick={() => queueOption('retry')}>Retry</button>}
          {queue.options.includes('play-yourself') && <button className="button secondary" type="button" onClick={() => queueOption('play-yourself')}>Play yourself</button>}
          {queue.options.includes('keep-searching') && <button className="button secondary" type="button" onClick={() => queueOption('keep-searching')}>Keep searching</button>}
          {queue.options.includes('rejoin') && <button className="button primary" type="button" onClick={() => queueOption('rejoin')}>Rejoin queue</button>}
          {queue.options.includes('cancel') && <button className="button quiet" type="button" onClick={() => queueOption('cancel')}>Leave queue</button>}
        </div>
      </section>}
      {queueEntriesList(composition.queueEntries.filter(entry => !SETTLED_QUEUE_PHASES.has(entry.state.phase)))}
      {games.length === 0 && !queueActive && <div className="online-empty">
        <h3>No online games yet.</h3>
        <p>Start a quick match or invite a friend. Your games open here.</p>
        <button className="button primary" type="button" onClick={() => setTab('new')}>New game</button>
      </div>}
      {games.length > 0 && <ul className="online-games" aria-label="Your online games">
        {games.map(game => {
          const snapshot = game.snapshot;
          const opponent = snapshot ? onlineSeatRows(snapshot, snapshot.yourSeat).find(row => !row.yours)?.label ?? 'Opponent' : 'Loading game…';
          const meta = snapshot ? onlineGameMeta(snapshot, onlineSideToMove(snapshot)) : '';
          const connection = game.status === 'live' ? '' : onlineConnectionText(game.status);
          const state = snapshot ? onlineGameState(snapshot, onlineSideToMove(snapshot)) : '';
          return <li key={game.matchId}>
            <button className="online-game" type="button" onClick={() => openGame(game.matchId)}
              aria-current={game.matchId === focusedId ? 'true' : undefined}
              data-turn={snapshot && snapshot.result === null && state === 'Your move' ? 'yours' : undefined}>
              <strong>{opponent}</strong>
              <span>{[meta, connection].filter(Boolean).join(' · ')}</span>
            </button>
          </li>;
        })}
      </ul>}
    </section>}

    {tab === 'profile' && <section className="online-panel online-profile-panel" aria-label="Profile and history">
      {composition.accountSignedIn && profileClient
        ? <>
          <div className="online-profile-hero">
            {ownProfile.profile && <ProfileAvatarView size="large" avatar={ownProfile.profile.avatar} profileId={ownProfile.profile.profileId} name={ownProfile.profile.username} />}
            <div>
              <h3>{ownProfile.profile?.username ?? (ownProfile.status === 'loading' ? 'Your profile' : 'Choose a public name')}</h3>
              <p className="online-muted">{ownProfile.profile ? profileJoinedLabel(ownProfile.profile.createdAt) : ownProfile.status === 'loading' ? 'Loading your profile…' : 'Your profile could not be loaded.'}</p>
            </div>
            {onOpenProfile && <button className="button secondary" type="button" onClick={onOpenProfile}>Edit profile</button>}
          </div>
          {ownProfile.status === 'error' && <button className="button secondary" type="button" onClick={ownProfile.retry}>Try again</button>}
          {ownProfile.profile && <ProfileHistorySection
            read={ownHistory}
            onReview={(game: OnlineHistoryEntry) => historyReview.open(game.matchId)}
            opening={historyReview.opening}
            reviewError={historyReview.error}
            emptyText="No finished games yet. Your games show up here when they end."
          />}
        </>
        : composition.accountSignedIn
          ? <div className="online-empty">
            <h3>Your profile</h3>
            <p>Your record and finished games are on your profile page.</p>
            {onOpenProfile && <button className="button primary" type="button" onClick={onOpenProfile}>Open profile</button>}
          </div>
          : <div className="online-empty">
            <h3>Keep your record</h3>
            <p>Sign in to keep a public record of your games.</p>
            {onSignIn
              ? <button className="button primary" type="button" onClick={onSignIn}>Sign in</button>
              : onOpenProfile && <button className="button secondary" type="button" onClick={onOpenProfile}>Open profile</button>}
          </div>}
      <details className="online-privacy">
        <summary>Data and privacy</summary>
        <OnlineProfileRemovals
          busy={busy}
          accountSignedIn={composition.accountSignedIn}
          guestSeatAvailable={focusedId !== null && seat !== null}
          accountDeletion={accountDeletion}
          accountErasure={accountErasure}
          guestErasure={guestErasure}
          onDeleteAccount={() => void deleteOnlineAccount()}
          onEraseAccount={() => void eraseEverySharedReplay()}
          onEraseGuest={() => void eraseGuestReplays()}
        />
        {view && view.result !== null && <div className="button-row">
          <IconButton icon="close" label="Remove public replay" disabled={busy} onClick={() => void removeReplay()} />
        </div>}
      </details>
    </section>}

    {tab === 'games' && view && position && <div className="match-layout online-match">
      <section className="board-column" aria-label="Online match board">
        <div ref={boardPanel} className="online-board-stack">
          {rows.filter(row => row.seat !== orientation).map(row => seatRow(row, 'far'))}
          <div className="playing-board">
            <ChessBoard
              orientation={orientation}
              model={{ position, identity: view.matchId }}
              disabled={busy || view.status !== 'active' || sideToMove !== seat || reviewing}
              visible
              onMove={submitMove}
              view={{ position, lastMove }}
              premoveColor={null}
              allowPremove={false}
            />
            {promotion && <section className="promotion-panel" aria-label="Promotion">
              <div className="promotion-options">
                {PROMOTIONS.map(piece => <button className="button quiet" type="button" key={piece.value} aria-label={piece.label} autoFocus={piece.value === 'q'} onClick={() => void choosePromotion(piece.value)}>
                  <img alt="" width="36" height="36" src={pieceImage(position.sideToMove, piece.value, getPieceStyle())} />
                </button>)}
                <IconButton icon="close" label="Cancel promotion" onClick={() => setPromotion(null)} />
              </div>
            </section>}
          </div>
          {rows.filter(row => row.seat === orientation).map(row => seatRow(row, 'near'))}
        </div>
      </section>
      <aside className="moves-sidebar" aria-label="Online moves">
        {resultAnnouncement && result && <GameResultCard
          result={resultAnnouncement}
          newGameLabel="New game"
          onNewGame={() => setTab('new')}
          {...(result.kind !== 'abort' ? { onReview: () => makeVideo('review'), onMakeVideo: () => makeVideo('video') } : {})}>
          {seat && rematchChoice === 'accept' && <button className="button primary" type="button" disabled={busy} onClick={() => void acceptRematch()}>Accept rematch</button>}
          {seat && rematchChoice === 'open' && <button className="button primary" type="button" disabled={busy} onClick={() => void acceptRematch()}>Open the rematch</button>}
          {seat && (rematch === null || (rematch.proposedByViewer && rematchExpired(rematch, now))) && rematchable &&<button className="button primary" type="button" disabled={busy} onClick={() => void proposeRematch()}>Rematch</button>}
        </GameResultCard>}
        {rematch !== null && <p className="online-rematch" role="status">{rematchStatusText(rematch, now)}</p>}
        <div className="moves-heading"><h2>Moves</h2><span className="count" aria-label={`Move ${ply} of ${appliedMoves.length}`}>{ply}/{appliedMoves.length}</span></div>
        <MoveList moves={appliedMoves} selectedPly={ply} visible onSelect={next => setReview({ count: moveCount, ply: next })} />
        <div className="online-match-panels">
          {confirm && <OnlineConfirmPanel
            action={confirm}
            busy={busy}
            {...(confirm === 'takeback' && takebackTarget !== null ? { moveNumber: takebackTarget.moveNumber } : {})}
            onConfirm={() => void sendAction(confirm)}
            onCancel={() => setConfirm(null)}
          />}
          <OnlineOwnOfferStatus view={view} offers={ownOffers} />
          <OnlineOfferPanel
            view={view}
            offers={incomingOffers}
            busy={busy}
            onAccept={offer => void acceptOffer(offer)}
            onIgnore={offer => setIgnoredOffers(current => [...current, offer.offerId])}
          />
          <OnlineRecoveryPanel
            presence={publishedPresence}
            busy={busy}
            onClaim={() => void claimWin()}
            onKeepWaiting={() => void keepWaiting()}
          />
          {agentRunner && agentDecisionText !== null &&
            <div className="online-decisions" role="group" aria-label="Agent decisions">
              <p>{agentDecisionText}</p>
              <div className="button-row">
                <button className="button" type="button" disabled={busy || view.status !== 'active'} onClick={() => void applyDecision(view.matchId, seat ?? 'white', 'retry')}>Retry</button>
                <IconButton icon="account" label="Take over" variant="default" disabled={busy || view.status !== 'active'} onClick={() => void applyDecision(view.matchId, seat ?? 'white', 'takeover')} />
              </div>
              <div className="button-row" aria-label="Switch model">
                {composition.agentCatalog.map(entry => <button className="button" type="button" key={entry.id} disabled={busy || view.status !== 'active'}
                  onClick={() => void applyDecision(view.matchId, seat ?? 'white', 'switch-model', entry.id)}>{entry.label}</button>)}
              </div>
            </div>}
          {seat && ownSeatIsAgent && !boundAgentLabel && <div className="online-decisions" role="group" aria-label="Choose your agent">
            <p>Choose the agent of this seat.</p>
            <div className="button-row">
              {composition.agentCatalog.map(entry => <button className="button" type="button" key={entry.id} disabled={busy}
                onClick={() => composition.rebindAgentSeat(view.matchId, seat, entry.id)}>{entry.label}</button>)}
            </div>
          </div>}
        </div>
        <div className="match-status" role="status" data-tone={!reviewing ? resultAnnouncement?.tone : undefined}
          data-turn={result === null && !reviewing && sideToMove ? (sideToMove === 'white' ? 'w' : 'b') : undefined}
          data-yours={myTurn ? 'true' : undefined}>
          <div className="status-result">
            <h2 className="status-heading">{status}</h2>
            {resultAnnouncement?.detail && !reviewing && <p className="status-detail">{resultAnnouncement.detail}</p>}
          </div>
        </div>
        <nav className="board-tools" aria-label="Online board tools">
          <ScreenshotButton target={boardPanel} />
          <IconButton icon="draw" label="Offer a draw" disabled={busy || view.status !== 'active' || seat === null} onClick={() => setConfirm('draw')} />
          <IconButton icon="undo" label="Offer a takeback" disabled={busy || !takebackAllowed || seat === null} onClick={() => setConfirm('takeback')} />
          <IconButton icon="resign" label="Resign game" disabled={busy || view.status !== 'active' || seat === null} onClick={() => setConfirm('resign')} />
          {seat && ownSeatControl !== null && ownSeatControl.kind !== 'human' && <IconButton icon="account" label="Take over" disabled={busy || view.status !== 'active'} onClick={() => void takeOverSeat()} />}
          {seat && agentLabel && !ownSeatIsAgent && <IconButton icon="change" label="Hand to agent" disabled={busy || view.status !== 'active'} onClick={() => void handOverSeatToAgent()} />}
        </nav>
        <nav className="history-controls" aria-label="Move history"><div className="button-row">
          <IconButton icon="first" label="First" onClick={() => setReview({ count: moveCount, ply: 0 })} disabled={ply === 0} aria-keyshortcuts="Home" />
          <IconButton icon="back" label="Previous" onClick={() => setReview({ count: moveCount, ply: Math.max(0, ply - 1) })} disabled={ply === 0} aria-keyshortcuts="ArrowLeft" />
          <IconButton icon="next" label="Next" onClick={() => setReview({ count: moveCount, ply: Math.min(moveCount, ply + 1) })} disabled={ply >= appliedMoves.length} aria-keyshortcuts="ArrowRight" />
          <IconButton icon="last" label="Live" onClick={() => setReview({ count: moveCount, ply: moveCount })} disabled={ply >= appliedMoves.length} aria-keyshortcuts="End" />
        </div></nav>
      </aside>
    </div>}

    {/*
      The polite status stays mounted, so a screen reader announces every
      status of the screen. A failure is not repeated here: the visible error
      announces it once.
    */}
    <p className="sr-only" role="status" aria-live="polite">{message}</p>
    <span className="sr-only" aria-live="polite">{revision}</span>
  </section>;
}
