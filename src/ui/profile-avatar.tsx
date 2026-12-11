import { generatedProfileHue } from './profile-hue.js';
import { profileInitial } from './profile-initial.js';
import './profile-avatar.css';

/**
 * The avatar of a public profile, chosen or generated.
 *
 * A profile avatar is never an image URL: it is a catalog swatch, or a
 * gradient derived from the profile identifier, so it is stable for a
 * person and carries nothing about their account. When the caller knows the
 * public name, the swatch carries its first letter.
 */
export function ProfileAvatarView({ avatar, profileId, name, size = 'small' }: {
  readonly avatar: { readonly kind: string; readonly value: string };
  readonly profileId: string;
  /** The public name, whose first letter the avatar shows. */
  readonly name?: string | null;
  readonly size?: 'small' | 'large';
}) {
  const initial = profileInitial(name);
  const className = `profile-avatar${size === 'large' ? ' profile-avatar-large' : ''}`;
  if (avatar.kind === 'chosen') {
    return <span className={className} data-avatar={avatar.value} aria-hidden="true">{initial}</span>;
  }
  return <span className={className} data-avatar="generated" style={generatedProfileHue(profileId || avatar.value)} aria-hidden="true">{initial}</span>;
}
