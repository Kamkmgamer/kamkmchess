import { describe, expect, it } from 'vitest';
import { IDBFactory as FakeIDBFactory } from 'fake-indexeddb';
import { indexedDbWorks, installWebStorageFallbacks, MemoryStorage } from './storage-fallback';
import { mixHex } from './theme';

function refusingWindow(): Window {
  const target = {} as Window;
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(target, name, { configurable: true, get() { throw new DOMException('denied', 'SecurityError'); } });
  }
  return target;
}

describe('web storage refused by an in-app browser', () => {
  it('is replaced by storage held in memory', () => {
    const target = refusingWindow();
    expect(installWebStorageFallbacks(target)).toEqual(['localStorage', 'sessionStorage']);
    target.localStorage.setItem('key', 'value');
    expect(target.localStorage.getItem('key')).toBe('value');
    expect(target.sessionStorage.getItem('key')).toBeNull();
  });

  it('is replaced when only writes are refused', () => {
    const target = {} as Window;
    const readOnly = new MemoryStorage();
    readOnly.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
    Object.defineProperty(target, 'localStorage', { configurable: true, value: readOnly });
    Object.defineProperty(target, 'sessionStorage', { configurable: true, value: new MemoryStorage() });
    expect(installWebStorageFallbacks(target)).toEqual(['localStorage']);
  });

  it('is kept when it works', () => {
    const target = {} as Window;
    const own = new MemoryStorage();
    Object.defineProperty(target, 'localStorage', { configurable: true, value: own });
    Object.defineProperty(target, 'sessionStorage', { configurable: true, value: new MemoryStorage() });
    expect(installWebStorageFallbacks(target)).toEqual([]);
    expect(target.localStorage).toBe(own);
  });
});

describe('the IndexedDB probe', () => {
  it('accepts a factory that opens a database', async () => {
    expect(await indexedDbWorks(new FakeIDBFactory())).toBe(true);
  });

  it('refuses a missing factory, a throwing open and an open that never settles', async () => {
    expect(await indexedDbWorks(undefined)).toBe(false);
    const throwing = { open() { throw new DOMException('denied', 'SecurityError'); } } as unknown as IDBFactory;
    expect(await indexedDbWorks(throwing)).toBe(false);
    const pending = { open: () => ({}) } as unknown as IDBFactory;
    expect(await indexedDbWorks(pending, 20)).toBe(false);
  });
});

describe('surface colours for browsers without color-mix()', () => {
  it('mixes two hex colours in sRGB', () => {
    expect(mixHex('#ffffff', '#000000', 0.5)).toBe('#808080');
    expect(mixHex('#eeeeef', '#0a0a0a', 0.11)).toBe('#232323');
    expect(mixHex('#ffffff', '#000000', 1)).toBe('#ffffff');
  });

  it('declines any colour that is not #rrggbb', () => {
    expect(mixHex('oklch(0.5 0.1 200)', '#000000', 0.5)).toBeNull();
    expect(mixHex('#fff', '#000000', 0.5)).toBeNull();
  });
});
