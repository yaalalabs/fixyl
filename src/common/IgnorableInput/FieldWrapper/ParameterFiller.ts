// The fillers of a field that refer to a parameter: "{get:name}", "{set:name}" and "{incr:name}".
//
// These expressions are shared by every field of every form, so they must not carry the "g" flag.
// A global expression remembers in lastIndex where its last match ended, and the next exec() on the
// same value starts there and finds nothing.
export const SET_REGEX = /{set:(.*?)}/;
export const SET_PREFIX = "{set:";
export const GET_REGEX = /{get:(.*?)}/;
export const GET_PREFIX = "{get:";
export const INCR_REGEX = /{incr:(.*?)}/;
export const INCR_PREFIX = "{incr:";

/** The parameter name of a filler: "ORD" for "{incr:ORD}". Empty when the value is not that filler. */
export const getParameterName = (value: any, valueRegx: RegExp): string => {
    const match = valueRegx.exec(value);
    return match ? match[1].trim() : "";
}
