import React from 'react';
import { RefMessage } from 'src/services/fix/FixMessageRef';
import { BaseClientFixSession } from 'src/services/fix/FixSession';

/**
 * Where reference values ("{ref:...}") can be used: the session whose messages they read, and
 * the message an action was started on, if any. A form provides it to its fields. Fields
 * outside of it (profile header fields, expected messages of a scenario) do not offer references.
 */
export interface MessageRefScopeValue {
    session: BaseClientFixSession;
    context?: RefMessage;
}

export const MessageRefScope = React.createContext<MessageRefScopeValue | undefined>(undefined);
