import { useLayoutEffect, useRef } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { Icon, IconButton } from '../ui/Icon';
import type { IconName } from '../ui/Icon';
import './left-game-rail.css';

type RailTool = 'settings' | 'archive' | 'agents' | 'library' | 'analysis' | 'pgn' | 'puzzles' | 'gauntlet';

interface Props {
  readonly tool: RailTool | 'position' | 'move' | null;
  readonly recoveryOpen: boolean;
  /** The import screen is open. */
  readonly importOpen?: boolean;
  /** The online workspace is open. */
  readonly onlineOpen?: boolean;
  readonly showConversation: boolean;
  readonly onNewGame: () => void;
  readonly onBoard: () => void;
  readonly onImport?: (() => void) | undefined;
  readonly onTool: (tool: RailTool) => void;
  readonly onDownload: () => void;
  readonly onAccount?: (() => void) | undefined;
  /** Online destinations; each row shows only when its action is given. */
  readonly onOnline?: (() => void) | undefined;
  readonly onHistory?: (() => void) | undefined;
  readonly onProfile?: (() => void) | undefined;
  readonly onAgents?: (() => void) | undefined;
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
}

function RailRow({ icon, label, name, current, onClick }: {
  readonly icon: IconName;
  readonly label: string;
  readonly name?: string;
  readonly current?: boolean;
  readonly onClick: () => void;
}) {
  const content = <><Icon name={icon} />{label}</>;
  const aria = { ...(current ? { 'aria-current': 'page' as const } : {}), ...(name ? { 'aria-label': name, title: name } : {}) };
  return <button className="rail-link" type="button" onClick={onClick} {...aria}>{content}</button>;
}

/** Navigation tree shared by the fixed desktop rail and the mobile drawer. `afterAction` closes the drawer once a row has run. */
function RailContent({ tool, recoveryOpen, importOpen = false, onlineOpen = false, showConversation, onNewGame, onBoard, onImport, onTool, onDownload, onAccount, onOnline, onHistory, onProfile, onAgents, afterAction }: Omit<Props, 'menuOpen' | 'onMenuOpenChange'> & { readonly afterAction?: () => void }) {
  const run = (action: () => void) => () => { action(); afterAction?.(); };
  return <>
    <button className="button primary rail-new" type="button" onClick={run(onNewGame)}><Icon name="plus" />New game</button>
    <nav className="rail-nav" aria-label="Game navigation">
      <RailRow icon="board" label="Board" current={tool === null && !recoveryOpen && !onlineOpen && !importOpen} onClick={run(onBoard)} />
      {onImport && <RailRow icon="upload" label="Import game" current={importOpen} onClick={run(onImport)} />}
      {showConversation && <RailRow icon="bot" label="Model conversation" current={tool === 'archive'} onClick={run(() => onTool('archive'))} />}
      <RailRow icon="library" label="Saved games" current={tool === 'library'} onClick={run(() => onTool('library'))} />
      <RailRow icon="analysis" label="Analysis board" current={tool === 'analysis'} onClick={run(() => onTool('analysis'))} />
      <RailRow icon="pgn" label="Import PGN" current={tool === 'pgn'} onClick={run(() => onTool('pgn'))} />
      <RailRow icon="puzzle" label="Puzzles" current={tool === 'puzzles'} onClick={run(() => onTool('puzzles'))} />
      <RailRow icon="series" label="Match series" current={tool === 'gauntlet'} onClick={run(() => onTool('gauntlet'))} />
      {onOnline && <RailRow icon="link" label="Play online" current={onlineOpen} onClick={run(onOnline)} />}
      {onHistory && <RailRow icon="moves" label="Game history" onClick={run(onHistory)} />}
      {onProfile && <RailRow icon="account" label="Public profile" onClick={run(onProfile)} />}
      {onAgents && <RailRow icon="change" label="Your agents" current={tool === 'agents'} onClick={run(onAgents)} />}
    </nav>
    <div className="rail-bottom">
      <RailRow icon="download" label="Download game" name="Download game (JSON)" onClick={run(onDownload)} />
      <RailRow icon="settings" label="Settings" current={tool === 'settings'} onClick={run(() => onTool('settings'))} />
      {onAccount && <RailRow icon="account" label="Account" name="Account and saved games" onClick={run(onAccount)} />}
    </div>
  </>;
}

/** The game's left navigation: a fixed rail on wide screens, and a drawer opened from the topbar menu button below 1001px. */
export function LeftGameRail({ menuOpen, onMenuOpenChange, ...rail }: Props) {
  const returnFocus = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (menuOpen && !wasOpen.current) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    wasOpen.current = menuOpen;
  }, [menuOpen]);
  return <>
    <aside className="game-rail" aria-label="Main sidebar"><a className="wordmark" href="/">kamkm chess</a><RailContent {...rail} /></aside>
    <Dialog.Root open={menuOpen} onOpenChange={onMenuOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="game-rail-backdrop" />
        <Dialog.Popup className="game-rail-drawer" finalFocus={() => returnFocus.current?.isConnected ? returnFocus.current : false}>
          <header className="rail-drawer-heading"><Dialog.Title>Menu</Dialog.Title><IconButton icon="close" label="Close menu" onClick={() => onMenuOpenChange(false)} /></header>
          <RailContent {...rail} afterAction={() => onMenuOpenChange(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
