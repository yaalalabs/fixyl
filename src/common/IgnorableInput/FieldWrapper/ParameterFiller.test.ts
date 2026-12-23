import { describe, expect, it } from 'vitest';
import { GET_REGEX, INCR_REGEX, SET_REGEX, getParameterName } from './ParameterFiller';

describe('getParameterName', () => {
    it('reads the parameter name of each filler', () => {
        expect(getParameterName('{get:OrderId}', GET_REGEX)).toBe('OrderId');
        expect(getParameterName('{set:OrderId}', SET_REGEX)).toBe('OrderId');
        expect(getParameterName('{incr:ORD}', INCR_REGEX)).toBe('ORD');
    });

    it('gives the same name every time it is asked for the same value', () => {
        // The value menu asks on every render, and React renders twice under StrictMode.
        for (let call = 1; call <= 4; call++) {
            expect(getParameterName('{get:OrderId}', GET_REGEX)).toBe('OrderId');
            expect(getParameterName('{set:OrderId}', SET_REGEX)).toBe('OrderId');
            expect(getParameterName('{incr:ORD}', INCR_REGEX)).toBe('ORD');
        }
    });

    it('is not affected by the value of another field', () => {
        expect(getParameterName('{incr:a much longer parameter name}', INCR_REGEX)).toBe('a much longer parameter name');
        expect(getParameterName('{incr:ORD}', INCR_REGEX)).toBe('ORD');
    });

    it('trims the name', () => {
        expect(getParameterName('{incr: ORD }', INCR_REGEX)).toBe('ORD');
    });

    it('is empty when the value is not that filler', () => {
        expect(getParameterName('{set:ORD}', INCR_REGEX)).toBe('');
        expect(getParameterName('{incr:', INCR_REGEX)).toBe('');
        expect(getParameterName('ORD-1', INCR_REGEX)).toBe('');
        expect(getParameterName('', INCR_REGEX)).toBe('');
        expect(getParameterName(undefined, INCR_REGEX)).toBe('');
    });
});
