import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestParser } from 'src/test-support/testDictionary';
import { FixDefinitionParser, FixMsgHeader } from './FixDefinitionParser';
import { ActionSource, buildMessageCopy, buildOrderFollowUp, collectVariables, getOrderFollowUpDef, MessageActionSession } from './FixMessageActions';
import { listWireFields, RefMessage } from './FixMessageRef';

const header = (msgType: string): FixMsgHeader => ({ msgType, sequence: 7, time: '20260908-10:00:00.000', senderCompId: 'SENDER', targetCompId: 'TARGET' });

describe('messages that follow from a stream message', () => {
    let parser: FixDefinitionParser;
    let session: MessageActionSession;
    /** What the session has sent and received so far, oldest first. */
    let history: ActionSource[] = [];

    /** A message as the stream holds it, encoded and decoded by the real parser. */
    const message = (name: string, value: any, direction: "IN" | "OUT" = "OUT", headers?: any): RefMessage => {
        const def = parser.getMessageDef(name)!;
        const fixMsg = parser.encodeToFix(def.clone(), value, header(def.id), undefined, headers);
        return { direction, msg: { name }, fixMsg, sequence: 7 };
    };

    const order = () => message('NewOrderSingle', {
        ClOrdID: 'ORD-1', Instrument: { Symbol: 'EUR/USD', SecurityID: 'X1' }, Side: '1', TransactTime: '20260908-10:00:00.000',
        OrderQty: '100', OrdType: '2', Price: '1.0842', QuoteID: 'Q-1', ExpireTime: '20260908-17:30:00.000', Text: 'first try',
        NoPartyIDs: [{ PartyID: 'BANK', PartyRole: '1' }, { PartyID: 'DESK', PartyRole: '11' }]
    });

    beforeAll(async () => {
        parser = await createTestParser();
        session = {
            getAllMessageDefs: () => parser.getAllMessageDefs(),
            projectMessage: (fixMsg, targetName) => parser.projectMessage(fixMsg, targetName),
            decodeFixMessage: fixMsg => {
                const decoded = parser.decodeFixMessage(fixMsg);
                decoded?.msg.setHeaderOverrides(decoded.headerOverrides);
                return decoded?.msg;
            },
            getEventHistory: () => history.map(data => ({ data })),
        };
    });

    beforeEach(() => {
        history = [];
    });

    /**
     * A message as the session sends it: the variables get their values and the session keeps
     * them with the sent message.
     */
    const sent = (name: string, value: any, parameters: any, headers?: any): ActionSource => {
        const def = parser.getMessageDef(name)!.clone();
        def.setValue(value);
        def.setHeaderOverrides(headers);
        const fixMsg = parser.encodeToFix(def, value, header(def.id), parameters, headers);
        const source: ActionSource = { direction: "OUT", msg: { name }, fixMsg, sequence: history.length + 1, variables: collectVariables(def) };
        history.push(source);
        return source;
    };

    const received = (name: string, value: any): ActionSource => {
        const source = message(name, value, "IN");
        history.push(source);
        return source;
    };

    it('reads a message with the definition of another type', () => {
        const source = order();
        const projected = parser.projectMessage(source.fixMsg, 'OrderCancelRequest')!;
        expect(projected.name).toBe('OrderCancelRequest');
        // QuoteID, OrdType, Price, ExpireTime and the parties are not part of a cancel request.
        expect(projected.getValue()).toEqual({
            ClOrdID: 'ORD-1', Instrument: { Symbol: 'EUR/USD', SecurityID: 'X1' }, Side: '1',
            TransactTime: listWireFields(source.fixMsg).find(field => field.tag === '60')!.value, OrderQty: '100', Text: 'first try'
        });
        expect(parser.projectMessage(order().fixMsg, 'NoSuchMessage')).toBeUndefined();
    });

    it('builds a cancel request for an order', () => {
        const cancel = buildOrderFollowUp(session, order(), 'cancel')!;
        expect(cancel.name).toBe('OrderCancelRequest');
        expect(cancel.getValue()).toEqual({
            OrigClOrdID: 'ORD-1', ClOrdID: '{auto-gen}', Instrument: { Symbol: 'EUR/USD', SecurityID: 'X1' }, Side: '1',
            TransactTime: '{auto-gen}', OrderQty: '100', Text: undefined
        });
    });

    it('builds a modify request that keeps price, quantity and the parties', () => {
        const replace = buildOrderFollowUp(session, order(), 'replace')!;
        expect(replace.name).toBe('OrderCancelReplaceRequest');
        expect(replace.getValue()).toEqual({
            OrigClOrdID: 'ORD-1', ClOrdID: '{auto-gen}', Instrument: { Symbol: 'EUR/USD', SecurityID: 'X1' }, Side: '1',
            TransactTime: '{auto-gen}', OrderQty: '100', OrdType: '2', Price: '1.0842',
            // A date stays exact: it is read from the order when the request is sent.
            ExpireTime: '{ref:*.ExpireTime}', Text: undefined,
            NoPartyIDs: [{ PartyID: 'BANK', PartyRole: '1' }, { PartyID: 'DESK', PartyRole: '11' }]
        });
    });

    it('builds the request from an execution report of the order', () => {
        const report = message('ExecutionReport', {
            OrderID: 'EX-9', ClOrdID: 'ORD-1', ExecType: '0', OrdStatus: '0', Instrument: { Symbol: 'EUR/USD' }, Side: '1',
            OrderQty: '100', OrdType: '2', Price: '1.0842', LeavesQty: '100', CumQty: '0', Text: 'accepted'
        }, "IN");

        expect(buildOrderFollowUp(session, report, 'cancel')!.getValue()).toEqual({
            OrigClOrdID: 'ORD-1', OrderID: 'EX-9', ClOrdID: '{auto-gen}', Instrument: { Symbol: 'EUR/USD' }, Side: '1',
            TransactTime: '{auto-gen}', OrderQty: '100', Text: undefined
        });
        expect(buildOrderFollowUp(session, report, 'replace')!.getValue()).toMatchObject({
            OrigClOrdID: 'ORD-1', OrderID: 'EX-9', ClOrdID: '{auto-gen}', OrderQty: '100', OrdType: '2', Price: '1.0842'
        });
    });

    it('chains a modify request: the new request names the ClOrdID of the last one', () => {
        const replace = message('OrderCancelReplaceRequest', { OrigClOrdID: 'ORD-1', ClOrdID: 'ORD-2', Side: '1', OrdType: '2', Price: '1.09' });
        expect(buildOrderFollowUp(session, replace, 'replace')!.getValue()).toMatchObject({ OrigClOrdID: 'ORD-2', ClOrdID: '{auto-gen}', Price: '1.09' });
    });

    describe('variables of the order', () => {
        const parameters = () => ({ ORD: { value: 'ORD_', count: 4 }, ACCOUNT: { value: 'ACC-9' }, DESK: { value: 'DESK-7' } });
        const orderWithVariables = () => sent('NewOrderSingle', {
            ClOrdID: '{incr:ORD}', Account: '{get:ACCOUNT}', Instrument: { Symbol: 'EUR/USD' }, Side: '1', TransactTime: '{auto-gen}',
            OrderQty: '100', OrdType: '2', Price: '1.0842',
            NoPartyIDs: [{ PartyID: 'BANK', PartyRole: '1' }, { PartyID: '{set:DESK}', PartyRole: '11' }]
        }, parameters(), { OnBehalfOfCompID: '{get:DESK}' });

        it('keeps the variables of a sent message, named by tag and position on the wire', () => {
            const source = orderWithVariables();
            expect(source.variables).toEqual({
                body: [
                    { tag: '11', occurrence: 1, variable: '{incr:ORD}' }, { tag: '1', occurrence: 1, variable: '{get:ACCOUNT}' },
                    { tag: '60', occurrence: 1, variable: '{auto-gen}' }, { tag: '448', occurrence: 2, variable: '{set:DESK}' }
                ],
                header: { OnBehalfOfCompID: '{get:DESK}' }
            });
            expect(listWireFields(source.fixMsg).filter(field => ['11', '1', '115'].includes(field.tag)).map(field => field.value))
                .toEqual(['DESK-7', 'ORD_5', 'ACC-9']);
            // A message without variables has nothing to keep.
            expect(collectVariables(parser.getMessageDef('Heartbeat')!.clone())).toBeUndefined();
        });

        it('names the sent order in OrigClOrdID and lets its variables run again', () => {
            const replace = buildOrderFollowUp(session, orderWithVariables(), 'replace')!;
            expect(replace.getValue()).toEqual({
                // The order as it went out, not the counter: that would name an order that does not exist.
                OrigClOrdID: 'ORD_5', ClOrdID: '{incr:ORD}', Account: '{get:ACCOUNT}', Instrument: { Symbol: 'EUR/USD' }, Side: '1',
                TransactTime: '{auto-gen}', OrderQty: '100', OrdType: '2', Price: '1.0842',
                NoPartyIDs: [{ PartyID: 'BANK', PartyRole: '1' }, { PartyID: '{set:DESK}', PartyRole: '11' }]
            });
            expect(replace.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: '{get:DESK}' });

            const cancel = buildOrderFollowUp(session, history[0], 'cancel')!;
            expect(cancel.getValue()).toMatchObject({ OrigClOrdID: 'ORD_5', ClOrdID: '{incr:ORD}', Account: '{get:ACCOUNT}', TransactTime: '{auto-gen}' });
        });

        it('finds the variables of the order from its execution report', () => {
            orderWithVariables();
            received('Heartbeat', {});
            const report = received('ExecutionReport', {
                OrderID: 'EX-9', ClOrdID: 'ORD_5', ExecType: '0', OrdStatus: '0', Account: 'ACC-9', Instrument: { Symbol: 'EUR/USD' }, Side: '1',
                // The other side filled a part: its quantity stays, it is not the one of the order.
                OrderQty: '60', OrdType: '2', Price: '1.0842', LeavesQty: '60', CumQty: '0'
            });

            const replace = buildOrderFollowUp(session, report, 'replace')!;
            expect(replace.getValue()).toMatchObject({
                OrigClOrdID: 'ORD_5', OrderID: 'EX-9', ClOrdID: '{incr:ORD}', Account: '{get:ACCOUNT}', TransactTime: '{auto-gen}', OrderQty: '60'
            });
            // The request takes the route of the order.
            expect(replace.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: '{get:DESK}' });
        });

        it('goes back to the order, not to a later request that only names it', () => {
            orderWithVariables();
            // Sent after the order, with its ClOrdID and by another route.
            const status = sent('OrderStatusRequest', { ClOrdID: 'ORD_5', Instrument: { Symbol: 'EUR/USD' }, Side: '1' }, parameters());
            const report = received('ExecutionReport', { OrderID: 'EX-9', ClOrdID: 'ORD_5', ExecType: '0', OrdStatus: '0', Account: 'ACC-9', Side: '1' });

            [report, status].forEach(source => {
                const cancel = buildOrderFollowUp(session, source, 'cancel')!;
                expect(cancel.getValue()).toMatchObject({ OrigClOrdID: 'ORD_5', ClOrdID: '{incr:ORD}', TransactTime: '{auto-gen}' });
                expect(cancel.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: '{get:DESK}' });
            });
            expect(buildOrderFollowUp(session, report, 'cancel')!.getValue()).toMatchObject({ Account: '{get:ACCOUNT}' });
        });

        it('keeps the variables and the route of a sent request of a type that is not known as an order', () => {
            // No order with this ClOrdID was sent from here: the request stands for itself.
            const status = sent('OrderStatusRequest', { ClOrdID: '{incr:ORD}', Instrument: { Symbol: 'EUR/USD' }, Side: '1' }, parameters(), { OnBehalfOfCompID: '{get:DESK}' });
            const cancel = buildOrderFollowUp(session, status, 'cancel')!;
            expect(cancel.getValue()).toMatchObject({ OrigClOrdID: 'ORD_5', ClOrdID: '{incr:ORD}' });
            expect(cancel.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: '{get:DESK}' });
        });

        it('keeps a value of the report that differs from what the variable gave', () => {
            orderWithVariables();
            const report = received('ExecutionReport', { OrderID: 'EX-9', ClOrdID: 'ORD_5', ExecType: '0', OrdStatus: '0', Account: 'OTHER', Side: '1' });
            expect(buildOrderFollowUp(session, report, 'cancel')!.getValue()).toMatchObject({ OrigClOrdID: 'ORD_5', ClOrdID: '{incr:ORD}', Account: 'OTHER' });
        });

        it('chains requests: each one names the ClOrdID that the last one was sent with', () => {
            const first = buildOrderFollowUp(session, orderWithVariables(), 'replace')!;
            const params = parameters();
            params.ORD.count = 5;
            const second = buildOrderFollowUp(session, sent('OrderCancelReplaceRequest', first.getValue(), params, first.getHeaderOverrides()), 'cancel')!;
            expect(second.getValue()).toMatchObject({ OrigClOrdID: 'ORD_6', ClOrdID: '{incr:ORD}', Account: '{get:ACCOUNT}' });
        });

        it('generates a ClOrdID when the order had a literal one or was not sent from here', () => {
            const literal = sent('NewOrderSingle', { ClOrdID: 'MY-1', Account: '{get:ACCOUNT}', Side: '1', TransactTime: '20260908-10:00:00.000', OrdType: '1' }, parameters());
            expect(buildOrderFollowUp(session, literal, 'cancel')!.getValue()).toMatchObject({ OrigClOrdID: 'MY-1', ClOrdID: '{auto-gen}', Account: '{get:ACCOUNT}', TransactTime: '{auto-gen}' });

            const foreign = received('ExecutionReport', { OrderID: 'EX-1', ClOrdID: 'THEIRS', ExecType: '0', OrdStatus: '0', Side: '1' });
            expect(buildOrderFollowUp(session, foreign, 'cancel')!.getValue()).toMatchObject({ OrigClOrdID: 'THEIRS', ClOrdID: '{auto-gen}' });
            expect(buildOrderFollowUp(session, foreign, 'cancel')!.getHeaderOverrides()).toBeUndefined();
        });

        it('does not take variables from an execution report that this side sent', () => {
            const report = sent('ExecutionReport', { OrderID: '{auto-gen}', ClOrdID: 'ORD-1', ExecType: '0', OrdStatus: '0', Side: '1' }, parameters());
            const orderId = listWireFields(report.fixMsg).find(field => field.tag === '37')!.value;
            expect(buildOrderFollowUp(session, report, 'cancel')!.getValue()).toMatchObject({ OrigClOrdID: 'ORD-1', OrderID: orderId, ClOrdID: '{auto-gen}' });
        });

        it('copies a sent message with its variables, so that counters and generated values run again', () => {
            const copy = buildMessageCopy(session, orderWithVariables())!;
            expect(copy.getValue()).toEqual({
                ClOrdID: '{incr:ORD}', Account: '{get:ACCOUNT}', Instrument: { Symbol: 'EUR/USD' }, Side: '1', TransactTime: '{auto-gen}',
                OrderQty: '100', OrdType: '2', Price: '1.0842',
                NoPartyIDs: [{ PartyID: 'BANK', PartyRole: '1' }, { PartyID: '{set:DESK}', PartyRole: '11' }]
            });
            expect(copy.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: '{get:DESK}' });
        });
    });

    it('offers the requests only for messages of an order', () => {
        expect(getOrderFollowUpDef(session, order(), 'cancel')?.name).toBe('OrderCancelRequest');
        expect(getOrderFollowUpDef(session, order(), 'replace')?.name).toBe('OrderCancelReplaceRequest');

        const quote = message('Quote', { QuoteID: 'Q-1' }, "IN");
        const cancel = message('OrderCancelRequest', { OrigClOrdID: 'ORD-1', ClOrdID: 'ORD-2', Side: '1' });
        const reject = message('OrderCancelReject', { OrderID: 'EX-9', ClOrdID: 'ORD-2', OrigClOrdID: 'ORD-1' }, "IN");
        [quote, cancel, reject].forEach(source => {
            expect(getOrderFollowUpDef(session, source, 'cancel')).toBeUndefined();
            expect(buildOrderFollowUp(session, source, 'replace')).toBeUndefined();
        });
    });

    it('does not offer a request that the dictionary lacks', () => {
        const withoutRequests: MessageActionSession = { ...session, getAllMessageDefs: () => parser.getAllMessageDefs().filter(def => def.id !== 'F' && def.id !== 'G') };
        expect(getOrderFollowUpDef(withoutRequests, order(), 'cancel')).toBeUndefined();
        expect(buildOrderFollowUp(withoutRequests, order(), 'replace')).toBeUndefined();
    });

    it('copies a sent message with its header fields and keeps its dates exact', () => {
        const copy = buildMessageCopy(session, message('NewOrderSingle', {
            ClOrdID: 'ORD-1', Side: '1', TransactTime: '20260908-10:00:00.000', OrdType: '1', ExpireTime: '20260908-17:30:00.000'
        }, "OUT", { OnBehalfOfCompID: 'DESK-7' }))!;

        expect(copy.name).toBe('NewOrderSingle');
        expect(copy.getValue()).toEqual({ ClOrdID: 'ORD-1', Side: '1', TransactTime: '{ref:*.TransactTime}', OrdType: '1', ExpireTime: '{ref:*.ExpireTime}' });
        expect(copy.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: 'DESK-7' });
    });

    it('copies a received message without the routing fields of the other side', () => {
        const copy = buildMessageCopy(session, message('Quote', { QuoteID: 'Q-1', ValidUntilTime: '20260908-10:11:12.000' }, "IN", { OnBehalfOfCompID: 'THEIR-DESK' }))!;
        expect(copy.getValue()).toEqual({ QuoteID: 'Q-1', ValidUntilTime: '{ref:*.ValidUntilTime}' });
        expect(copy.getHeaderOverrides()).toBeUndefined();
    });

    it('refers to a date of a repeating group by its position on the wire', () => {
        const SOH = String.fromCharCode(1);
        const fixMsg = ['8=FIX.4.4', '9=0', '35=W', '34=7', '55=EUR/USD', '268=2',
            '269=0', '270=1.08', '273=10:00:01.123', '269=1', '270=1.09', '273=10:00:02.456', '10=000'].join(SOH) + SOH;
        const copy = buildMessageCopy(session, { direction: "IN", msg: { name: 'MarketDataSnapshotFullRefresh' }, fixMsg, sequence: 7 })!;

        expect(copy.getValue()).toEqual({
            Instrument: { Symbol: 'EUR/USD' },
            NoMDEntries: [
                { MDEntryType: '0', MDEntryPx: '1.08', MDEntryTime: '{ref:*.MDEntryTime}' },
                { MDEntryType: '1', MDEntryPx: '1.09', MDEntryTime: '{ref:*.MDEntryTime[2]}' }
            ]
        });
    });
});
