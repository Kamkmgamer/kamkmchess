import { applyTheme, readThemePreferences } from './theme.js';
import { ensureBrowserStorage } from './storage-fallback.js';

applyTheme(readThemePreferences(), window.matchMedia('(prefers-color-scheme: dark)').matches);

// Separate entry chunks keep Quartz's reset and landing styles out of gameplay.
// /play/agent is not a separate surface: the game entry boots the one play
// screen over the hosted MCP session. Storage is settled first: an entry opens
// its stores while its modules load, and an in-app browser may refuse them.
void ensureBrowserStorage().then(() => window.location.pathname === '/'
  ? import('./landing-entry.js')
  : import('./game-entry.js'));
