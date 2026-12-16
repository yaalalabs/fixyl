import type { ICombinedSimpleModel, TextFilterModel } from 'ag-grid-community';
import type { MessageDirection } from 'src/common/DirectionIcon/DirectionIcon';

/** The value of the direction column for a received and for a sent message. */
export const DIRECTION_IN: MessageDirection = 'IN';
export const DIRECTION_OUT: MessageDirection = 'OUT';

/**
 * The filter of the direction column for the "Input" and "Output" switches.
 * A switch that is off hides its direction: "Input" the received messages, "Output" the sent ones.
 * With both on there is no filter, with both off no message passes.
 */
export const getDirectionFilter = (input: boolean, output: boolean): TextFilterModel | ICombinedSimpleModel<TextFilterModel> | null => {
  const hidden: TextFilterModel[] = [];
  if (!input) {
    hidden.push({ filterType: 'text', type: 'notEqual', filter: DIRECTION_IN });
  }
  if (!output) {
    hidden.push({ filterType: 'text', type: 'notEqual', filter: DIRECTION_OUT });
  }

  if (hidden.length === 0) {
    return null;
  }

  return hidden.length === 1 ? hidden[0] : { filterType: 'text', operator: 'AND', conditions: hidden };
}
