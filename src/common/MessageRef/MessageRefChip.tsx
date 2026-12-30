import React, { useEffect, useState } from 'react';
import { Tooltip } from 'antd';
import { FixSessionEventType, getRefFailureText } from 'src/services/fix/FixSession';
import { LM } from 'src/translations/language-manager';
import { ArrowRightOutlined } from '@ant-design/icons';
import { MessageRefScopeValue } from './MessageRefScope';
import { RefMessageLabel } from './RefMessageLabel';
import './MessageRef.scss';

/** What a reference value would send right now. Follows the messages of the session. */
export const useRefResolution = (scope: MessageRefScopeValue, ref: string) => {
    const [, setMessageCount] = useState(0);
    const { session } = scope;

    useEffect(() => {
        const sub = session.getFixEventObservable().subscribe(event => {
            if (event.event === FixSessionEventType.DATA) {
                setMessageCount(count => count + 1);
            }
        });

        return () => sub.unsubscribe();
    }, [session]);

    return session.resolveMessageRef(ref, scope.context);
}

/** A field that holds a reference value: the reference, and the value it stands for at the moment. */
export const MessageRefChip = ({ value, scope, onEdit }: { value: string, scope: MessageRefScopeValue, onEdit: () => void }) => {
    const resolution = useRefResolution(scope, value);
    const resolved = resolution.value !== undefined && resolution.from;
    const failure = getRefFailureText(resolution.failure ?? "no_value");
    const detail = resolved
        ? <React.Fragment>{LM.getMessage("message_ref.preview", { value: resolution.value })} <RefMessageLabel message={resolved} /></React.Fragment>
        : failure;

    return <Tooltip title={<div className="message-ref-tooltip"><div>{value}</div><div>{detail}</div></div>}>
        <div className={`custom-field message-ref-chip ${resolved ? "" : "unresolved"}`} onClick={onEdit}>
            <span className="ref-text">{value}</span>
            <span className="ref-value"><ArrowRightOutlined /> {resolved ? resolution.value : failure}</span>
        </div>
    </Tooltip>
}
