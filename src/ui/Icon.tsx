import type { ButtonHTMLAttributes } from 'react';

const paths = {
  close: 'm6 6 12 12M6 18 18 6', back: 'm14 6-6 6 6 6', next: 'm10 6 6 6-6 6',
  first: 'M5 5v14m13-13-6 6 6 6', last: 'M19 5v14M6 6l6 6-6 6',
  settings: 'M4 7h16M4 17h16M9 4v6m6 4v6', flip: 'M4 8h15l-4-4m5 12H5l4 4',
  undo: 'm9 4-5 5 5 5M4 9h9a6 6 0 0 1 0 12', moves: 'M8 5h12M8 12h12M8 19h12M3 5h.01M3 12h.01M3 19h.01',
  board: 'M4 4h16v16H4zM4 12h16M12 4v16', code: 'm8 7-5 5 5 5m8-10 5 5-5 5m-3-13-2 16',
  archive: 'M4 4h16v5H4zM6 9v11h12V9m-8 4h4', play: 'm8 4 12 8-12 8z', stop: 'M5 5h14v14H5z',
  change: 'M4 7h15l-3-3M20 17H5l3 3', download: 'M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4',
  move: 'M8 11V5a2 2 0 1 1 4 0v6-1a2 2 0 0 1 4 0v2-1a2 2 0 0 1 4 0v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-4.8-2.4L4 15a2 2 0 0 1 3-2.6L8 14',
  draw: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 3v18M7 7.5h3M6.5 11h3.5M7 14.5h3M6.5 18h3.5',
  resign: 'M6 21V4M6 4h10l-2 4 2 4H6',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 8 0 0 1 16 0v2',
  save: 'M3 3h14l4 4v14H3zM7 3v6h10V3M7 21v-8h10v8',
  link: 'M10 13a5 5 0 0 0 7 .5l3-3a5 5 0 0 0-7-7l-2 2m3 5a5 5 0 0 0-7-.5l-3 3a5 5 0 0 0 7 7l2-2',
  plus: 'M12 4v16M4 12h16', menu: 'M4 6h16M4 12h16M4 18h16', check: 'm5 12 4 4L19 6',
  camera: 'M4 7h4l2-3h4l2 3h4v13H4zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  bot: 'M8 10h8v7H8zM12 7v3M6 12h2m8 0h2M10 14h.01M14 14h.01',
  user: 'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M4 21v-2a8 8 0 0 1 16 0v2',
  trophy: 'M8 4h8v4a4 4 0 0 1-8 0V4M6 5H3v2a4 4 0 0 0 5 4M18 5h3v2a4 4 0 0 1-5 4M12 12v6M8 21h8M9 18h6',
  flag: 'M6 21V4M6 4h10l-2 4 2 4H6',
  film: 'M4 5h16v14H4zM4 9h16M4 15h16M8 5v4m8-4v4M8 15v4m8-4v4',
  upload: 'M12 15V3m-5 5 5-5 5 5M4 17v4h16v-4',
  handshake: 'm4 12 3-3 4 2 2-2 4 3-3 3M7 9l-2-2M17 12l3-2',
  eye: 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  send: 'M21 3 10 14M21 3l-7 18-4-7-7-4z', down: 'M12 5v14m-6-6 6 6 6-6',
  analysis: 'M4 19h16M5 15l4-5 4 3 6-8',
  pgn: 'M6 3h9l5 5v13H6zM15 3v5h5M9 13h6M9 17h4',
  puzzle: 'M10 4a2 2 0 1 1 4 0v2h3a1 1 0 0 1 1 1v3h-2a2 2 0 1 0 0 4h2v3a1 1 0 0 1-1 1h-3v-2a2 2 0 1 0-4 0v2H7a1 1 0 0 1-1-1v-3h2a2 2 0 1 0 0-4H6V7a1 1 0 0 1 1-1h3z',
  library: 'M4 5h4v14H4zM10 5h4v14h-4zM16 6l4-1v14l-4 1z',
  series: 'M4 7h10M4 12h16M4 17h10m4-12 3 3-3 3m0 4 3 3-3 3',
} as const;
export type IconName = keyof typeof paths;
export function Icon({ name, label }: { name: IconName; label?: string }) {
  return <svg aria-hidden={label ? undefined : true} aria-label={label} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

/**
 * An icon-only action.
 *
 * The button carries the name of its action twice: as the accessible name
 * and as the hover label. The focus of the button stays visible, and the
 * target of the button keeps the size of the other controls of the screen.
 * The variant keeps the emphasis of the action it replaces.
 */
export function IconButton({ icon, label, variant = 'quiet', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; variant?: 'default' | 'primary' | 'quiet' }) {
  const className = variant === 'default' ? 'button icon-button' : `button ${variant} icon-button`;
  return <button type="button" className={className} aria-label={label} title={label} {...props}><Icon name={icon} /></button>;
}
