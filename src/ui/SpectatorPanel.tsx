import { useState } from 'react';
import type { FormEvent } from 'react';
import type { HostedGameMeta } from './match-composition.js';
import { conciseError } from './concise-error.js';

/** Must match the server's closed reaction vocabulary. */
const REACTIONS = ['👍', '🔥', '😮', '😂', '❤️', '👏', '♟️'] as const;

/** Live audience count, chat and emoji reactions for a hosted game. */
export function SpectatorPanel({ hosted, defaultName }: { hosted: HostedGameMeta; defaultName: string }) {
  const [name, setName] = useState(defaultName);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const viewers = hosted.spectatorCount();
  const events = hosted.spectatorEvents();
  const displayName = name.trim() || 'Viewer';

  const run = async (action: () => Promise<void>) => {
    setSending(true);
    setError(null);
    try { await action(); return true; }
    catch (failure) { setError(conciseError(failure)); return false; }
    finally { setSending(false); }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const message = text.trim();
    if (!message) return;
    if (await run(() => hosted.postSpectatorMessage(displayName, message))) setText('');
  };

  return (
    <section className="spectator-panel" aria-labelledby="spectator-title">
      <div className="spectator-heading">
        <h3 id="spectator-title">Chat</h3>
        <span className="status-detail">{viewers === 1 ? '1 watching' : `${viewers} watching`}</span>
      </div>
      <ol className="spectator-feed" aria-live="polite">
        {events.length === 0 && <li className="status-detail">No messages yet.</li>}
        {events.map(item => <li key={item.id}>
          <strong>{item.name}</strong>{' '}
          {item.kind === 'reaction' ? <span aria-label={`reacted ${item.emoji}`}>{item.emoji}</span> : <span>{item.text}</span>}
        </li>)}
      </ol>
      <div className="spectator-reactions" role="group" aria-label="React">
        {REACTIONS.map(emoji => <button key={emoji} type="button" className="button" disabled={sending}
          aria-label={`React ${emoji}`} onClick={() => void run(() => hosted.postSpectatorReaction(displayName, emoji))}>{emoji}</button>)}
      </div>
      <form className="spectator-form" onSubmit={event => void submit(event)}>
        <label>Name <input value={name} onChange={event => setName(event.target.value)} placeholder="Viewer" maxLength={40} /></label>
        <label>Message <input value={text} onChange={event => setText(event.target.value)} maxLength={240} /></label>
        <button className="button primary" type="submit" disabled={sending || !text.trim()}>Send</button>
      </form>
      {error && <p className="status-detail" role="alert">{error}</p>}
    </section>
  );
}
