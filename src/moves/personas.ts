export type AiPersonaId = 'standard' | 'aggressive' | 'positional' | 'teacher';

export interface AiPersona {
  readonly id: AiPersonaId;
  readonly label: string;
  readonly instructionSuffix: string;
}

export const AI_PERSONAS: readonly AiPersona[] = Object.freeze([
  { id: 'standard', label: 'Standard', instructionSuffix: '' },
  {
    id: 'aggressive',
    label: 'Aggressive',
    instructionSuffix: ' Prefer sharp, attacking, enterprising play and tactical complications whenever reasonable.',
  },
  {
    id: 'positional',
    label: 'Positional',
    instructionSuffix: ' Prefer solid structure, piece activity, long-term positional pressure, and clean endgames.',
  },
  {
    id: 'teacher',
    label: 'Teacher',
    instructionSuffix: ' Write your brief plan as an instructive one-sentence coaching explanation of the key idea behind your move.',
  },
]);

const STORAGE_KEY = 'kamkmchess.ai-persona.v1';

export function readAiPersona(): AiPersonaId {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null;
    if (raw === 'standard' || raw === 'aggressive' || raw === 'positional' || raw === 'teacher') return raw;
  } catch { /* ignore */ }
  return 'standard';
}

export function saveAiPersona(id: AiPersonaId): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, id);
  } catch { /* ignore */ }
}

export function personaInstructionSuffix(id: AiPersonaId = readAiPersona()): string {
  return AI_PERSONAS.find(item => item.id === id)?.instructionSuffix ?? '';
}
