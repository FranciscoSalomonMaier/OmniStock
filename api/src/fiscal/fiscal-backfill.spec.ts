import { parseBackfillArgs } from './fiscal-backfill';

describe('parseBackfillArgs', () => {
  const id = '4b0f7a52-6a5e-4c57-9f3e-0b6a4b1f2c11';
  it('only reports unless --apply is given', () => {
    expect(parseBackfillArgs([])).toEqual({ apply: false, connectionId: null });
    expect(parseBackfillArgs(['--connection-id', id, '--apply'])).toEqual({
      apply: true,
      connectionId: id,
    });
  });
  it('rejects unknown or malformed arguments instead of ignoring them', () => {
    for (const args of [
      ['--aply'],
      ['--connection-id'],
      ['--connection-id', 'x'],
    ])
      expect(() => parseBackfillArgs(args)).toThrow('--connection-id');
  });
});
