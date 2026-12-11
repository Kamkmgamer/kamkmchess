import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { createProfilePanel } from '../profile/panel.js';
import { PROFILE_AVATAR_CHOICES } from '../profile/contracts.js';
import type { ProfileClient, GuestSeatBinding } from '../profile/client.js';
import { ProfileAvatarView } from './profile-avatar.js';
import { generatedProfileHue } from './profile-hue.js';
import { profileJoinedLabel } from './profile-history.js';
import { ProfileHistorySection, PublicGameReviewPage } from './ProfileHistory.js';
import { useProfileHistory, usePublicGameReview } from './use-profile-history.js';
import '../profile-panel.css';

export interface ProfilePanelProps {
  readonly client: ProfileClient;
  /** The guest seat this browser controls, when there is one. */
  readonly guestSeat?: GuestSeatBinding | null;
  /** The service origin of the public game history. Without it the page shows no games. */
  readonly historyBaseUrl?: string | null;
}

/** The public name shown for the chosen avatar. */
const AVATAR_LABELS: Record<string, string> = {
  ember: 'Ember',
  harbor: 'Harbor',
  meadow: 'Meadow',
  orchid: 'Orchid',
  slate: 'Slate',
  sunrise: 'Sunrise',
  tide: 'Tide',
  violet: 'Violet',
};

const GENERATED_AVATAR = { kind: 'generated', value: '' } as const;

/**
 * The public profile of the signed-in account.
 *
 * The page shows the profile the way opponents see it, the record and the
 * finished online games, and the form that edits the public name and the
 * avatar. It links a guest seat of this browser to the account when there is
 * one. It never shows the private sign-in identity, and it never edits
 * anything that belongs to somebody else.
 */
export function ProfilePanel({ client, guestSeat = null, historyBaseUrl = null }: ProfilePanelProps) {
  const panel = useMemo(() => createProfilePanel({ client, guestSeat }), [client, guestSeat]);
  // The panel holds no resource of its own, so there is nothing to tear down
  // when the interface goes away. React unsubscribes from it, and a late
  // answer then reaches nobody.
  useEffect(() => {
    void panel.load();
  }, [panel]);
  const state = useSyncExternalStore(panel.subscribe, panel.getSnapshot, panel.getSnapshot);
  // The action whose outcome the status line reports, so the line sits
  // beside the button that was pressed.
  const [action, setAction] = useState<'save' | 'link'>('save');
  const profile = state.profile;
  const history = useProfileHistory(profile?.profileId ?? null, historyBaseUrl);
  const review = usePublicGameReview(historyBaseUrl, profile?.username ?? null);
  if (review.input) return <PublicGameReviewPage input={review.input} onClose={review.close} />;

  const busy = state.status === 'saving' || state.status === 'linking' || state.status === 'loading';
  const linked = profile?.guestLinks.some(link => link.matchId === guestSeat?.matchId && link.seat === guestSeat.seat) ?? false;
  const savedAvatar = profile?.avatar.kind === 'chosen' ? profile.avatar.value : '';
  const dirty = profile !== null && (state.usernameDraft.trim() !== (profile.username ?? '') || state.avatarDraft !== savedAvatar);
  const loading = profile === null && (state.status === 'idle' || state.status === 'loading');
  const title = profile ? profile.username ?? 'Choose a public name' : loading ? 'Your profile' : 'Profile unavailable';
  const subtitle = profile
    ? [profileJoinedLabel(profile.createdAt), 'Opponents see this name and avatar'].filter(Boolean).join(' · ')
    : loading ? 'Loading your profile…' : '';

  return <section className="profile-panel" aria-labelledby="profile-panel-title">
    <header className="profile-hero">
      <ProfileAvatarView size="large" avatar={profile?.avatar ?? GENERATED_AVATAR} profileId={profile?.profileId ?? ''} name={profile?.username ?? null} />
      <div className="profile-hero-text">
        <h2 id="profile-panel-title">{title}</h2>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
    </header>

    {state.status === 'error' && profile === null && <div className="profile-error">
      <p role="alert">{state.message}</p>
      <button className="button secondary" type="button" onClick={() => void panel.load()}>Try again</button>
    </div>}

    {profile && historyBaseUrl && <ProfileHistorySection
      read={history}
      onReview={game => review.open(game.matchId)}
      opening={review.opening}
      reviewError={review.error}
      emptyText="No finished online games yet. Play one from Online and it shows up here."
    />}

    {profile && <form className="profile-edit" aria-labelledby="profile-edit-title" onSubmit={event => { event.preventDefault(); setAction('save'); void panel.save(); }}>
      <h3 id="profile-edit-title">Edit profile</h3>
      {/* The help is outside the label, so the field is named "Public name"
          and the help is read as its description. */}
      <div className="profile-field">
        <label htmlFor="profile-name">Public name</label>
        <input
          id="profile-name"
          type="text"
          value={state.usernameDraft}
          maxLength={24}
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          aria-describedby="profile-name-help"
          onChange={event => panel.setUsernameDraft(event.target.value)}
        />
        <small id="profile-name-help">3 to 24 letters, digits or dashes.</small>
      </div>

      <fieldset className="profile-avatars" disabled={busy}>
        <legend>Avatar</legend>
        <div className="profile-avatar-choices">
          <label className="profile-avatar-choice">
            <input className="profile-avatar-input" type="radio" name="profile-avatar" value="" checked={state.avatarDraft === ''} onChange={() => panel.setAvatarDraft('')} />
            <span className="profile-swatch" data-avatar="generated" style={generatedProfileHue(profile.profileId)} aria-hidden="true" />
            <span className="sr-only">Generated avatar</span>
          </label>
          {PROFILE_AVATAR_CHOICES.map(choice => <label className="profile-avatar-choice" key={choice}>
            <input className="profile-avatar-input" type="radio" name="profile-avatar" value={choice} checked={state.avatarDraft === choice} onChange={() => panel.setAvatarDraft(choice)} />
            <span className="profile-swatch" data-avatar={choice} aria-hidden="true" />
            <span className="sr-only">{AVATAR_LABELS[choice] ?? choice}</span>
          </label>)}
        </div>
      </fieldset>

      <div className="profile-actions">
        <button className="button primary" type="submit" disabled={busy || !dirty}>{state.status === 'saving' ? 'Saving…' : 'Save changes'}</button>
        {dirty && !busy && <button className="button quiet" type="button" onClick={() => panel.discard()}>Discard</button>}
      </div>
      {/* The outcome of a save is read right under the button that made it. */}
      <p className="profile-status" role="status">{action === 'save' ? state.message : ''}</p>
    </form>}

    {profile && guestSeat && <section className="profile-guest-seats" aria-labelledby="profile-guest-title">
      <h3 id="profile-guest-title">Guest game in this browser</h3>
      <p className="muted">{linked
        ? 'Your guest game in this browser counts toward this profile.'
        : 'You played a game here as a guest. Link it to add it to this profile.'}</p>
      {!linked && <button className="button secondary" type="button" disabled={busy} onClick={() => { setAction('link'); void panel.linkGuestSeat(); }}>Link guest game</button>}
      <p className="profile-status" role="status">{action === 'link' ? state.message : ''}</p>
    </section>}

    {!profile && <p className="profile-status" role="status">{state.status !== 'error' ? state.message : ''}</p>}
  </section>;
}
