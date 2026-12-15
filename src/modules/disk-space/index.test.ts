import { describe, expect, it } from 'vitest';

import { decideDiskNotice, parseWarnGb } from './index.js';

const HOUR = 60 * 60_000;

describe('decideDiskNotice', () => {
  it('warns once when space drops below the line, then waits 6 hours to repeat', () => {
    const first = decideDiskNotice(10, 15, { low: false, lastWarnAt: 0 }, 1_000);
    expect(first.notice).toBe('low');
    expect(decideDiskNotice(9, 15, first.state, 1_000 + 5 * HOUR).notice).toBeNull();
    expect(decideDiskNotice(9, 15, first.state, 1_000 + 6 * HOUR).notice).toBe('low');
  });

  it('says once when space recovers, and stays quiet while healthy', () => {
    const recovered = decideDiskNotice(30, 15, { low: true, lastWarnAt: 0 }, 1_000);
    expect(recovered.notice).toBe('recovered');
    expect(decideDiskNotice(30, 15, recovered.state, 2_000).notice).toBeNull();
  });
});

describe('parseWarnGb', () => {
  it('defaults to 15 and ignores junk', () => {
    expect(parseWarnGb(undefined)).toBe(15);
    expect(parseWarnGb('abc')).toBe(15);
    expect(parseWarnGb('0')).toBe(15);
    expect(parseWarnGb('25')).toBe(25);
  });
});
