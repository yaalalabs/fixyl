/**
 * What the user interface offers around reference values: the fields that a reference can
 * name, the messages it can read from and whether a saved message can be sent right now.
 */
import { FixComplexType } from "./FixDefs";
import { collectMessageRefs, listWireFields, RefMessage, RefSource, resolveMessageRef, UnresolvedRef } from "./FixMessageRef";

export interface RefFieldOption {
    /** Field name, or the tag number when the dictionary does not define the tag. */
    name: string;
    tag: string;
    /** Which occurrence of the tag in the sample message, starting at 1. */
    occurrence: number;
    /** Value in the sample message. Not set for a field that the sample does not carry. */
    value?: string;
}

/** Tag and name of every field of a definition, with those of its components and groups. */
export const listDefinitionFields = (def: FixComplexType, into = new Map<string, string>()): Map<string, string> => {
    def.fields.forEach(({ def: field }) => {
        if (!into.has(field.number)) {
            into.set(field.number, field.name);
        }
    });

    def.components.forEach(component => listDefinitionFields(component, into));
    def.groups.forEach(group => {
        // The field that counts the entries of the group.
        if (group.id && !into.has(group.id)) {
            into.set(group.id, group.name);
        }

        listDefinitionFields(group, into);
    });

    return into;
}

/** A header entry of the dictionary: a field, or a group or component of fields. */
type HeaderEntry = { field: FixComplexType | { def: { name: string, number: string } }, type: "field" | "component" | "group" };

/** Tag and name of the fields that a reference to a message type can name: its own and the header's. */
export const listRefFieldNames = (messageDef: FixComplexType | undefined, headerFields: HeaderEntry[]): Map<string, string> => {
    const names = new Map<string, string>();
    if (messageDef) {
        listDefinitionFields(messageDef, names);
    }

    headerFields.forEach(({ field, type }) => {
        if (type !== "field") {
            const def = field as FixComplexType;
            if (type === "group" && def.id && !names.has(def.id)) {
                names.set(def.id, def.name);
            }

            listDefinitionFields(def, names);
        } else {
            const { def } = field as { def: { name: string, number: string } };
            if (!names.has(def.number)) {
                names.set(def.number, def.name);
            }
        }
    });

    return names;
}

/**
 * The fields to choose from: first what the sample message carries, in wire order and with its
 * values, then the remaining fields of the definition. Without a sample only the latter.
 * @param defined tag and name of the fields of the definition, see listRefFieldNames()
 * @param nameOf the name of any tag of the dictionary
 */
export const getRefFieldOptions = (defined: Map<string, string>, sample: RefMessage | undefined,
    nameOf: (tag: string) => string | undefined): RefFieldOption[] => {
    const options: RefFieldOption[] = [];
    const onWire = new Set<string>();

    if (sample) {
        listWireFields(sample.fixMsg).forEach(({ tag, value, occurrence }) => {
            onWire.add(tag);
            options.push({ name: nameOf(tag) ?? tag, tag, occurrence, value });
        });
    }

    defined.forEach((name, tag) => {
        if (!onWire.has(tag)) {
            options.push({ name, tag, occurrence: 1 });
        }
    });

    return options;
}

/** The messages of one type, newest first. */
export const listRefMessages = (history: RefSource["history"], message: string, limit: number): RefMessage[] => {
    const messages: RefMessage[] = [];
    for (let i = history.length - 1; i >= 0 && messages.length < limit; i--) {
        const candidate = history[i].data;
        if (candidate && candidate.msg.name === message) {
            messages.push(candidate);
        }
    }

    return messages;
}

/** The message types that the session has seen, the most recent first. */
export const listMessageNames = (history: RefSource["history"]): string[] => {
    const names = new Set<string>();
    for (let i = history.length - 1; i >= 0; i--) {
        const candidate = history[i].data;
        if (candidate) {
            names.add(candidate.msg.name);
        }
    }

    return Array.from(names);
}

export interface RefStatus {
    /** The reference values of the message that have a value right now. */
    resolved: { ref: string, value: string, from: RefMessage }[];
    unresolved: UnresolvedRef[];
    /** True when at least one reference reads the context message, also when that message lacks the field. */
    usesContext: boolean;
}

/** What the reference values of a message would send right now. */
export const getRefStatus = (msg: FixComplexType, source: RefSource): RefStatus => {
    const status: RefStatus = { resolved: [], unresolved: [], usesContext: false };

    collectMessageRefs(msg.getValue(), msg.getHeaderOverrides()).forEach(ref => {
        const { value, from, failure } = resolveMessageRef(ref, source);
        status.usesContext = status.usesContext || (!!from && from === source.context);
        if (value !== undefined && from) {
            status.resolved.push({ ref, value, from });
        } else {
            status.unresolved.push({ ref, failure: failure ?? "no_value" });
        }
    });

    return status;
}
