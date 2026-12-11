import { describe, expect, it } from 'vitest';
import {
  classifyByFileName,
  collectNewSkc,
  hashBytes,
  isZipFileName,
  shouldOverwrite,
} from '../../compute/src/modules/import/protect.js';

describe('classifyByFileName', () => {
  it('recognises the four prefixes without relying on the extension', () => {
    expect(classifyByFileName('店铺日汇总_20261210.xlsx').kind).toBe('shopDaily');
    expect(classifyByFileName('平台利润_20261210_101010.xlsx').kind).toBe('platformProfit');
    expect(classifyByFileName('销量统计_20261203-20261209.xlsx').kind).toBe('salesStats');
    expect(classifyByFileName('库存全量_20261210.zip').kind).toBe('inventory');
    // 真实导出偶尔是 .xls 或在文件名后加备注；前缀一致就收。
    expect(classifyByFileName('店铺日汇总_20261210.xls').kind).toBe('shopDaily');
    expect(classifyByFileName('库存全量_20261210_补传.ZIP').kind).toBe('inventory');
  });

  it('ignores directories and returns the base name with the export date', () => {
    const result = classifyByFileName('D:\\店小秘导出\\平台利润_20261210_091500.xlsx');
    expect(result.kind).toBe('platformProfit');
    expect(result.fileName).toBe('平台利润_20261210_091500.xlsx');
    expect(result.prefix).toBe('平台利润_');
    expect(result.exportDate).toBe('2026-12-10');
    expect(result.reason).toBeNull();
  });

  it('rejects unknown prefixes with an explicit reason', () => {
    const result = classifyByFileName('订单明细_20261210.xlsx');
    expect(result.kind).toBe('unknown');
    expect(result.prefix).toBeNull();
    expect(result.reason).toContain('店铺日汇总_');
    expect(result.reason).toContain('库存全量_');
    expect(result.reason).toContain('订单明细_20261210.xlsx');
  });

  it('no longer accepts a bare .zip as an inventory file', () => {
    const result = classifyByFileName('20261210.zip');
    expect(result.kind).toBe('unknown');
    expect(result.reason).not.toBeNull();
  });

  it('reports a missing file name and ignores macOS resource files', () => {
    expect(classifyByFileName('').reason).toContain('缺少文件名');
    const hidden = classifyByFileName('__MACOSX/.DS_Store');
    expect(hidden.kind).toBe('unknown');
    expect(hidden.reason).toContain('系统隐藏文件');
  });

  it('returns a null export date when the name has none', () => {
    const result = classifyByFileName('店铺日汇总_无日期.xlsx');
    expect(result.kind).toBe('shopDaily');
    expect(result.exportDate).toBeNull();
  });

  it('takes the longest matching prefix', () => {
    // 两个前缀不会同时出现，但更长的前缀必须优先于任何更短的前缀。
    expect(classifyByFileName('库存全量_20261210.zip').prefix).toBe('库存全量_');
    expect(classifyByFileName('店铺日汇总_20261210.xlsx').prefix).toBe('店铺日汇总_');
  });
});

describe('shouldOverwrite', () => {
  it('allows writing when no data exists yet', () => {
    expect(shouldOverwrite(null, '2026-12-10')).toBe(true);
    expect(shouldOverwrite(null, null)).toBe(true);
  });

  it('never lets an older export overwrite newer data', () => {
    expect(shouldOverwrite('2026-12-10', '2026-12-09')).toBe(false);
    expect(shouldOverwrite('2026-12-10', '2026-12-01')).toBe(false);
  });

  it('treats the same export date as idempotent', () => {
    expect(shouldOverwrite('2026-12-10', '2026-12-10')).toBe(true);
  });

  it('lets a newer export overwrite older data', () => {
    expect(shouldOverwrite('2026-12-09', '2026-12-10')).toBe(true);
  });

  it('does not overwrite when the incoming export date is unknown', () => {
    expect(shouldOverwrite('2026-12-10', null)).toBe(false);
    expect(shouldOverwrite('2026-12-10', '')).toBe(false);
  });
});

describe('collectNewSkc', () => {
  it('returns SKCs missing from the product master, in order and without duplicates', () => {
    const rows = [{ skc: 'A-1' }, { skc: 'B-2' }, { skc: 'A-1' }, { skc: ' C-3 ' }];
    const master = [{ skc: 'B-2' }, { skc: 'Z-9' }];
    expect(collectNewSkc(rows, master)).toEqual(['A-1', 'C-3']);
  });

  it('returns nothing when every SKC is known or empty', () => {
    expect(collectNewSkc([{ skc: 'A-1' }, { skc: '' }], [{ skc: 'A-1' }])).toEqual([]);
  });

  it('treats a fresh master as requiring every distinct SKC', () => {
    expect(collectNewSkc([{ skc: 'A-1' }, { skc: 'A-1' }, { skc: 'B-2' }], [])).toEqual([
      'A-1',
      'B-2',
    ]);
  });
});

describe('hashBytes', () => {
  it('hashes the same bytes to the same digest', () => {
    const first = hashBytes(Buffer.from('hello'));
    const second = hashBytes(new Uint8Array(Buffer.from('hello')));
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
  });

  it('changes the digest when contents change', () => {
    expect(hashBytes(Buffer.from('hello'))).not.toBe(hashBytes(Buffer.from('hello!')));
  });

  it('ignores member order but not member names or contents', () => {
    const members = [
      { name: 'b.xlsx', content: Buffer.from('two') },
      { name: 'a.xlsx', content: Buffer.from('one') },
    ];
    const zip = Buffer.from('PK-not-really');
    const [first, second] = members;
    if (first === undefined || second === undefined)
      throw new Error('fixture must have two members');
    expect(hashBytes(zip, members)).toBe(hashBytes(zip, [...members].reverse()));
    expect(hashBytes(zip, members)).not.toBe(
      hashBytes(zip, [{ ...first, name: 'c.xlsx' }, second]),
    );
    expect(hashBytes(zip, members)).not.toBe(
      hashBytes(zip, [first, { ...second, content: Buffer.from('uno') }]),
    );
  });

  it('gives the same hash for a re-zipped archive with identical contents', () => {
    const members = [{ name: '库存全量_20261210_part-1.xlsx', content: Buffer.from('rows') }];
    expect(hashBytes(Buffer.from('zip-v1'), members)).toBe(
      hashBytes(Buffer.from('zip-v2-different-bytes'), members),
    );
  });
});

describe('isZipFileName', () => {
  it('detects .zip case-insensitively and ignores directories', () => {
    expect(isZipFileName('库存全量_20261210.zip')).toBe(true);
    expect(isZipFileName('C:/tmp/库存全量_20261210.ZIP')).toBe(true);
    expect(isZipFileName('库存全量_20261210.xlsx')).toBe(false);
    expect(isZipFileName('')).toBe(false);
  });
});
