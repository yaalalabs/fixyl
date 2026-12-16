import { describe, expect, it } from 'vitest';
import { DIRECTION_IN, DIRECTION_OUT, getDirectionFilter } from './DirectionFilter';

const hide = (direction: string) => ({ filterType: 'text', type: 'notEqual', filter: direction });

describe('getDirectionFilter', () => {
  it('does not filter while both switches are on', () => {
    expect(getDirectionFilter(true, true)).toBeNull();
  });

  it('hides the received messages when "Input" is off', () => {
    expect(getDirectionFilter(false, true)).toEqual(hide(DIRECTION_IN));
  });

  it('hides the sent messages when "Output" is off', () => {
    expect(getDirectionFilter(true, false)).toEqual(hide(DIRECTION_OUT));
  });

  it('hides both directions when both switches are off', () => {
    expect(getDirectionFilter(false, false)).toEqual({
      filterType: 'text', operator: 'AND', conditions: [hide(DIRECTION_IN), hide(DIRECTION_OUT)]
    });
  });
});
