import { describe, expect, it } from 'vitest';
import {
    collectMessageRefs, formatMessageRef, isMessageRef, listWireFields, parseMessageRef,
    RefMessage, RefSource, resolveMessageRef, resolveMessageRefs
} from './FixMessageRef';

const SOH = String.fromCharCode(1);
const TAGS: { [name: string]: string } = {
    MsgSeqNum: "34", MsgType: "35", ClOrdID: "11", QuoteID: "117", OfferPx: "133", BidPx: "132",
    Symbol: "55", PartyID: "448", PartyRole: "452", ExecType: "150", LastPx: "31", Text: "58", CheckSum: "10"
};

const wire = (msgType: string, sequence: number, body: string) =>
    [`8=FIX.4.4`, `9=100`, `35=${msgType}`, `34=${sequence}`, ...body.split("|"), `10=000`].join(SOH) + SOH;

const message = (name: string, direction: "IN" | "OUT", sequence: number, msgType: string, body: string): RefMessage =>
    ({ direction, msg: { name }, sequence, fixMsg: wire(msgType, sequence, body) });

const quote1 = message("Quote", "IN", 5, "S", "117=Q-1|55=EUR/USD|132=1.0840|133=1.0842");
const quote2 = message("Quote", "IN", 6, "S", "117=Q-2|55=EUR/USD|132=1.0850|133=1.0852|453=2|448=BANK|452=1|448=DESK|452=11");
const order = message("NewOrderSingle", "OUT", 4, "D", "11=ORD-1|55=EUR/USD");
const fill = message("ExecutionReport", "IN", 7, "8", "11=ORD-1|150=F|31=1.0851");
const ack = message("ExecutionReport", "IN", 8, "8", "11=ORD-1|150=0");
const sentQuote = message("Quote", "OUT", 5, "S", "117=Q-OUT|133=2.5");

const source = (context?: RefMessage, ...extra: RefMessage[]): RefSource => ({
    history: [{}, ...[order, quote1, quote2, fill, ack, ...extra].map(data => ({ data }))],
    context,
    tagOf: name => TAGS[name],
});

describe('reference syntax', () => {
    it('parses message, field, direction, conditions and occurrence', () => {
        expect(parseMessageRef("{ref:Quote.QuoteID}")).toEqual({ message: "Quote", field: "QuoteID", occurrence: 1, conditions: [], direction: undefined });
        expect(parseMessageRef("{ref:in:ExecutionReport[ExecType=F][11=ORD-1].LastPx}")).toEqual({
            message: "ExecutionReport", field: "LastPx", occurrence: 1, direction: "IN",
            conditions: [{ field: "ExecType", value: "F" }, { field: "11", value: "ORD-1" }]
        });
        expect(parseMessageRef("{ref:out:Quote.448[2]}")).toEqual({ message: "Quote", field: "448", occurrence: 2, conditions: [], direction: "OUT" });
        expect(parseMessageRef("{ref:*.ClOrdID}")?.message).toBe("*");
    });

    it('keeps "=", dots and spaces inside a condition value', () => {
        expect(parseMessageRef("{ref:Quote[Text=a.b = c].QuoteID}")?.conditions).toEqual([{ field: "Text", value: "a.b = c" }]);
    });

    it('rejects text that is not a complete reference', () => {
        ["{ref:}", "{ref:Quote}", "{ref:Quote.}", "{ref:.QuoteID}", "{ref:Quote.QuoteID[0]}", "{ref:Quote.Quote ID}",
            "{ref:up:Quote.QuoteID}", "{ref:Quote[QuoteID].OfferPx}", "x{ref:Quote.QuoteID}", "{ref:Quote.QuoteID}x",
            "{get:Quote.QuoteID}", undefined, 5].forEach(text => expect(parseMessageRef(text)).toBeUndefined());
    });

    it('writes a reference back as it was read', () => {
        ["{ref:Quote.QuoteID}", "{ref:in:ExecutionReport[ExecType=F][11=ORD-1].LastPx}", "{ref:out:Quote.448[2]}", "{ref:*.34}"]
            .forEach(text => expect(formatMessageRef(parseMessageRef(text)!)).toBe(text));
    });

    it('recognises a reference by its braces, also one with a syntax error', () => {
        expect(isMessageRef("{ref:Quote.QuoteID}")).toBe(true);
        expect(isMessageRef("{ref:broken}")).toBe(true);
        expect(isMessageRef("{ref:Quote.QuoteID")).toBe(false);
        expect(isMessageRef("{get:x}")).toBe(false);
        expect(isMessageRef(undefined)).toBe(false);
    });
});

describe('wire fields', () => {
    it('lists tags in wire order and counts repeated tags', () => {
        const fields = listWireFields(quote2.fixMsg);
        expect(fields.filter(field => field.tag === "448")).toEqual([
            { tag: "448", value: "BANK", occurrence: 1 }, { tag: "448", value: "DESK", occurrence: 2 }
        ]);
        expect(fields[0]).toEqual({ tag: "8", value: "FIX.4.4", occurrence: 1 });
    });

    it('keeps a value that contains "="', () => {
        expect(listWireFields(`58=a=b${SOH}`)).toEqual([{ tag: "58", value: "a=b", occurrence: 1 }]);
    });
});

describe('reference resolution', () => {
    it('reads from the newest message of the type', () => {
        expect(resolveMessageRef("{ref:Quote.QuoteID}", source())).toEqual({ value: "Q-2", from: quote2 });
        expect(resolveMessageRef("{ref:Quote.133}", source()).value).toBe("1.0852");
    });

    it('reads header and trailer tags', () => {
        expect(resolveMessageRef("{ref:Quote.MsgSeqNum}", source()).value).toBe("6");
        expect(resolveMessageRef("{ref:Quote.CheckSum}", source()).value).toBe("000");
    });

    it('prefers the context message when the reference describes it', () => {
        expect(resolveMessageRef("{ref:Quote.QuoteID}", source(quote1))).toEqual({ value: "Q-1", from: quote1 });
        // Another type is still read from the newest message of that type.
        expect(resolveMessageRef("{ref:NewOrderSingle.ClOrdID}", source(quote1)).value).toBe("ORD-1");
    });

    it('falls back to the newest message when the context does not satisfy the reference', () => {
        expect(resolveMessageRef("{ref:Quote[QuoteID=Q-2].OfferPx}", source(quote1)).value).toBe("1.0852");
        expect(resolveMessageRef("{ref:out:Quote.QuoteID}", source(quote1, sentQuote)).value).toBe("Q-OUT");
    });

    it('reads "*" from the context message only', () => {
        expect(resolveMessageRef("{ref:*.ClOrdID}", source(fill))).toEqual({ value: "ORD-1", from: fill });
        expect(resolveMessageRef("{ref:*.ClOrdID}", source())).toEqual({ failure: "no_context" });
        expect(resolveMessageRef("{ref:out:*.ClOrdID}", source(fill))).toEqual({ failure: "no_message" });
    });

    it('limits the search by direction', () => {
        expect(resolveMessageRef("{ref:Quote.QuoteID}", source(undefined, sentQuote)).value).toBe("Q-OUT");
        expect(resolveMessageRef("{ref:in:Quote.QuoteID}", source(undefined, sentQuote)).value).toBe("Q-2");
        expect(resolveMessageRef("{ref:out:Quote.QuoteID}", source())).toEqual({ failure: "no_message" });
    });

    it('selects the message by field values', () => {
        expect(resolveMessageRef("{ref:ExecutionReport.LastPx}", source())).toEqual({ failure: "no_value", from: ack });
        expect(resolveMessageRef("{ref:ExecutionReport[ExecType=F].LastPx}", source())).toEqual({ value: "1.0851", from: fill });
        expect(resolveMessageRef("{ref:in:Quote[MsgSeqNum=5].OfferPx}", source()).value).toBe("1.0842");
        expect(resolveMessageRef("{ref:Quote[PartyID=DESK].QuoteID}", source()).value).toBe("Q-2");
        expect(resolveMessageRef("{ref:Quote[QuoteID=Q-9].OfferPx}", source())).toEqual({ failure: "no_message" });
    });

    it('reads a given occurrence of a repeated field', () => {
        expect(resolveMessageRef("{ref:Quote.PartyID}", source()).value).toBe("BANK");
        expect(resolveMessageRef("{ref:Quote.PartyID[2]}", source()).value).toBe("DESK");
        expect(resolveMessageRef("{ref:Quote.PartyID[3]}", source())).toEqual({ failure: "no_value", from: quote2 });
    });

    it('reports why a reference has no value', () => {
        expect(resolveMessageRef("{ref:Quote.QuoteID", source())).toEqual({ failure: "syntax" });
        expect(resolveMessageRef("{ref:Quote.NoSuchField}", source())).toEqual({ failure: "unknown_field" });
        expect(resolveMessageRef("{ref:Quote[NoSuchField=1].QuoteID}", source())).toEqual({ failure: "unknown_field" });
        expect(resolveMessageRef("{ref:QuoteCancel.QuoteID}", source())).toEqual({ failure: "no_message" });
        expect(resolveMessageRef("{ref:Quote.Text}", source())).toEqual({ failure: "no_value", from: quote2 });
    });

    it('treats an empty value as missing', () => {
        const empty = message("Quote", "IN", 9, "S", "117=");
        expect(resolveMessageRef("{ref:Quote.QuoteID}", source(undefined, empty))).toEqual({ failure: "no_value", from: empty });
    });
});

describe('references of a whole message', () => {
    it('collects each reference once, from nested groups and components', () => {
        const value = {
            QuoteID: "{ref:Quote.QuoteID}", Price: "{ref:Quote.OfferPx}", ClOrdID: "{auto-gen}", OrderQty: 5,
            Instrument: { Symbol: "{ref:Quote.Symbol}" },
            NoPartyIDs: [{ PartyID: "{ref:Quote.PartyID}" }, { PartyID: "{ref:Quote.PartyID[2]}", PartyRole: "{ref:Quote.QuoteID}" }],
        };
        expect(collectMessageRefs(value, { OnBehalfOfCompID: "{ref:*.49}" }, undefined)).toEqual([
            "{ref:Quote.QuoteID}", "{ref:Quote.OfferPx}", "{ref:Quote.Symbol}", "{ref:Quote.PartyID}", "{ref:Quote.PartyID[2]}", "{ref:*.49}"
        ]);
    });

    it('resolves all references and lists the ones without a value', () => {
        expect(resolveMessageRefs(["{ref:Quote.QuoteID}", "{ref:Quote.Text}", "{ref:*.ClOrdID}", "{ref:Quote.OfferPx}"], source())).toEqual({
            values: { "{ref:Quote.QuoteID}": "Q-2", "{ref:Quote.OfferPx}": "1.0852" },
            unresolved: [{ ref: "{ref:Quote.Text}", failure: "no_value" }, { ref: "{ref:*.ClOrdID}", failure: "no_context" }]
        });
    });
});
