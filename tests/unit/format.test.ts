import { describe, expect, it } from 'vitest';
import { formatDate, initialsOf } from '@/lib/format';

describe('format helpers', () => {
  it('computes initials from display names', () => {
    expect(initialsOf('Saif Ahmad')).toBe('SA');
    expect(initialsOf('Together')).toBe('T');
    expect(initialsOf('   ')).toBe('?');
  });

  it('formats ISO dates and handles invalid values', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDate('not-a-date')).toBe('—');
    expect(formatDate('2026-12-30T00:00:00Z')).toContain('2026');
  });
});
