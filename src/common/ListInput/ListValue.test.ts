import { describe, expect, it } from 'vitest';
import { toListValue } from './ListValue';

describe('toListValue', () => {
    it('keeps the entries a form holds', () => {
        const entries = ['6', 'G'];
        expect(toListValue(entries)).toBe(entries);
    });

    it('splits a value read from the wire at its spaces', () => {
        expect(toListValue('6 G')).toEqual(['6', 'G']);
        expect(toListValue(' 6  G ')).toEqual(['6', 'G']);
        expect(toListValue('6')).toEqual(['6']);
    });

    it('has no entries for an empty or missing value', () => {
        expect(toListValue('')).toEqual([]);
        expect(toListValue('  ')).toEqual([]);
        expect(toListValue(undefined)).toEqual([]);
        expect(toListValue(null)).toEqual([]);
    });
});
