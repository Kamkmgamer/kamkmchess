import { flushSync } from 'react-dom';
import './view-transition.css';

/**
 * Two page transitions built on the View Transitions API:
 * - `revealChange`: a look change (theme, appearance, board, pieces) opens as a circle from the press, edged by a ring.
 * - `flyBoard`: the game board and the Settings preview board are one element moving between the two pages.
 * Without the API, or with reduced motion, the change simply happens.
 */

type Point = { readonly x: number; readonly y: number };
type Transition = { readonly ready: Promise<void>; readonly finished: Promise<void> };
type TransitionDocument = Document & { startViewTransition?: (update: () => void) => Transition };

const REVEAL_MS = 460;
let lastPress: (Point & { readonly at: number }) | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', event => { lastPress = { x: event.clientX, y: event.clientY, at: performance.now() }; }, { capture: true, passive: true });
}

function canAnimate(): boolean {
  const doc = document as TransitionDocument;
  if (typeof doc.startViewTransition !== 'function') return false;
  return !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

/** Where the change came from: the press just made, or the centre of the focused control for a keyboard change. */
function origin(): Point {
  if (lastPress && performance.now() - lastPress.at < 1000) return lastPress;
  const focused = document.activeElement;
  if (focused instanceof HTMLElement && focused !== document.body) {
    const box = (focused.closest('label') ?? focused).getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }
  return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

/**
 * Applies a new look with CSS transitions off. Without this, every element that transitions its
 * colours (a few hundred) starts its own transition: inside the circle they would still be fading
 * from the old colours, and their per-frame restyling and transition events take most of the
 * main thread while the circle opens.
 */
function applyLook(update: () => void): void {
  const root = document.documentElement;
  root.dataset.lookChange = '';
  try {
    flushSync(update);
    // style the new look now, while transitions are off, so no transition starts from the old colours
    void root.offsetWidth;
  } finally {
    delete root.dataset.lookChange;
  }
}

/**
 * `onReady` runs only when the transition animates; `onDone` runs once it ends either way, including
 * when it is skipped (a second change during the first, or a capture error), so cleanup goes there.
 */
function run(kind: 'reveal' | 'board', update: () => void, onReady?: () => void, onDone?: () => void): void {
  const apply = kind === 'reveal' ? () => applyLook(update) : () => flushSync(update);
  if (!canAnimate()) { if (kind === 'reveal') apply(); else update(); onDone?.(); return; }
  const root = document.documentElement;
  root.dataset.viewTransition = kind;
  const transition = (document as TransitionDocument).startViewTransition!(apply);
  if (onReady) transition.ready.then(onReady, () => undefined);
  const done = () => {
    if (root.dataset.viewTransition === kind) delete root.dataset.viewTransition;
    onDone?.();
  };
  transition.finished.then(done, done);
}

/** Applies a look change as a circle opening from the press. */
export function revealChange(update: () => void): void {
  const { x, y } = origin();
  const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
  let ring: HTMLElement | null = null;
  run('reveal', () => {
    update();
    // the ring is its own transition layer above the page, so the circle's clip never cuts it
    ring = document.createElement('div');
    ring.className = 'view-transition-ring';
    ring.style.setProperty('--ring-x', `${x}px`);
    ring.style.setProperty('--ring-y', `${y}px`);
    ring.style.setProperty('--ring-r', `${radius}px`);
    document.body.append(ring);
  }, () => {
    const timing = { duration: REVEAL_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
      { ...timing, pseudoElement: '::view-transition-new(root)' },
    );
    // The ring element stays still; only its snapshot grows and fades. Animating the element itself
    // changes its box every frame, and the browser restyles the whole page to follow a named element.
    document.documentElement.animate(
      { transform: ['scale(0)', 'scale(1)'], opacity: [1, 0] },
      { ...timing, fill: 'both', pseudoElement: '::view-transition-new(kc-reveal-ring)' },
    );
  }, () => {
    // also when the transition was skipped, or a stale ring would share its name with the next one and abort it
    ring?.remove();
  });
}

/** Opens or closes a page whose board stands in for the game board: the board flies between the two. */
export function flyBoard(update: () => void): void {
  run('board', update);
}
