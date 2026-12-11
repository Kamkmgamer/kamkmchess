/** The first letter of a public name, for the face of an avatar. */
export function profileInitial(name: string | null | undefined): string {
  const trimmed = (name ?? '').trim();
  if (trimmed.length === 0) return '';
  const first = Array.from(trimmed)[0] ?? '';
  return /\p{L}|\p{N}/u.test(first) ? first.toLocaleUpperCase() : '';
}
