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
  it('chats under the account name when signed in, with no way to change it', () => {
    const html = renderToStaticMarkup(<SpectatorPanel hosted={hosted} defaultName="" accountName="samlee" />);
    expect(html).toContain('Chatting as <strong>samlee</strong>');
    expect(html).not.toContain('Change name');
  });

  it('lets a guest pick a name', () => {
    const html = renderToStaticMarkup(<SpectatorPanel hosted={hosted} defaultName="" />);
    expect(html).toContain('Chatting as <strong>Viewer</strong>');
    expect(html).toContain('Change name');
  });
});
