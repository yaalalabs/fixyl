import { ArrowDownOutlined, ArrowUpOutlined } from '@ant-design/icons';
import React from 'react';
import './DirectionIcon.scss';

export type MessageDirection = "IN" | "OUT";

/** Marks a message as received (arrow down) or sent (arrow up), as the message stream does. */
export const DirectionIcon = ({ direction }: { direction: MessageDirection }) => {
    return direction === "IN" ? <ArrowDownOutlined className="direction-icon in" /> : <ArrowUpOutlined className="direction-icon out" />;
}
