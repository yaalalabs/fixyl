import React from 'react';
import { RefMessage } from 'src/services/fix/FixMessageRef';
import { transformDate } from 'src/utils/utils';
import { DirectionIcon } from '../DirectionIcon/DirectionIcon';
import './MessageRef.scss';

/** A message as the message stream shows it: direction, name, sequence number and time. */
export const RefMessageLabel = ({ message, withName = true }: { message: RefMessage, withName?: boolean }) => {
    return <span className="ref-message-label">
        <DirectionIcon direction={message.direction} />
        {withName && <span className="ref-message-name">{message.msg.name}</span>}
        <span>#{message.sequence}</span>
        {message.timestamp !== undefined && <span>{transformDate(message.timestamp, "HH:mm:ss")}</span>}
    </span>
}
