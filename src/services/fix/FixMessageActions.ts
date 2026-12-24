/**
 * Messages that follow from one message of the session: a cancel or a modify request for an
 * order, or a copy to edit and send again. The message stream's context menu opens them in a
 * form, with the source message as the context of their reference values.
 */
import { FixComplexType, FixFieldDef, FixFieldValueFiller, isFieldFiller } from "./FixDefs";
import { ANY_MESSAGE, formatMessageRef, isMessageRef, listWireFields, RefMessage, WireField } from "./FixMessageRef";

export type OrderFollowUp = "cancel" | "replace";

const FOLLOW_UP_MSG_TYPE: { [kind in OrderFollowUp]: string } = { cancel: "F", replace: "G" };
/** Carry a ClOrdID, but it is the one of a cancel request: OrderCancelRequest and OrderCancelReject. */
const NOT_AN_ORDER = ["F", "9"];
const EXECUTION_REPORT = "8";
/**
 * Sent under a ClOrdID of their own, which the execution reports of the order then carry:
 * NewOrderSingle, OrderCancelReplaceRequest, NewOrderMultileg and MultilegOrderCancelReplace.
 */
const ORDER_REQUESTS = ["D", "G", "AB", "AC"];
const MSG_TYPE = "35", CL_ORD_ID = "11", ORIG_CL_ORD_ID = "41", TRANSACT_TIME = "60";
const SOH = String.fromCharCode(1);
/** The free text of the source says nothing about the new request: Text, EncodedTextLen, EncodedText. */
const NOT_COPIED = ["58", "354", "355"];
const DATE_TYPES = ["utctimestamp", "monthyear", "utcdateonly", "utctimeonly"];

/**
 * A variable that a field of a sent message had in place of a value: {auto-gen}, {get:name},
 * {set:name} or {incr:name}. The field is named by its tag and, for a field of a repeating
 * group, by its position among the fields with that tag, in the order they went on the wire.
 */
export interface SentVariable {
    tag: string;
    occurrence: number;
    variable: string;
}

/** The variables of a sent message: those of its body and of its own header fields, by name. */
export interface SentVariables {
    body: SentVariable[];
    header: { [name: string]: string };
}

/** A message of the session, with the variables it was sent with if it was sent from here. */
export interface ActionSource extends RefMessage {
    variables?: SentVariables;
}

/** The part of a session that the actions need. */
export interface MessageActionSession {
    getAllMessageDefs(): FixComplexType[];
    projectMessage(fixMsg: string, targetName: string): FixComplexType | undefined;
    decodeFixMessage(fixMsg: string): FixComplexType | undefined;
    getEventHistory(): ReadonlyArray<{ data?: ActionSource }>;
}

/** True for a value that is worked out from a parameter or generated when the message is sent. */
export const isVariable = (value: any): value is string => isFieldFiller(value) && !isMessageRef(value);

/**
 * Calls back for every field of the message that goes on the wire, in the order of the
 * encoder. A field of a repeating group is found by counting: its n-th value in the message
 * is its n-th occurrence on the wire.
 */
const eachValue = (def: FixComplexType, value: any, visit: (field: FixFieldDef, holder: any, occurrence: number) => void,
    seen = new Map<string, number>()) => {
    def.getFieldOrder().forEach(({ name, type }) => {
        const current = value?.[name];
        if (current === undefined) {
            return;
        }

        const field = def.fields.get(name)?.def;
        const component = def.components.get(name);
        const group = def.groups.get(name);
        if (type === "field" && field) {
            const occurrence = (seen.get(field.number) ?? 0) + 1;
            seen.set(field.number, occurrence);
            visit(field, value, occurrence);
        } else if (type === "component" && component) {
            eachValue(component, current, visit, seen);
        } else if (type === "group" && group && Array.isArray(current)) {
            current.forEach(entry => eachValue(group, entry, visit, seen));
        }
    });
}

/**
 * The variables in the values of a message that is about to be sent. The session keeps them
 * with the sent message, so that a request that follows from it can use them again.
 */
export const collectVariables = (msg: FixComplexType): SentVariables | undefined => {
    const body: SentVariable[] = [];
    eachValue(msg, msg.getValue(), (field, holder, occurrence) => {
        if (isVariable(holder[field.name])) {
            body.push({ tag: field.number, occurrence, variable: holder[field.name] });
        }
    });

    const header: { [name: string]: string } = {};
    const overrides = msg.getHeaderOverrides() ?? {};
    Object.keys(overrides).filter(name => isVariable(overrides[name])).forEach(name => header[name] = overrides[name]);
    return body.length > 0 || Object.keys(header).length > 0 ? { body, header } : undefined;
}

const firstValue = (fields: WireField[], tag: string): string | undefined => {
    return fields.find(field => field.tag === tag)?.value;
}

const topLevelFieldName = (def: FixComplexType, tag: string): string | undefined => {
    return Array.from(def.fields.values()).find(field => field.def.number === tag)?.def.name;
}

const isOnWire = (wire: WireField[], tag: string, occurrence: number, value: any) => {
    return wire.some(field => field.tag === tag && field.occurrence === occurrence && field.value === value);
}

/**
 * The forms read a date into a date picker in local time and write it back in UTC without
 * milliseconds, which changes a value that came from the wire. So a date is replaced by a
 * reference to the source message, which sends the value as it was.
 */
const keepDatesExact = (def: FixComplexType, value: any, wire: WireField[]) => {
    eachValue(def, value, (field, holder, occurrence) => {
        const current = holder[field.name];
        if (current !== "" && DATE_TYPES.includes(field.type.toLowerCase()) && isOnWire(wire, field.number, occurrence, current)) {
            holder[field.name] = formatMessageRef({ message: ANY_MESSAGE, field: field.name, occurrence, conditions: [] });
        }
    });
}

const sentMsgType = (msg: ActionSource) => {
    return msg.direction === "OUT" ? firstValue(listWireFields(msg.fixMsg), MSG_TYPE) : undefined;
}

/** True for an order or a modify request that this side sent. */
const isSentOrder = (msg: ActionSource) => {
    return ORDER_REQUESTS.includes(sentMsgType(msg) ?? "");
}

/** True for a request that this side sent: any sent message but an execution report. */
const isSentRequest = (msg: ActionSource) => {
    const msgType = sentMsgType(msg);
    return msgType !== undefined && msgType !== EXECUTION_REPORT;
}

/**
 * The message that a follow-up of the source goes back to, for its variables and its route:
 * the newest order or modify request that was sent with the ClOrdID of the source, which is
 * the source itself when it is one. A request of another type that was sent with that ClOrdID
 * only names the order, so it is not taken for it.
 */
const findOrigin = (session: MessageActionSession, source: ActionSource, wire: WireField[]): ActionSource | undefined => {
    if (isSentOrder(source)) {
        return source;
    }

    const clOrdId = firstValue(wire, CL_ORD_ID);
    const history = session.getEventHistory();
    for (let i = history.length - 1; clOrdId && i >= 0; i--) {
        const sent = history[i].data;
        // The text test spares the parsing of every heartbeat of a long session.
        if (sent && sent.fixMsg.includes(`${SOH}${CL_ORD_ID}=${clOrdId}${SOH}`) && isSentOrder(sent)
            && firstValue(listWireFields(sent.fixMsg), CL_ORD_ID) === clOrdId) {
            return sent;
        }
    }

    // A request of a type that is not known as an order still has variables and a route of its own.
    return isSentRequest(source) ? source : undefined;
}

/**
 * Puts the variables of the original message back in place of the values they produced: a
 * ClOrdID that was "{incr:ORD}" is a counter again, not the number it gave last time. A value
 * is replaced only where it is still the one that the variable produced, so a value that the
 * other side changed stays. Reference values are not variables: they keep the value they had.
 */
const takeOverVariables = (msg: FixComplexType, origin: ActionSource | undefined) => {
    const variables = origin?.variables;
    if (!origin || !variables) {
        return;
    }

    const originWire = listWireFields(origin.fixMsg);
    eachValue(msg, msg.getValue(), (field, holder, occurrence) => {
        const sent = variables.body.find(variable => variable.tag === field.number && variable.occurrence === occurrence);
        if (sent && isOnWire(originWire, field.number, occurrence, holder[field.name])) {
            holder[field.name] = sent.variable;
        }
    });

    const overrides = msg.getHeaderOverrides();
    const taken: { [name: string]: any } = { ...overrides };
    Object.keys(variables.header).filter(name => taken[name] !== undefined && taken[name] !== "").forEach(name => taken[name] = variables.header[name]);
    if (overrides) {
        msg.setHeaderOverrides(taken);
    }
}

/**
 * The definition of the cancel (F) or modify (G) request, when the dictionary has it and the
 * message belongs to an order: an order, a modify request or an execution report.
 */
export const getOrderFollowUpDef = (session: MessageActionSession, source: ActionSource, kind: OrderFollowUp): FixComplexType | undefined => {
    const wire = listWireFields(source.fixMsg);
    const msgType = firstValue(wire, MSG_TYPE);
    if (!msgType || NOT_AN_ORDER.includes(msgType) || !firstValue(wire, CL_ORD_ID)) {
        return undefined;
    }

    return session.getAllMessageDefs().find(def => def.id === FOLLOW_UP_MSG_TYPE[kind]);
}

/**
 * A cancel or modify request for the order of the source message. It takes over the fields
 * that the request shares with the source and the variables the order was sent with, names the
 * order by the ClOrdID it has now (OrigClOrdID) and gets a ClOrdID and a TransactTime of its own.
 */
export const buildOrderFollowUp = (session: MessageActionSession, source: ActionSource, kind: OrderFollowUp): FixComplexType | undefined => {
    const def = getOrderFollowUpDef(session, source, kind);
    const msg = def && session.projectMessage(source.fixMsg, def.name);
    if (!msg) {
        return undefined;
    }

    const wire = listWireFields(source.fixMsg);
    const value = msg.getValue();
    const nameOf = (tag: string) => topLevelFieldName(msg, tag);
    const set = (tag: string, fieldValue: any) => {
        const name = nameOf(tag);
        if (name) {
            value[name] = fieldValue;
        }
    }

    const origin = findOrigin(session, source, wire);
    if (origin) {
        // The request goes the way the order went: the routing fields of its header.
        msg.setHeaderOverrides(session.decodeFixMessage(origin.fixMsg)?.getHeaderOverrides());
    }

    NOT_COPIED.forEach(tag => set(tag, undefined));
    takeOverVariables(msg, origin);
    keepDatesExact(msg, value, wire);

    // The order is named by the ClOrdID that was sent, never by a variable: that would give a new one.
    set(ORIG_CL_ORD_ID, firstValue(wire, CL_ORD_ID));
    // An own ClOrdID and time: the variable of the order when it had one, a generated value otherwise.
    [CL_ORD_ID, TRANSACT_TIME].forEach(tag => {
        const name = nameOf(tag);
        if (name && !isVariable(value[name])) {
            value[name] = FixFieldValueFiller.AUTO_GEN;
        }
    });

    return msg;
}

/**
 * A new message with the content of the source message, to edit and send. A message that was
 * sent from here gets back the variables it was sent with.
 */
export const buildMessageCopy = (session: MessageActionSession, source: ActionSource): FixComplexType | undefined => {
    const msg = session.decodeFixMessage(source.fixMsg);
    if (!msg) {
        return undefined;
    }

    if (source.direction === "IN") {
        // The routing fields in the header of a received message are those of the other side.
        msg.setHeaderOverrides(undefined);
    } else {
        // Sent again as it is, a counter or a generated value would repeat: they run again.
        takeOverVariables(msg, source);
    }

    keepDatesExact(msg, msg.getValue(), listWireFields(source.fixMsg));
    return msg;
}
