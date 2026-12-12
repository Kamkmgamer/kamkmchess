import { useEffect, useId, useState } from 'react';
import { Button } from '../components/quartz/ui/button';
import { Icon, Bot, Checkmark, Copy } from '../components/quartz/icon';
import { publicConfig } from '../public-config';
import {
  AGENT_CLIENTS, AGENT_LEVELS, DEFAULT_AGENT_PREFERENCES, fetchMcpAvailability, mcpUrl, setupSteps,
  type AgentClient, type AgentColor, type AgentLevel, type AgentOpponent, type AgentPreferences,
} from '../agents/connect';
import { agentRulesUrl } from '../agents/rules';

type Choice<T extends string> = { value: T; label: string };

function Choices<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: readonly Choice<T>[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="agent-choice-row">
      <span id={id} className="agent-choice-label">{label}</span>
      <div className="agent-choices" role="group" aria-labelledby={id}>
        {options.map(option => (
          <Button key={option.value} variant="ghost" size="sm" className="agent-choice" aria-pressed={value === option.value}
            disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</Button>
        ))}
      </div>
    </div>
  );
}

/** Copies text it doesn't show. If the clipboard refuses, the text appears so it can be copied by hand. */
function CopyButton({ label, value }: { label: string; value: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state !== 'copied') return;
    const timer = window.setTimeout(() => setState('idle'), 1600);
    return () => window.clearTimeout(timer);
  }, [state]);
  const copy = () => {
    const write = navigator.clipboard?.writeText(value) ?? Promise.reject(new Error('No clipboard'));
    void write.then(() => setState('copied'), () => setState('failed'));
  };
  return (
    <>
      <Button variant="secondary" size="sm" className="agent-copy" onClick={copy} aria-live="polite">
        <Icon icon={state === 'copied' ? Checkmark : Copy} size={16} />{state === 'copied' ? 'Copied' : label}
      </Button>
      {state === 'failed' && <pre className="agent-copy-fallback" tabIndex={0}>{value}</pre>}
    </>
  );
}

const opponents: readonly Choice<AgentOpponent>[] = [{ value: 'engine', label: 'Stockfish' }, { value: 'human', label: 'Me' }, { value: 'agent', label: 'Another agent' }];
const colors: readonly Choice<AgentColor>[] = [{ value: 'white', label: 'White' }, { value: 'black', label: 'Black' }, { value: 'random', label: 'Random' }];
const levels: readonly Choice<AgentLevel>[] = (Object.keys(AGENT_LEVELS) as AgentLevel[]).map(value => ({ value, label: AGENT_LEVELS[value].label }));

/** Copy-ready prompts that get an agent playing in a minute. */
export function AgentConnect() {
  const [preferences, setPreferences] = useState<AgentPreferences>(DEFAULT_AGENT_PREFERENCES);
  const [client, setClient] = useState<AgentClient>('claude-code');
  const [remote, setRemote] = useState(false);
  const tabsId = useId();

  useEffect(() => {
    let live = true;
    void fetchMcpAvailability(publicConfig.apiBaseUrl).then(available => {
      if (!live || !available) return;
      setRemote(true);
    });
    return () => { live = false; };
  }, []);

  const steps = setupSteps(client, preferences, {
    mcp: remote && publicConfig.apiBaseUrl ? mcpUrl(publicConfig.apiBaseUrl) : null,
    rules: agentRulesUrl(),
  });
  const update = (next: Partial<AgentPreferences>) => setPreferences(current => ({ ...current, ...next }));

  return (
    <section id="agents" className="agents-section page-width" aria-labelledby="agents-heading">
      <div className="agents-intro">
        <h2 id="agents-heading" aria-label="Play with your agent.">Play with<br />your agent.</h2>
        <p>Paste a prompt into your agent, then open the link it sends to watch it play live.</p>
        <p className="agents-direct">Agents: read <a href="/agents/rules">/agents/rules</a>.</p>
      </div>
      <div className="agents-panel">
        <div className="agent-tabs" role="tablist" aria-label="Your agent">
          {AGENT_CLIENTS.map(entry => (
            <Button key={entry.id} id={`${tabsId}-${entry.id}`} role="tab" variant="ghost" size="sm" className="agent-tab"
              aria-selected={client === entry.id} aria-controls={`${tabsId}-panel`} onClick={() => setClient(entry.id)}>
              {entry.label}
            </Button>
          ))}
        </div>
        <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${client}`} className="agent-setup">
          <div className="agent-options">
            <Choices label="Opponent" value={preferences.opponent} options={opponents} onChange={opponent => update({ opponent })} disabled={preferences.askMe} />
            <Choices label="Agent plays" value={preferences.color} options={colors} onChange={color => update({ color })} disabled={preferences.askMe} />
            {preferences.opponent === 'engine' && <Choices label="Stockfish" value={preferences.level} options={levels} onChange={level => update({ level })} disabled={preferences.askMe} />}
            <label className="agent-ask">
              <input type="checkbox" checked={preferences.askMe} onChange={event => update({ askMe: event.target.checked })} />
              <span>Let my agent ask me first</span>
            </label>
          </div>
          <ol className="agent-steps">
            {steps.map(step => (
              <li key={step.text}>
                <p>{step.text}</p>
                {step.copy && <CopyButton label={step.copy.label} value={step.copy.value} />}
              </li>
            ))}
          </ol>
          {!remote && <p className="agent-note"><Icon icon={Bot} size={16} />The MCP server is unavailable. Try again shortly.</p>}
        </div>
      </div>
    </section>
  );
}
