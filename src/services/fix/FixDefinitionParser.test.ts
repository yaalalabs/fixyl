import { describe, expect, it, beforeAll } from 'vitest';
import { FixDefinitionParser, FixMsgHeader, SOH } from './FixDefinitionParser';
import { createTestParser } from 'src/test-support/testDictionary';

const HEADER: FixMsgHeader = { msgType: 'D', sequence: 7, time: '20260908-10:00:00.000', senderCompId: 'SENDER', targetCompId: 'TARGET' };

const tags = (wire: string) => wire.split(SOH).filter(Boolean).map(kv => kv.split('='));
const tagValue = (wire: string, tag: string) => tags(wire).filter(([k]) => k === tag).map(([, v]) => v);

describe('FixDefinitionParser with the minimal FIX 4.4 dictionary', () => {
    let parser: FixDefinitionParser;

    beforeAll(async () => {
        parser = await createTestParser();
    });

    it('parses messages, header fields and components', () => {
        expect(parser.getMessageDef('NewOrderSingle')?.id).toBe('D');
        expect(parser.getHeaderFields().map(h => (h.field as any).name ?? (h.field as any).def?.name))
            .toEqual(expect.arrayContaining(['OnBehalfOfCompID', 'DeliverToCompID', 'NoHops']));
        expect(parser.getFieldDef('OnBehalfOfCompID')?.number).toBe('115');
        expect(parser.getFieldDef('DeliverToCompID')?.number).toBe('128');
    });

    it('encodes standard header, custom headers and body in FIX order', () => {
        const msg = parser.getMessageDef('NewOrderSingle')!.clone();
        const wire = parser.encodeToFix(msg, { ClOrdID: 'C1', Instrument: { Symbol: 'ABC' }, Side: '1', OrdType: '2' }, HEADER, undefined,
            { OnBehalfOfCompID: 'OBO', DeliverToCompID: 'DLV' });

        expect(wire.startsWith('8=FIX.4.4' + SOH + '9=')).toBe(true);
        expect(tagValue(wire, '35')).toEqual(['D']);
        expect(tagValue(wire, '49')).toEqual(['SENDER']);
        expect(tagValue(wire, '56')).toEqual(['TARGET']);
        expect(tagValue(wire, '115')).toEqual(['OBO']);
        expect(tagValue(wire, '128')).toEqual(['DLV']);
        expect(tagValue(wire, '11')).toEqual(['C1']);
        expect(tagValue(wire, '55')).toEqual(['ABC']);
        expect(tagValue(wire, '10')).toHaveLength(1);
    });

    it('drops empty custom header values instead of sending empty tags', () => {
        const msg = parser.getMessageDef('Heartbeat')!.clone();
        const wire = parser.encodeToFix(msg, {}, { ...HEADER, msgType: '0' }, undefined, { OnBehalfOfCompID: '', DeliverToCompID: undefined });
        expect(tagValue(wire, '115')).toEqual([]);
        expect(tagValue(wire, '128')).toEqual([]);
    });

    it('decodes a message body and leaves standard header tags out of the value', () => {
        const msg = parser.getMessageDef('NewOrderSingle')!.clone();
        const wire = parser.encodeToFix(msg, { ClOrdID: 'C1', Instrument: { Symbol: 'ABC' }, Side: '1', OrdType: '2' }, HEADER, undefined,
            { OnBehalfOfCompID: 'OBO' });

        const decoded = parser.decodeFixMessage(wire)!;
        expect(decoded.header).toMatchObject({ msgType: 'D', sequence: 7, senderCompId: 'SENDER', targetCompId: 'TARGET' });
        expect(decoded.msg.getValue()).toEqual({ ClOrdID: 'C1', Instrument: { Symbol: 'ABC' }, Side: '1', OrdType: '2' });
    });
});

describe('group entries that open with a nested group', () => {
    let parser: FixDefinitionParser;

    beforeAll(async () => {
        parser = await createTestParser();
    });

    it('decodes each entry, starting a new one at the nested group', () => {
        const wire = ['8=FIX.4.4', '9=0', '35=R', '34=1', '49=S', '56=T', '52=20260908-10:00:00.000', '131=Q1', '146=2',
            '711=1', '311=[N/A]', '309=GB00B24FF097', '54=2', '38=100',
            '711=1', '311=[N/A]', '309=GB0378331005', '54=1', '10=000', ''].join(SOH);

        const decoded = parser.decodeFixMessage(wire)!;
        expect(decoded.msg.getValue()).toEqual({
            QuoteReqID: 'Q1',
            NoRelatedSym: [
                { NoUnderlyings: [{ UnderlyingSymbol: '[N/A]', UnderlyingSecurityID: 'GB00B24FF097' }], Side: '2', OrderQty: '100' },
                { NoUnderlyings: [{ UnderlyingSymbol: '[N/A]', UnderlyingSecurityID: 'GB0378331005' }], Side: '1' },
            ],
        });
    });

    it('starts an entry whose expected first item is missing', () => {
        const wire = ['8=FIX.4.4', '9=0', '35=R', '34=1', '49=S', '56=T', '52=20260908-10:00:00.000', '131=Q1', '146=1',
            '54=2', '38=100', '10=000', ''].join(SOH);

        expect(parser.decodeFixMessage(wire)!.msg.getValue()).toEqual({
            QuoteReqID: 'Q1',
            NoRelatedSym: [{ Side: '2', OrderQty: '100' }],
        });
    });

    it('keeps groups still open when the input ends', () => {
        const wire = ['35=R', '131=Q1', '146=1', '711=1', '311=X'].join(SOH);

        expect(parser.decodeFixMessage(wire)!.msg.getValue()).toEqual({
            QuoteReqID: 'Q1',
            NoRelatedSym: [{ NoUnderlyings: [{ UnderlyingSymbol: 'X' }] }],
        });
    });
});

describe('message-level header fields on decode', () => {
    let parser: FixDefinitionParser;

    beforeAll(async () => {
        parser = await createTestParser();
    });

    it('captures OnBehalfOfCompID and DeliverToCompID from the wire as header overrides', () => {
        const msg = parser.getMessageDef('NewOrderSingle')!.clone();
        const wire = parser.encodeToFix(msg, { ClOrdID: 'C1', Side: '1', OrdType: '2' }, HEADER, undefined,
            { OnBehalfOfCompID: 'OBO', DeliverToCompID: 'DLV', PossDupFlag: 'Y' });

        const decoded = parser.decodeFixMessage(wire)!;
        expect(decoded.headerOverrides).toEqual({ OnBehalfOfCompID: 'OBO', DeliverToCompID: 'DLV' });
        // The decoded instance itself stays a plain body: inbound traffic must not carry overrides.
        expect(decoded.msg.getHeaderOverrides()).toBeUndefined();
        expect(decoded.msg.getValue()).toEqual({ ClOrdID: 'C1', Side: '1', OrdType: '2' });
    });

    it('reports no overrides when the wire message has none', () => {
        const msg = parser.getMessageDef('Heartbeat')!.clone();
        const wire = parser.encodeToFix(msg, {}, { ...HEADER, msgType: '0' });
        expect(parser.decodeFixMessage(wire)!.headerOverrides).toBeUndefined();
    });
});

describe('whole message decoding', () => {
    let parser: FixDefinitionParser;
    const wireOf = (...fields: string[]) => fields.join(SOH) + SOH;

    beforeAll(async () => {
        parser = await createTestParser();
    });

    it('returns header, body and trailer of an encoded message', () => {
        const msg = parser.getMessageDef('NewOrderSingle')!.clone();
        const wire = parser.encodeToFix(msg, { ClOrdID: 'C1', Instrument: { Symbol: 'ABC' }, Side: '1', OrdType: '2' }, HEADER, undefined,
            { OnBehalfOfCompID: 'OBO' });

        const whole = parser.decodeWholeMessage(wire)!;
        expect(whole.Header).toEqual({
            BeginString: 'FIX.4.4', BodyLength: tagValue(wire, '9')[0], MsgType: 'D', MsgSeqNum: '7', SendingTime: HEADER.time,
            SenderCompID: 'SENDER', TargetCompID: 'TARGET', OnBehalfOfCompID: 'OBO',
        });
        expect(whole.Body).toEqual(parser.decodeFixMessage(wire)!.msg.getValue());
        expect(whole.Trailer).toEqual({ CheckSum: tagValue(wire, '10')[0] });
        expect(whole.Unknown).toBeUndefined();
        // The sections come in wire order, which is the order the diff shows them in.
        expect(Object.keys(whole)).toEqual(['Header', 'Body', 'Trailer']);
    });

    it('names the fields with their tag numbers on request', () => {
        const wire = wireOf('8=FIX.4.4', '9=5', '35=D', '34=7', '49=SENDER', '56=TARGET', '11=C1', '55=ABC', '453=1', '448=P1', '10=000');

        expect(parser.decodeWholeMessage(wire, true)).toEqual({
            Header: { 'BeginString[8]': 'FIX.4.4', 'BodyLength[9]': '5', 'MsgType[35]': 'D', 'MsgSeqNum[34]': '7', 'SenderCompID[49]': 'SENDER', 'TargetCompID[56]': 'TARGET' },
            Body: { 'ClOrdID[11]': 'C1', 'Symbol[55]': 'ABC', 'NoPartyIDs[453]': [{ 'PartyID[448]': 'P1' }] },
            Trailer: { 'CheckSum[10]': '000' },
        });
    });

    it('keeps repeating groups in the header and at the end of the body', () => {
        const wire = wireOf('8=FIX.4.4', '9=5', '35=D', '34=7', '627=2', '628=HOP1', '629=20260908-10:00:00', '628=HOP2',
            '11=C1', '453=2', '448=P1', '452=1', '448=P2', '452=3', '10=000');

        const whole = parser.decodeWholeMessage(wire)!;
        expect(whole.Header.NoHops).toEqual([{ HopCompID: 'HOP1', HopSendingTime: '20260908-10:00:00' }, { HopCompID: 'HOP2' }]);
        expect(whole.Body).toEqual({ ClOrdID: 'C1', NoPartyIDs: [{ PartyID: 'P1', PartyRole: '1' }, { PartyID: 'P2', PartyRole: '3' }] });
    });

    it('lists the fields that the dictionary does not define for the message', () => {
        // 9001 is in no dictionary, 150 (ExecType) is defined but not part of a NewOrderSingle.
        const wire = wireOf('8=FIX.4.4', '9=5', '35=D', '9001=custom header', '49=SENDER', '11=C1', '150=F', '10=000');

        const whole = parser.decodeWholeMessage(wire)!;
        expect(whole.Header).toEqual({ BeginString: 'FIX.4.4', BodyLength: '5', MsgType: 'D', SenderCompID: 'SENDER' });
        expect(whole.Body).toEqual({ ClOrdID: 'C1' });
        expect(whole.Unknown).toEqual({ '9001': 'custom header', '150': 'F' });
    });

    it('keeps every value of an undefined tag that repeats', () => {
        const whole = parser.decodeWholeMessage(wireOf('8=FIX.4.4', '9=5', '35=D', '11=C1', '9001=a', '9002=x=y', '9001=b', '9001=c', '10=000'))!;
        // By tag, so that a placeholder of the expected message finds the value of the received one.
        expect(whole.Unknown).toEqual({ '9001': ['a', 'b', 'c'], '9002': 'x=y' });
    });

    it('keeps a repeating group whole when a field the message does not define sits inside it', () => {
        // 9001 is in no dictionary, 150 (ExecType) is defined but not part of a NewOrderSingle.
        const wire = wireOf('8=FIX.4.4', '9=5', '35=D', '11=C1', '453=2', '448=P1', '9001=x', '452=1', '448=P2', '150=F', '452=3', '10=000');

        const whole = parser.decodeWholeMessage(wire, true)!;
        expect(whole.Body).toEqual({
            'ClOrdID[11]': 'C1',
            'NoPartyIDs[453]': [{ 'PartyID[448]': 'P1', 'PartyRole[452]': '1' }, { 'PartyID[448]': 'P2', 'PartyRole[452]': '3' }],
        });
        expect(whole.Unknown).toEqual({ '9001': 'x', '150': 'F' });
    });

    it('does not decode a message of a type that is not in the dictionary', () => {
        expect(parser.decodeWholeMessage(wireOf('8=FIX.4.4', '9=5', '35=ZZ', '10=000'))).toBeUndefined();
        expect(parser.decodeWholeMessage(wireOf('8=FIX.4.4', '9=5', '10=000'))).toBeUndefined();
    });

    it('keeps a value that contains "=" whole', () => {
        const wire = wireOf('8=FIX.4.4', '9=5', '35=A', '49=SEN=DER', '98=0', '108=30', '554=c2VjcmV0cHc=', '10=000');

        expect(parser.decodeFixMessage(wire)!.msg.getValue()).toEqual({ EncryptMethod: '0', HeartBtInt: '30', Password: 'c2VjcmV0cHc=' });
        expect(parser.decodeFixMessage(wire)!.header.senderCompId).toBe('SEN=DER');
        expect(parser.decodeWholeMessage(wire)!.Header.SenderCompID).toBe('SEN=DER');
    });
});
