/**
 * Reference values: a field value that is taken from another message of the session when the
 * message is sent, e.g. the QuoteID of a received Quote in a NewOrderSingle.
 *
 *   {ref:Quote.QuoteID}                      QuoteID of the newest Quote
 *   {ref:in:ExecutionReport.OrderID}         only received messages ("out:" for sent ones)
 *   {ref:ExecutionReport[ExecType=F].LastPx} newest ExecutionReport that has ExecType=F
 *   {ref:Quote.PartyID[2]}                   second PartyID on the wire (repeating groups)
 *   {ref:Quote.5001}                         a tag number instead of a field name
 *   {ref:*.ClOrdID}                          the message an action was started on, any type
 *
 * A reference is the whole value of a field, like the other fillers ({auto-gen}, {get:}, ...).
 * When an action is started on one message (right-click in the message stream), that message
 * is the "context": a reference that it satisfies is read from it rather than from the newest
 * message. So one saved message serves "the latest quote" and "exactly this quote".
 *
 * Values are read from the raw wire string. That covers header and trailer tags and tags the
 * dictionary does not define, and the value is sent exactly as it was received.
 *
 * This module has no dependencies, so it can be tested without a session.
 */

export const MESSAGE_REF_PREFIX = "{ref:";
/** In place of a message name: the message the action was started on, whatever its type. */
export const ANY_MESSAGE = "*";

const SOH = String.fromCharCode(1);
const NAME = "[A-Za-z0-9_]+";
const REF_REGEX = new RegExp(
    `^\\{ref:(?:(in|out):)?(\\*|${NAME})((?:\\[${NAME}=[^\\]]*\\])*)\\.(${NAME})(?:\\[(\\d+)\\])?\\}$`);
const CONDITION_REGEX = new RegExp(`\\[(${NAME})=([^\\]]*)\\]`, "g");

export type RefDirection = "IN" | "OUT";

export interface MessageRefCondition {
    /** Field name or tag number. */
    field: string;
    value: string;
}

export interface MessageRef {
    /** Message name as in the dictionary, or ANY_MESSAGE. */
    message: string;
    /** Limits the search to received or to sent messages. Both when not set. */
    direction?: RefDirection;
    /** The source message must carry all of these values. */
    conditions: MessageRefCondition[];
    /** Field name or tag number of the value to take. */
    field: string;
    /** Which occurrence of the field on the wire, starting at 1. */
    occurrence: number;
}

/** A message of the session, in the shape of the data of a session event. */
export interface RefMessage {
    direction: RefDirection;
    msg: { name: string };
    fixMsg: string;
    sequence: number;
    timestamp?: any;
}

export interface RefSource {
    /** The messages of the session, oldest first. Entries without data are skipped. */
    history: ReadonlyArray<{ data?: RefMessage }>;
    /** The message the action was started on, if any. */
    context?: RefMessage;
    /** Tag number of a field name, from the dictionary. */
    tagOf: (fieldName: string) => string | undefined;
}

export type RefFailure =
    /** The text is not a valid reference. */
    "syntax" |
    /** The reference uses "*", and no message was chosen. */
    "no_context" |
    /** The session has no message that the reference describes. */
    "no_message" |
    /** A field name is not in the dictionary. */
    "unknown_field" |
    /** The source message does not carry the field, or carries it empty. */
    "no_value";

export interface RefResolution {
    value?: string;
    /** The message the value was read from. Also set when that message lacks the field. */
    from?: RefMessage;
    failure?: RefFailure;
}

export interface WireField {
    tag: string;
    value: string;
    /** 1 for the first field with this tag in the message, 2 for the second, ... */
    occurrence: number;
}

/** True for any value written as a reference, including one with a syntax error. */
export const isMessageRef = (value: any): value is string => {
    return typeof value === "string" && value.startsWith(MESSAGE_REF_PREFIX) && value.endsWith("}");
}

export const parseMessageRef = (text: any): MessageRef | undefined => {
    const match = typeof text === "string" ? REF_REGEX.exec(text) : null;
    if (!match) {
        return undefined;
    }

    const [, direction, message, conditionText, field, occurrenceText] = match;
    const occurrence = occurrenceText === undefined ? 1 : Number(occurrenceText);
    if (occurrence < 1) {
        return undefined;
    }

    const conditions = Array.from(conditionText.matchAll(CONDITION_REGEX), ([, name, value]) => ({ field: name, value }));

    return {
        message, field, occurrence, conditions,
        direction: direction ? direction.toUpperCase() as RefDirection : undefined,
    };
}

export const formatMessageRef = (ref: MessageRef): string => {
    const direction = ref.direction ? `${ref.direction.toLowerCase()}:` : "";
    const conditions = ref.conditions.map(({ field, value }) => `[${field}=${value}]`).join("");
    const occurrence = ref.occurrence > 1 ? `[${ref.occurrence}]` : "";
    return `${MESSAGE_REF_PREFIX}${direction}${ref.message}${conditions}.${ref.field}${occurrence}}`;
}

/** The fields of a raw message in wire order. A value keeps any "=" it contains. */
export const listWireFields = (fixMsg: string): WireField[] => {
    const counts = new Map<string, number>();
    const fields: WireField[] = [];

    fixMsg.split(SOH).forEach(field => {
        const pos = field.indexOf("=");
        if (pos < 1) {
            return;
        }

        const tag = field.substring(0, pos);
        const occurrence = (counts.get(tag) ?? 0) + 1;
        counts.set(tag, occurrence);
        fields.push({ tag, value: field.substring(pos + 1), occurrence });
    });

    return fields;
}

/**
 * True when the raw message carries the field with exactly this value. A plain text search,
 * since a form preview runs it against every message of the type on each session event.
 */
const hasWireValue = (fixMsg: string, tag: string, value: string): boolean => {
    const field = `${tag}=${value}${SOH}`;
    return fixMsg.startsWith(field) || fixMsg.includes(SOH + field);
}

const toTag = (field: string, source: RefSource): string | undefined => {
    return /^\d+$/.test(field) ? field : source.tagOf(field);
}

type TaggedRef = { ref: MessageRef, tag: string, conditions: { tag: string, value: string }[] };

const withTags = (ref: MessageRef, source: RefSource): TaggedRef | undefined => {
    const tag = toTag(ref.field, source);
    const conditions = ref.conditions.map(({ field, value }) => ({ tag: toTag(field, source), value }));
    if (!tag || conditions.some(condition => !condition.tag)) {
        return undefined;
    }

    return { ref, tag, conditions: conditions as { tag: string, value: string }[] };
}

const satisfies = (candidate: RefMessage, { ref, conditions }: TaggedRef): boolean => {
    if (ref.message !== ANY_MESSAGE && candidate.msg.name !== ref.message) {
        return false;
    }

    if (ref.direction && candidate.direction !== ref.direction) {
        return false;
    }

    return conditions.every(({ tag, value }) => hasWireValue(candidate.fixMsg, tag, value));
}

const findSourceMessage = (tagged: TaggedRef, source: RefSource): RefMessage | undefined => {
    if (source.context && satisfies(source.context, tagged)) {
        return source.context;
    }

    if (tagged.ref.message === ANY_MESSAGE) {
        return undefined;
    }

    // "Newest" is the order of arrival, not the sequence number: both directions share one history.
    for (let i = source.history.length - 1; i >= 0; i--) {
        const candidate = source.history[i].data;
        if (candidate && satisfies(candidate, tagged)) {
            return candidate;
        }
    }

    return undefined;
}

/**
 * The message that a reference to this message type reads from right now, before a field is
 * chosen. The picker shows the fields and values of this message.
 */
export const findRefMessage = (ref: Pick<MessageRef, "message" | "direction" | "conditions">, source: RefSource): RefMessage | undefined => {
    const tagged = withTags({ ...ref, field: "8", occurrence: 1 }, source);
    return tagged && findSourceMessage(tagged, source);
}

export const resolveMessageRef = (text: string, source: RefSource): RefResolution => {
    const ref = parseMessageRef(text);
    if (!ref) {
        return { failure: "syntax" };
    }

    const tagged = withTags(ref, source);
    if (!tagged) {
        return { failure: "unknown_field" };
    }

    const from = findSourceMessage(tagged, source);
    if (!from) {
        return { failure: ref.message === ANY_MESSAGE && !source.context ? "no_context" : "no_message" };
    }

    const field = listWireFields(from.fixMsg).find(({ tag, occurrence }) => tag === tagged.tag && occurrence === ref.occurrence);
    // An empty value is not valid on the wire, so it counts as missing.
    return field && field.value !== "" ? { value: field.value, from } : { failure: "no_value", from };
}

/** The distinct references found anywhere in the given values (objects and arrays are searched). */
export const collectMessageRefs = (...values: any[]): string[] => {
    const refs = new Set<string>();
    const visit = (value: any) => {
        if (isMessageRef(value)) {
            refs.add(value);
        } else if (Array.isArray(value)) {
            value.forEach(visit);
        } else if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
            Object.keys(value).forEach(key => visit(value[key]));
        }
    }

    values.forEach(visit);
    return Array.from(refs);
}

export interface UnresolvedRef {
    ref: string;
    failure: RefFailure;
}

/**
 * Resolves all references of one message in one pass, so that equal references and references
 * to the same message type read from the same message.
 */
export const resolveMessageRefs = (texts: string[], source: RefSource): { values: { [ref: string]: string }, unresolved: UnresolvedRef[] } => {
    const values: { [ref: string]: string } = {};
    const unresolved: UnresolvedRef[] = [];

    texts.forEach(text => {
        const { value, failure } = resolveMessageRef(text, source);
        if (value !== undefined) {
            values[text] = value;
        } else {
            unresolved.push({ ref: text, failure: failure ?? "no_value" });
        }
    });

    return { values, unresolved };
}
