import { describe, expect, it } from 'vitest';
import { diffLines } from './diff';

describe('local diff', () => {
  it('marks added and removed lines while preserving equal lines', () => {
    expect(diffLines('one\ntwo', 'one\nthree')).toEqual([
      { kind: 'equal', text: 'one' },
      { kind: 'removed', text: 'two' },
      { kind: 'added', text: 'three' }
    ]);
  });
});
