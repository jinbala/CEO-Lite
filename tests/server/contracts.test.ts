import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BITABLE_VARIANTS,
  CONTRACT_REQUIRED,
  CONTRACT_SCHEMAS,
  STATE_VARIANTS,
} from '../../compute/src/server/schemas.js';

const directory = path.join(process.cwd(), 'docs/contracts');

function readContract(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(directory, file), 'utf8')) as Record<string, unknown>;
}

describe('接口契约文件', () => {
  const entries = Object.entries(CONTRACT_SCHEMAS);

  it('契约清单与 README 一致，且不含 bridge-event', () => {
    expect(entries.map(([file]) => file).sort()).toEqual(Object.keys(CONTRACT_REQUIRED).sort());
    expect(entries.map(([file]) => file)).not.toContain('bridge-event.schema.json');
  });

  it.each(entries)('%s 的 required 与 zod schema 一致', (file, entry) => {
    const contract = readContract(file);
    expect(contract['required']).toEqual(CONTRACT_REQUIRED[file]);
    expect(entry.schema.safeParse(entry.sample).success).toBe(true);
    expect(entry.schema.safeParse({}).success).toBe(false);
  });

  it('bitable 契约的三种操作与 zod 分支一致', () => {
    const contract = readContract('bitable.schema.json');
    const definitions = contract['definitions'] as Record<string, { required: string[] }>;
    expect(Object.keys(definitions).sort()).toEqual(BITABLE_VARIANTS.map((v) => v.name).sort());
    for (const variant of BITABLE_VARIANTS) {
      expect(definitions[variant.name]?.required).toEqual(variant.required);
    }
  });

  it('state 契约的三种操作与 zod 分支一致', () => {
    const contract = readContract('state.schema.json');
    const definitions = contract['definitions'] as Record<string, { required: string[] }>;
    expect(Object.keys(definitions).sort()).toEqual(STATE_VARIANTS.map((v) => v.name).sort());
    for (const variant of STATE_VARIANTS) {
      expect(definitions[variant.name]?.required).toEqual(variant.required);
    }
  });
});
