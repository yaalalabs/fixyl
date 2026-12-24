import { describe, expect, it } from 'vitest';
import { applyExpectedValuePlaceholders } from './ExpectedValues';

describe('applyExpectedValuePlaceholders', () => {
    it('takes the received value for {ignore} and for a matching ${regex}', () => {
        const expected = { "ClOrdID[11]": "{ignore}", "Price[44]": "${^10\\.\\d+$}", "Side[54]": "1" };
        const received = { "ClOrdID[11]": "ORD-7", "Price[44]": "10.25", "Side[54]": "1" };

        expect(applyExpectedValuePlaceholders(expected, received)).toEqual(received);
    });

    it('keeps a regex that the received value does not match, so the difference stays visible', () => {
        const expected = { "Price[44]": "${^10\\.\\d+$}" };

        expect(applyExpectedValuePlaceholders(expected, { "Price[44]": "11.5" })).toEqual({ "Price[44]": "${^10\\.\\d+$}" });
    });

    it('does not read a value that is the same in both messages as a placeholder', () => {
        // "[" is not a valid regex: free text that only looks like a placeholder must not stop the comparison.
        const expected = { "Text[58]": "${[}", "ClOrdID[11]": "{ignore}" };

        expect(applyExpectedValuePlaceholders(expected, { "Text[58]": "${[}", "ClOrdID[11]": "ORD-7" }))
            .toEqual({ "Text[58]": "${[}", "ClOrdID[11]": "ORD-7" });
    });

    it('still applies placeholders that come after a real difference or a missing field', () => {
        // In a whole message BodyLength and CheckSum nearly always differ and come before or after the ignored fields.
        const expected = {
            Header: { "BodyLength[9]": "100", "PossDupFlag[43]": "Y", "SendingTime[52]": "{ignore}" },
            Body: { "ClOrdID[11]": "{ignore}" },
            Trailer: { "CheckSum[10]": "{ignore}" },
        };
        const received = {
            Header: { "BodyLength[9]": "118", "SendingTime[52]": "20260908-10:00:00.000" },
            Body: { "ClOrdID[11]": "ORD-7" },
            Trailer: { "CheckSum[10]": "052" },
        };

        expect(applyExpectedValuePlaceholders(expected, received)).toEqual({
            Header: { "BodyLength[9]": "100", "PossDupFlag[43]": "Y", "SendingTime[52]": "20260908-10:00:00.000" },
            Body: { "ClOrdID[11]": "ORD-7" },
            Trailer: { "CheckSum[10]": "052" },
        });
    });

    it('applies placeholders inside repeating groups', () => {
        const expected = { "NoPartyIDs[453]": [{ "PartyID[448]": "{ignore}", "PartyRole[452]": "1" }, { "PartyID[448]": "B" }] };
        const received = { "NoPartyIDs[453]": [{ "PartyID[448]": "A", "PartyRole[452]": "1" }, { "PartyID[448]": "C" }] };

        expect(applyExpectedValuePlaceholders(expected, received)).toEqual({
            "NoPartyIDs[453]": [{ "PartyID[448]": "A", "PartyRole[452]": "1" }, { "PartyID[448]": "B" }],
        });
    });

    it('applies placeholders to fields that the dictionary does not define', () => {
        // The whole message lists them by tag: a custom tag, and one that repeats.
        const expected = { Body: { "ClOrdID[11]": "A" }, Unknown: { "5001": "{ignore}", "5002": ["${^\\d+$}", "x"], "5003": "${^\\d+$}" } };
        const received = { Body: { "ClOrdID[11]": "A" }, Unknown: { "5001": "XYZ", "5002": ["123", "y"], "5003": "abc" } };

        expect(applyExpectedValuePlaceholders(expected, received)).toEqual({
            Body: { "ClOrdID[11]": "A" }, Unknown: { "5001": "XYZ", "5002": ["123", "x"], "5003": "${^\\d+$}" },
        });
    });

    it('ignores a whole repeating group with a single {ignore}', () => {
        expect(applyExpectedValuePlaceholders({ group: "{ignore}" }, { group: [{ a: "1" }] })).toEqual({ group: [{ a: "1" }] });
    });

    it('leaves the expected message alone when the two do not have the same shape', () => {
        expect(applyExpectedValuePlaceholders({ a: "{ignore}" }, [])).toEqual({ a: "{ignore}" });
        expect(applyExpectedValuePlaceholders("{ignore}", "x")).toBe("{ignore}");
    });
});
