import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileKvStore } from '../../compute/src/core/state/store.js';

let directory: string;
let clock: number;

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'ceo-lite-state-'));
  clock = 1_000;
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function store(): FileKvStore {
  return new FileKvStore({ directory, now: () => clock });
}

describe('FileKvStore', () => {
  it('persists values across instances', async () => {
    await store().put('conversation:ops', { turns: 3 });
    const read = await store().get<{ turns: number }>('conversation:ops');
    expect(read?.value.turns).toBe(3);
    expect(read?.expiresAt).toBeNull();
  });

  it('expires entries by TTL', async () => {
    await store().put('event:1', true, 60);
    clock += 59_000;
    expect(await store().get('event:1')).not.toBeNull();
    clock += 2_000;
    expect(await store().get('event:1')).toBeNull();
  });

  it('only swaps when the expected value matches', async () => {
    await store().put('confirm:c1', 'pending');
    expect(await store().compareAndSwap('confirm:c1', 'pending', 'confirmed')).toBe(true);
    expect(await store().compareAndSwap('confirm:c1', 'pending', 'confirmed')).toBe(false);
    expect((await store().get<string>('confirm:c1'))?.value).toBe('confirmed');
  });

  it('serializes concurrent swaps so only one wins', async () => {
    const shared = store();
    await shared.put('confirm:c2', 'pending');
    const [first, second] = await Promise.all([
      shared.compareAndSwap('confirm:c2', 'pending', 'confirmed'),
      shared.compareAndSwap('confirm:c2', 'pending', 'confirmed'),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
  });

  it('deletes and sweeps expired entries', async () => {
    await store().put('a', 1);
    await store().put('b', 2, 1);
    expect(await store().delete('a')).toBe(true);
    expect(await store().delete('a')).toBe(false);
    clock += 2_000;
    expect(await store().sweep()).toBe(1);
  });
});
