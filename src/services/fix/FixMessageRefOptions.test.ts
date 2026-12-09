import { beforeAll, describe, expect, it } from 'vitest';
import { createTestParser } from 'src/test-support/testDictionary';
import { FixDefinitionParser } from './FixDefinitionParser';
import { findRefMessage, RefMessage, RefSource } from './FixMessageRef';
import { getRefFieldOptions, getRefStatus, listDefinitionFields, listMessageNames, listRefFieldNames, listRefMessages } from './FixMessageRefOptions';

const SOH = String.fromCharCode(1);
const wire = (...fields: string[]) => fields.join(SOH) + SOH;

const quote = (sequence: number, ...fields: string[]): RefMessage =>
    ({ direction: "IN", msg: { name: 'Quote' }, fixMsg: wire('8=FIX.4.4', '35=S', `34=${sequence}`, ...fields), sequence });
const report: RefMessage = { direction: "IN", msg: { name: 'ExecutionReport' }, fixMsg: wire('35=8', '34=9', '11=ORD-1'), sequence: 9 };

describe('choices for reference values', () => {
    let parser: FixDefinitionParser;
    const sourceOf = (history: RefMessage[], context?: RefMessage): RefSource =>
        ({ history: [{}, ...history.map(data => ({ data }))], context, tagOf: name => parser.getFieldDef(name)?.number });

    beforeAll(async () => {
        parser = await createTestParser();
    });

    it('finds a field definition by its tag', () => {
        expect(parser.getFieldDefByTag('133')?.name).toBe('OfferPx');
        expect(parser.getFieldDefByTag('99999')).toBeUndefined();
    });

    it('lists the fields of a definition with those of its components and groups', () => {
        const fields = listDefinitionFields(parser.getMessageDef('NewOrderSingle')!);
        expect(fields.get('11')).toBe('ClOrdID');
        expect(fields.get('55')).toBe('Symbol');       // component Instrument
        expect(fields.get('453')).toBe('NoPartyIDs');  // the counter of the group
        expect(fields.get('448')).toBe('PartyID');     // field of the group
        expect(fields.has('133')).toBe(false);
    });

    it('offers the fields of the sample message first, with their values', () => {
        const sample = quote(57, '117=Q-1', '133=1.0842', '453=2', '448=BANK', '448=DESK', '5001=custom');
        const defined = listRefFieldNames(parser.getMessageDef('Quote'), parser.getHeaderFields());
        const options = getRefFieldOptions(defined, sample, tag => parser.getFieldDefByTag(tag)?.name);

        expect(options.slice(0, 9)).toEqual([
            { name: 'BeginString', tag: '8', occurrence: 1, value: 'FIX.4.4' },
            { name: 'MsgType', tag: '35', occurrence: 1, value: 'S' },
            { name: 'MsgSeqNum', tag: '34', occurrence: 1, value: '57' },
            { name: 'QuoteID', tag: '117', occurrence: 1, value: 'Q-1' },
            { name: 'OfferPx', tag: '133', occurrence: 1, value: '1.0842' },
            { name: 'NoPartyIDs', tag: '453', occurrence: 1, value: '2' },
            { name: 'PartyID', tag: '448', occurrence: 1, value: 'BANK' },
            { name: 'PartyID', tag: '448', occurrence: 2, value: 'DESK' },
            // A tag that the dictionary does not define is offered by its number.
            { name: '5001', tag: '5001', occurrence: 1, value: 'custom' },
        ]);

        // The rest of the definition follows, without values and without what is listed already.
        const rest = options.slice(9);
        expect(rest).toContainEqual({ name: 'BidPx', tag: '132', occurrence: 1 });
        expect(rest.some(option => option.tag === '133' || option.tag === '448')).toBe(false);
        expect(rest.every(option => option.value === undefined)).toBe(true);
    });

    it('offers the fields of the definition when the session has no such message yet', () => {
        const options = getRefFieldOptions(listRefFieldNames(parser.getMessageDef('Quote'), parser.getHeaderFields()), undefined, () => undefined);
        expect(options).toContainEqual({ name: 'QuoteID', tag: '117', occurrence: 1 });
        // Header fields can be referred to as well, including those of a header group.
        expect(options).toContainEqual({ name: 'OnBehalfOfCompID', tag: '115', occurrence: 1 });
        expect(options).toContainEqual({ name: 'NoHops', tag: '627', occurrence: 1 });
        expect(options).toContainEqual({ name: 'HopCompID', tag: '628', occurrence: 1 });
        expect(options.every(option => option.value === undefined)).toBe(true);

        // "*" stands for any message type: only the header is known.
        const anyType = listRefFieldNames(undefined, parser.getHeaderFields());
        expect(anyType.get('115')).toBe('OnBehalfOfCompID');
        expect(anyType.has('117')).toBe(false);
    });

    it('lists the messages of a type and the types of the session, newest first', () => {
        const history = [quote(1), report, quote(2), quote(3)].map(data => ({ data }));
        expect(listRefMessages([{}, ...history], 'Quote', 2).map(msg => msg.sequence)).toEqual([3, 2]);
        expect(listRefMessages(history, 'Logon', 5)).toEqual([]);
        expect(listMessageNames([...history, { data: report }, {}])).toEqual(['ExecutionReport', 'Quote']);
    });

    it('finds the message a reference reads from before a field is chosen', () => {
        const first = quote(1, '117=Q-1'), second = quote(2, '117=Q-2');
        const source = sourceOf([first, second]);
        expect(findRefMessage({ message: 'Quote', conditions: [] }, source)).toBe(second);
        expect(findRefMessage({ message: 'Quote', conditions: [{ field: 'MsgSeqNum', value: '1' }] }, source)).toBe(first);
        expect(findRefMessage({ message: 'Quote', direction: "OUT", conditions: [] }, source)).toBeUndefined();
        expect(findRefMessage({ message: 'Quote', conditions: [{ field: 'NoSuchField', value: '1' }] }, source)).toBeUndefined();
        expect(findRefMessage({ message: '*', conditions: [] }, sourceOf([first], report))).toBe(report);
    });

    it('tells what the reference values of a saved message would send', () => {
        const first = quote(1, '117=Q-1', '133=1.08'), second = quote(2, '117=Q-2', '133=1.09');
        const order = parser.getMessageDef('NewOrderSingle')!.clone();
        order.setValue({ ClOrdID: '{auto-gen}', QuoteID: '{ref:Quote.QuoteID}', Price: '{ref:Quote.OfferPx}', Side: '1' });
        order.setHeaderOverrides({ OnBehalfOfCompID: '{ref:ExecutionReport.ClOrdID}' });

        // Without a context the newest quote is read.
        expect(getRefStatus(order, sourceOf([first, second, report]))).toEqual({
            resolved: [
                { ref: '{ref:Quote.QuoteID}', value: 'Q-2', from: second },
                { ref: '{ref:Quote.OfferPx}', value: '1.09', from: second },
                { ref: '{ref:ExecutionReport.ClOrdID}', value: 'ORD-1', from: report },
            ],
            unresolved: [], usesContext: false,
        });

        // The right-clicked quote is read in its place.
        const onFirst = getRefStatus(order, sourceOf([first, second, report], first));
        expect(onFirst.resolved.map(({ value }) => value)).toEqual(['Q-1', '1.08', 'ORD-1']);
        expect(onFirst.usesContext).toBe(true);

        // A message that no reference describes changes nothing as the context, and is not "used".
        const logon: RefMessage = { direction: "IN", msg: { name: 'Logon' }, fixMsg: wire('35=A', '34=1'), sequence: 1 };
        const onLogon = getRefStatus(order, sourceOf([first, second, report], logon));
        expect(onLogon.resolved.map(({ value }) => value)).toEqual(['Q-2', '1.09', 'ORD-1']);
        expect(onLogon.usesContext).toBe(false);

        expect(getRefStatus(order, sourceOf([quote(3, '117=Q-3')]))).toEqual({
            resolved: [{ ref: '{ref:Quote.QuoteID}', value: 'Q-3', from: expect.anything() }],
            unresolved: [{ ref: '{ref:Quote.OfferPx}', failure: 'no_value' }, { ref: '{ref:ExecutionReport.ClOrdID}', failure: 'no_message' }],
            usesContext: false,
        });
    });

    it('counts a reference that reads the context message also when that message lacks the field', () => {
        const complete = quote(1, '117=Q-1', '133=1.08'), bare = quote(2, '117=Q-2');
        const order = parser.getMessageDef('NewOrderSingle')!.clone();
        order.setValue({ Price: '{ref:Quote.OfferPx}' });

        // The older quote has the price, but the reference reads the right-clicked one.
        expect(getRefStatus(order, sourceOf([complete, bare], bare))).toEqual({
            resolved: [], unresolved: [{ ref: '{ref:Quote.OfferPx}', failure: 'no_value' }], usesContext: true,
        });
    });
});
