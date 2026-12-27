import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, KeyboardEvent } from 'react';
import type { HostedGameMeta } from './match-composition.js';
import { conciseError } from './concise-error.js';
import { Icon } from './Icon.js';
import { buildFeed, initials, joinNames, nameHue, shortAge, unseen } from './spectator-feed.js';

/** Must match the server's closed reaction vocabulary. */
const REACTIONS = ['👍', '🔥', '😮', '😂', '❤️', '👏', '♟️'] as const;
const MAX_MESSAGE = 240;
const NAME_KEY = 'kamkmchess.spectator-name';
/** Within this many pixels of the end, the feed counts as following the conversation. */
const FOLLOW_SLACK = 32;

/**
 * Reactions sent from this tab, announced the moment they are clicked so the
 * board stage floats them without waiting for the server.
 */
const localReactions = new EventTarget();

function reducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function savedName(fallback: string): string {
  try { return localStorage.getItem(NAME_KEY) ?? fallback; } catch { return fallback; }
}

function hueStyle(name: string): CSSProperties {
  return { '--chat-hue': nameHue(name) } as CSSProperties;
}

interface Floater { id: string; emoji: string; x: number; drift: number; size: number; duration: number; tilt: number }

/**
 * Reactions rising over the board's edge, from everyone watching. A burst
 * from the room reads at a glance without opening the chat.
 */
export function ReactionStage({ hosted }: { hosted: HostedGameMeta }) {
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const seen = useRef<Set<string> | null>(null);
  // Own clicks float at once; their echo from the server is then skipped.
  const pendingOwn = useRef(new Map<string, number>());
  const sequence = useRef(0);
  const events = hosted.spectatorEvents();

  const launch = useCallback((emoji: string) => {
    const still = reducedMotion();
    const floater: Floater = {
      id: `f-${++sequence.current}`, emoji,
      x: still ? 24 : 8 + Math.random() * 56, drift: still ? 0 : (Math.random() - .5) * 60,
      size: 26 + Math.random() * 12, duration: still ? 1400 : 2300 + Math.random() * 900, tilt: (Math.random() - .5) * 40,
    };
    setFloaters(current => [...current.slice(-23), floater]);
    window.setTimeout(() => setFloaters(current => current.filter(item => item.id !== floater.id)), floater.duration + 80);
  }, []);

  useEffect(() => {
    const onLocal = (event: Event) => {
      const emoji = (event as CustomEvent<string>).detail;
      pendingOwn.current.set(emoji, (pendingOwn.current.get(emoji) ?? 0) + 1);
      launch(emoji);
    };
    localReactions.addEventListener('reaction', onLocal);
    return () => localReactions.removeEventListener('reaction', onLocal);
  }, [launch]);

  useEffect(() => {
    if (seen.current === null) { seen.current = new Set(events.map(event => event.id)); return; }
    const fresh = unseen(events, seen.current);
    fresh.forEach(event => seen.current!.add(event.id));
    let delay = 0;
    for (const event of fresh) {
      if (event.kind !== 'reaction' || !event.emoji) continue;
      const owed = pendingOwn.current.get(event.emoji) ?? 0;
      if (owed > 0) { pendingOwn.current.set(event.emoji, owed - 1); continue; }
      if (hosted.isOwnSpectatorEvent(event.id)) continue;
      // A burst that lands in one poll still rises one after another.
      const emoji = event.emoji;
      window.setTimeout(() => launch(emoji), delay);
      delay += 140;
    }
  }, [events, hosted, launch]);

  return <div className="reaction-stage" aria-hidden="true">
    {floaters.map(item => <span key={item.id} className="reaction-floater" style={{
      '--x': `${item.x}px`, '--drift': `${item.drift}px`, '--size': `${item.size}px`, '--duration': `${item.duration}ms`, '--tilt': `${item.tilt}deg`,
    } as CSSProperties}>{item.emoji}</span>)}
  </div>;
}

/** Live audience count, chat and emoji reactions for a hosted game. */
export function SpectatorPanel({ hosted, defaultName, accountName = null, hidden = false }: {
  hosted: HostedGameMeta;
  defaultName: string;
  /** A signed-in viewer chats under their account name, which they can't change here. */
  accountName?: string | null;
  hidden?: boolean;
}) {
  const [name, setName] = useState(() => savedName(defaultName));
  const [draftName, setDraftName] = useState(name);
  const [editingName, setEditingName] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [popped, setPopped] = useState<Record<string, number>>({});
  const [unreadBelow, setUnreadBelow] = useState(0);
  const feed = useRef<HTMLOListElement>(null);
  const following = useRef(true);
  const messageInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const followed = useRef<Set<string> | null>(null);
  const lastOutbox = useRef(0);

  const viewers = hosted.spectatorCount();
  const events = hosted.spectatorEvents();
  const outbox = hosted.spectatorOutbox();
  const displayName = accountName ?? (name.trim() || 'Viewer');
  // What was already said when the chat opened stays still; only arrivals animate.
  const [initialIds] = useState(() => new Set(events.map(event => event.id)));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const items = buildFeed(events, id => hosted.isOwnSpectatorEvent(id), outbox, id => hosted.spectatorEventKey(id));
  const chatters: string[] = [];
  for (let index = events.length - 1; index >= 0 && chatters.length < 4; index -= 1) {
    const person = events[index]!.name;
    if (!chatters.includes(person)) chatters.push(person);
  }

  useEffect(() => { if (editingName) nameInput.current?.select(); }, [editingName]);

  const scrollToEnd = useCallback((smooth = false) => {
    const list = feed.current;
    if (!list) return;
    list.scrollTo({ top: list.scrollHeight, behavior: smooth && !reducedMotion() ? 'smooth' : 'auto' });
    following.current = true;
    setUnreadBelow(0);
  }, []);

  // Follow the conversation while the reader is at its end; otherwise count
  // what arrived below instead of yanking the scroll position away. The
  // server keeps a bounded window, so arrivals are told apart by id, not count.
  useLayoutEffect(() => {
    if (followed.current === null) followed.current = new Set(events.map(event => event.id));
    const fresh = unseen(events, followed.current);
    fresh.forEach(event => followed.current!.add(event.id));
    const outboxGrew = outbox.length > lastOutbox.current;
    lastOutbox.current = outbox.length;
    if (hidden || (fresh.length === 0 && !outboxGrew)) return;
    if (following.current) { scrollToEnd(); return; }
    const arrived = fresh.filter(event => event.kind === 'message' && !hosted.isOwnSpectatorEvent(event.id)).length;
    if (arrived > 0) setUnreadBelow(count => count + arrived);
  }, [events, outbox, hidden, hosted, scrollToEnd]);
  useLayoutEffect(() => { if (!hidden) scrollToEnd(); }, [hidden, scrollToEnd]);

  const onScroll = () => {
    const list = feed.current;
    if (!list) return;
    following.current = list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_SLACK;
    if (following.current) setUnreadBelow(0);
  };

  const fail = (failure: unknown) => setError(conciseError(failure));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message) return;
    setText('');
    setError(null);
    following.current = true;
    void hosted.postSpectatorMessage(displayName, message).catch(fail);
    messageInput.current?.focus();
  };

  const react = (emoji: string) => {
    setError(null);
    setPopped(current => ({ ...current, [emoji]: (current[emoji] ?? 0) + 1 }));
    localReactions.dispatchEvent(new CustomEvent('reaction', { detail: emoji }));
    void hosted.postSpectatorReaction(displayName, emoji).catch(fail);
  };

  const saveName = (event?: FormEvent) => {
    event?.preventDefault();
    const next = draftName.trim().slice(0, 40);
    setName(next);
    try { if (next) localStorage.setItem(NAME_KEY, next); else localStorage.removeItem(NAME_KEY); } catch { /* the name lasts for this visit */ }
    setEditingName(false);
    messageInput.current?.focus();
  };
  const nameKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') saveName(event);
    if (event.key === 'Escape') { event.preventDefault(); setEditingName(false); }
  };

  const left = MAX_MESSAGE - text.length;

  return (
    <section className="spectator-panel" aria-labelledby="spectator-title" hidden={hidden}>
      <h3 id="spectator-title" className="sr-only">Chat</h3>
      <div className="spectator-heading">
        <span className="chat-faces" aria-hidden="true">
          {chatters.map(person => <span key={person} className="chat-avatar small" style={hueStyle(person)}>{initials(person)}</span>)}
        </span>
        <span className="spectator-count" title={`${viewers} watching`}>
          <Icon name="eye" />
          <span><span className="count-roll" key={viewers}>{viewers}</span><span className="sr-only"> watching</span></span>
        </span>
      </div>
      <div className="spectator-feed-frame">
        <ol className="spectator-feed" ref={feed} onScroll={onScroll} aria-live="polite" aria-relevant="additions">
          {items.length === 0 && <li className="spectator-empty">
            <span aria-hidden="true">💬</span>
            <span>No messages yet. Say hello, or react to a move.</span>
          </li>}
          {items.map(item => {
            if (item.kind === 'reactions') {
              const fresh = !initialIds.has(item.key.slice(2));
              return <li key={item.key} className={`chat-reaction-run${fresh ? ' is-new' : ''}`}>
                <span className="chat-tally">{item.tally.map(entry => <span key={entry.emoji} className="chat-tally-entry" aria-label={`${entry.emoji} ${entry.count}`}>
                  <span aria-hidden="true">{entry.emoji}</span>{entry.count > 1 && <small aria-hidden="true">{entry.count}</small>}
                </span>)}</span>
                <span className="chat-reaction-names">{joinNames(item.names)}</span>
              </li>;
            }
            const first = item.messages[0]!;
            const fresh = !initialIds.has(first.key);
            return <li key={item.key} className={`chat-group${item.own ? ' own' : ''}${fresh ? ' is-new' : ''}`} style={hueStyle(item.name)}>
              <span className="chat-avatar" aria-hidden="true">{initials(item.name)}</span>
              <div className="chat-body">
                <div className="chat-meta">
                  <strong>{item.name}</strong>
                  {item.own && <span className="chat-you">you</span>}
                  <time dateTime={first.createdAt} title={new Date(first.createdAt).toLocaleTimeString()}>{shortAge(first.createdAt, now)}</time>
                </div>
                {item.messages.map(message => <div key={message.key} className={`chat-line${message.state ? ` ${message.state}` : ''}${!initialIds.has(message.key) && message.key !== first.key ? ' is-new' : ''}`}>
                  <p>{message.text}</p>
                  {message.state === 'pending' && <span className="chat-line-state">Sending…</span>}
                  {message.state === 'failed' && <span className="chat-line-state failed">
                    Not sent.
                    <button type="button" className="chat-link" onClick={() => { setError(null); void hosted.retrySpectatorMessage(message.id).catch(fail); }}>Retry</button>
                    <button type="button" className="chat-link" onClick={() => hosted.discardSpectatorMessage(message.id)}>Discard</button>
                  </span>}
                </div>)}
              </div>
            </li>;
          })}
        </ol>
        {unreadBelow > 0 && <button type="button" className="chat-jump" onClick={() => scrollToEnd(true)}>
          <Icon name="down" />{unreadBelow === 1 ? '1 new message' : `${unreadBelow} new messages`}
        </button>}
      </div>
      <div className="spectator-reactions" role="group" aria-label="React">
        {REACTIONS.map(emoji => <button key={emoji} type="button" className="reaction-button"
          aria-label={`React ${emoji}`} title={`React ${emoji}`} onClick={() => react(emoji)}>
          <span key={popped[emoji] ?? 0} className={popped[emoji] ? 'popped' : undefined} aria-hidden="true">{emoji}</span>
        </button>)}
      </div>
      <form className="spectator-composer" onSubmit={submit}>
        {editingName && !accountName && <div className="chat-identity editing">
          <label htmlFor="spectator-name">Name</label>
          <input id="spectator-name" ref={nameInput} value={draftName} onChange={event => setDraftName(event.target.value)} onKeyDown={nameKeys}
            placeholder="Viewer" maxLength={40} autoComplete="nickname" />
          <button type="button" className="chat-link" onClick={() => saveName()}>Save name</button>
        </div>}
        <div className="composer-row" data-named={!accountName || undefined}>
          {!accountName && <button type="button" className="composer-name chat-avatar small" style={hueStyle(displayName)}
            aria-label={`Change name, now ${displayName}`} title={`Change name (${displayName})`} aria-expanded={editingName}
            onClick={() => { if (editingName) setEditingName(false); else { setDraftName(name); setEditingName(true); } }}>{initials(displayName)}</button>}
          <input ref={messageInput} aria-label="Message" value={text} onChange={event => setText(event.target.value)} maxLength={MAX_MESSAGE}
            placeholder="Send a message" autoComplete="off" enterKeyHint="send" />
          <button className="composer-send" type="submit" aria-label="Send message" title="Send message" disabled={!text.trim()}><Icon name="send" /></button>
        </div>
        {left <= 40 && <span className="composer-left" data-low={left <= 10 || undefined}>{left} left</span>}
      </form>
      {error && <p className="spectator-error" role="alert">{error}</p>}
    </section>
  );
}

