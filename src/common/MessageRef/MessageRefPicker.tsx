import React, { useEffect, useRef, useState } from 'react';
import { Button, Input, Radio, Select } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import { ModalBox } from 'src/common/Modal/ModalBox';
import {
    ANY_MESSAGE, findRefMessage, formatMessageRef, MessageRef, MessageRefCondition, parseMessageRef, RefDirection, RefMessage
} from 'src/services/fix/FixMessageRef';
import { getRefFieldOptions, listMessageNames, listRefFieldNames, listRefMessages, RefFieldOption } from 'src/services/fix/FixMessageRefOptions';
import { getRefFailureText } from 'src/services/fix/FixSession';
import { LM } from 'src/translations/language-manager';
import { MessageRefScopeValue } from './MessageRefScope';
import { RefMessageLabel } from './RefMessageLabel';
import './MessageRef.scss';

const getIntlMessage = (msg: string, options?: any) => {
    return LM.getMessage(`message_ref.${msg}`, options);
}

/** "Exactly this message" is written as a condition on the sequence number. */
const SEQUENCE_FIELD = "MsgSeqNum";
const SEQUENCE_TAG = "34";
const MAX_LISTED_MESSAGES = 200;

/** The message type that was picked last. The next pick starts with it. */
let lastPickedMessage: string | undefined;

interface Draft {
    message?: string;
    direction?: RefDirection;
    conditions: MessageRefCondition[];
    field?: string;
    occurrence: number;
    /** The reference as text. Follows the choices above, and can be typed. */
    text: string;
}

const isSequenceCondition = ({ field }: MessageRefCondition) => field === SEQUENCE_FIELD || field === SEQUENCE_TAG;
const messageKey = (msg: { direction: RefDirection, sequence: number | string }) => `${msg.direction}:${msg.sequence}`;

const toText = (draft: Omit<Draft, "text">): string => {
    return draft.message && draft.field ? formatMessageRef(draft as MessageRef) : "";
}

const toDraft = (value: string | undefined, message: string | undefined, field: string | undefined): Draft => {
    const ref = parseMessageRef(value);
    if (ref && value) {
        return { ...ref, text: value };
    }

    const draft = { message, conditions: [], field, occurrence: 1 };
    return { ...draft, text: toText(draft) };
}

interface MessageRefPickerProps {
    scope: MessageRefScopeValue;
    /** The reference to change, if the field has one. */
    value?: string;
    /** The field the value is for. The field of the same name is chosen first. */
    fieldName?: string;
    onSelect: (ref: string) => void;
    onCancel: () => void;
}

/**
 * Builds a reference value by pointing at it: the message type, "the latest" or one exact
 * message of the session, and the field. The fields are listed with the values of the message
 * that the reference reads from at the moment.
 */
export const MessageRefPicker = ({ scope, value, fieldName, onSelect, onCancel }: MessageRefPickerProps) => {
    const { session, context } = scope;
    const fieldNamesOf = (name?: string) => {
        return listRefFieldNames(!name || name === ANY_MESSAGE ? undefined : session.getMessageDef(name), session.getHeaderFields());
    }
    // The field of the same name, when the message has one: QuoteID of the order from QuoteID of the quote.
    const sameField = (name?: string, current?: string) => {
        const names = Array.from(fieldNamesOf(name).values());
        return [current, fieldName].find(candidate => !!candidate && names.includes(candidate));
    }

    const [draft, setDraft] = useState<Draft>(() => {
        const first = context?.msg.name ?? lastPickedMessage;
        return toDraft(value, first, first ? sameField(first) : undefined);
    });
    const [search, setSearch] = useState("");
    const chosenRow = useRef<HTMLDivElement>(null);

    const source = session.getRefSource(context);
    const { message, direction, conditions, field, occurrence, text } = draft;
    const anyMessage = message === ANY_MESSAGE;
    const pinned = conditions.find(isSequenceCondition);
    const valid = !!parseMessageRef(text);

    const update = (change: Partial<Omit<Draft, "text">>) => {
        const next = { message, direction, conditions, field, occurrence, ...change };
        setDraft({ ...next, text: toText(next) });
    }

    const onTextChanged = (newText: string) => {
        const ref = parseMessageRef(newText);
        setDraft(ref ? { ...ref, text: newText } : { ...draft, text: newText });
    }

    const onMessageChanged = (name: string) => {
        // A sequence number belongs to the message type it was picked for.
        update({ message: name, direction: undefined, conditions: [], field: sameField(name, field), occurrence: 1 });
    }

    const onPinChanged = (candidate?: RefMessage) => {
        const others = conditions.filter(condition => !isSequenceCondition(condition));
        if (!candidate) {
            return update({ direction: undefined, conditions: others });
        }

        update({ direction: candidate.direction, conditions: [...others, { field: SEQUENCE_FIELD, value: String(candidate.sequence) }] });
    }

    const tagOfField = (name?: string) => name && (/^\d+$/.test(name) ? name : session.getFieldDef(name)?.number);

    const messageNames = () => {
        const seen = listMessageNames(source.history);
        const others = session.getAllMessageDefs().map(def => def.name).filter(name => !seen.includes(name)).sort();
        return { seen, others };
    }

    // The messages of the session that "exactly this one" can point at. A sequence number that
    // was used twice (after a reset) stands for the newest message that has it.
    const candidates = message && !anyMessage ? listRefMessages(source.history, message, MAX_LISTED_MESSAGES)
        .filter((candidate, index, all) => all.findIndex(other => messageKey(other) === messageKey(candidate)) === index) : [];
    const fieldTag = tagOfField(field);
    const valueIn = (candidate: RefMessage) => {
        return fieldTag ? getRefFieldOptions(new Map(), candidate, () => undefined)
            .find(option => option.tag === fieldTag && option.occurrence === occurrence)?.value : undefined;
    }

    const sample = message ? findRefMessage({ message, direction, conditions }, source) : undefined;
    const fieldNames = fieldNamesOf(message);
    const needle = search.trim().toLowerCase();
    const options = getRefFieldOptions(fieldNames, sample, tag => session.getFieldDefByTag(tag)?.name)
        .filter(option => !needle || option.name.toLowerCase().includes(needle) || option.tag.includes(needle)
            || (option.value ?? "").toLowerCase().includes(needle));

    const isChosen = (option: RefFieldOption) => option.tag === fieldTag && option.occurrence === occurrence;
    const resolution = valid ? session.resolveMessageRef(text, context) : undefined;
    const { seen, others } = messageNames();

    // The chosen field stays in sight when the list changes to another message.
    const sampleKey = sample && messageKey(sample);
    useEffect(() => {
        chosenRow.current?.scrollIntoView({ block: "nearest" });
    }, [sampleKey, message]);

    const confirm = (ref: string) => {
        if (parseMessageRef(ref)) {
            lastPickedMessage = parseMessageRef(ref)?.message ?? lastPickedMessage;
            onSelect(ref);
        }
    }

    return <ModalBox visible closable title={getIntlMessage("picker_title")} width={620} className="message-ref-picker" onClose={onCancel}>
        <div className="picker-row">
            <div className="picker-label">{getIntlMessage("picker_message")}</div>
            <Select showSearch value={message} placeholder={getIntlMessage("picker_message_placeholder")} onChange={onMessageChanged}
                className="picker-message" optionFilterProp="label" dropdownClassName="message-ref-picker-dropdown">
                <Select.Option value={ANY_MESSAGE} label={getIntlMessage("picker_any_message")}>{getIntlMessage("picker_any_message")}</Select.Option>
                {seen.length > 0 && <Select.OptGroup label={getIntlMessage("picker_in_session")}>
                    {seen.map(name => <Select.Option key={name} value={name} label={name}>{name}</Select.Option>)}
                </Select.OptGroup>}
                <Select.OptGroup label={getIntlMessage("picker_in_dictionary")}>
                    {others.map(name => <Select.Option key={name} value={name} label={name}>{name}</Select.Option>)}
                </Select.OptGroup>
            </Select>
        </div>

        {message && !anyMessage && <div className="picker-row">
            <div className="picker-label">{getIntlMessage("picker_from")}</div>
            <Radio.Group value={pinned ? "exact" : "latest"} className="picker-from"
                onChange={event => onPinChanged(event.target.value === "exact" ? (sample ?? candidates[0]) : undefined)}>
                <Radio value="latest">{getIntlMessage("picker_latest", { msg: message })}</Radio>
                <Radio value="exact" disabled={candidates.length === 0}>{getIntlMessage("picker_exact")}</Radio>
                <Select className="picker-exact" disabled={candidates.length === 0} placeholder={getIntlMessage("picker_exact_placeholder")}
                    value={pinned && direction ? messageKey({ direction, sequence: pinned.value }) : undefined}
                    dropdownMatchSelectWidth={false} dropdownClassName="message-ref-picker-dropdown"
                    onChange={(key: string) => onPinChanged(candidates.find(candidate => messageKey(candidate) === key))}>
                    {candidates.map(candidate => {
                        const candidateValue = valueIn(candidate);
                        return <Select.Option key={messageKey(candidate)} value={messageKey(candidate)}>
                            <RefMessageLabel message={candidate} withName={false} />
                            {candidateValue !== undefined && <span className="picker-candidate-value">{field} = {candidateValue}</span>}
                        </Select.Option>
                    })}
                </Select>
            </Radio.Group>
        </div>}

        {message && <div className="picker-hint">
            {anyMessage ? getIntlMessage("picker_hint_any") : pinned ? getIntlMessage("picker_hint_exact") : getIntlMessage("picker_hint_latest", { msg: message })}
        </div>}

        <Input className="picker-search" allowClear prefix={<SearchOutlined />} placeholder={getIntlMessage("picker_search")}
            value={search} onChange={event => setSearch(event.target.value)} />
        <div className="picker-fields">
            <div className="picker-field-row picker-field-header">
                <div>{getIntlMessage("picker_field")}</div>
                <div>{sample ? <React.Fragment>{getIntlMessage("picker_value_in")} <RefMessageLabel message={sample} /></React.Fragment> : getIntlMessage("picker_value")}</div>
            </div>
            <div className="picker-field-list">
                {options.length === 0 && <div className="picker-no-fields">{getIntlMessage("picker_no_fields")}</div>}
                {options.map(option => <div key={`${option.tag}:${option.occurrence}`} ref={isChosen(option) ? chosenRow : undefined}
                    className={`picker-field-row ${isChosen(option) ? "chosen" : ""} ${option.value === undefined ? "not-in-message" : ""}`}
                    onClick={() => update({ field: option.name, occurrence: option.occurrence })}
                    onDoubleClick={() => confirm(toText({ message, direction, conditions, field: option.name, occurrence: option.occurrence }))}>
                    <div>{option.name}<span className="field-number">[{option.tag}]</span>
                        {option.occurrence > 1 && <span className="field-occurrence">#{option.occurrence}</span>}</div>
                    <div>{option.value ?? ""}</div>
                </div>)}
            </div>
        </div>

        <div className="picker-row picker-result">
            <div className="picker-label">{getIntlMessage("picker_reference")}</div>
            <Input value={text} placeholder="{ref:Quote.QuoteID}" onChange={event => onTextChanged(event.target.value)}
                onPressEnter={() => confirm(text)} />
        </div>
        <div className={`picker-preview ${resolution && resolution.value === undefined ? "unresolved" : ""}`}>
            {!text && getIntlMessage("picker_choose_field")}
            {text && !valid && getRefFailureText("syntax")}
            {resolution && (resolution.value !== undefined && resolution.from
                ? <React.Fragment>{getIntlMessage("preview", { value: resolution.value })} <RefMessageLabel message={resolution.from} /></React.Fragment>
                : getIntlMessage("picker_no_value_yet", { reason: getRefFailureText(resolution.failure ?? "no_value") }))}
        </div>

        <div className="modal-actions modal-footer">
            <Button type="ghost" onClick={onCancel}>{getIntlMessage("picker_cancel")}</Button>
            <Button type="primary" disabled={!valid} onClick={() => confirm(text)}>{getIntlMessage("picker_ok")}</Button>
        </div>
    </ModalBox>
}
