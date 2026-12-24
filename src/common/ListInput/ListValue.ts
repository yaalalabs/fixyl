/**
 * The entries of a multi-value field (MultipleCharValue, MultipleValueString). A form keeps them
 * as an array; a message read from the wire, e.g. one opened from the message stream, holds
 * them as one string with the values separated by spaces.
 */
export const toListValue = (value: any): any[] => {
    if (Array.isArray(value)) {
        return value;
    }

    if (typeof value === "string" && value.trim() !== "") {
        return value.trim().split(/\s+/);
    }

    return [];
}
