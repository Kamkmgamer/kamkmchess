import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { HostedGameMeta } from './match-composition.js';
import { SpectatorPanel } from './SpectatorPanel.js';

const hosted = {
  spectatorCount: () => 3,
  spectatorEvents: () => [],
  spectatorOutbox: () => [],
  isOwnSpectatorEvent: () => false,
  spectatorEventKey: (id: string) => id,
} as unknown as HostedGameMeta;

describe('SpectatorPanel identity', () => {
  it('has no name control when signed in', () => {
    const html = renderToStaticMarkup(<SpectatorPanel hosted={hosted} defaultName="" accountName="samlee" />);
    expect(html).not.toContain('Chatting as');
    expect(html).not.toContain('Change name');
  });

  it('shows the audience as the eye and a number, naming it only for screen readers', () => {
    const html = renderToStaticMarkup(<SpectatorPanel hosted={hosted} defaultName="" />);
    expect(html).toContain('title="3 watching"');
    expect(html).toContain('<span class="sr-only"> watching</span>');
  });

  it('lets a guest change their name from the composer', () => {
    const html = renderToStaticMarkup(<SpectatorPanel hosted={hosted} defaultName="" />);
    expect(html).not.toContain('Chatting as');
    expect(html).toContain('aria-label="Change name, now Viewer"');
  });
});
