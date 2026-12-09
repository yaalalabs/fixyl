import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_HB_INTERVAL, FixVersion } from './FixDefs';

const mocks = vi.hoisted(() => {
    const globalParamsWrites: string[] = [];
    const globalParamsFile = JSON.stringify({ ORD: { value: 'ORD_' }, ACC: { value: 'ACC-1' } });
    return {
        globalParamsWrites,
        globalFileManager: {
            readFile: vi.fn(async () => ({ requestId: 0, fileData: { data: globalParamsFile, lastUpdatedTime: '', size: 0 } })),
            writeFile: vi.fn(async (_path: string, content: string) => { globalParamsWrites.push(content); return { requestId: 0, status: true }; }),
        },
        profileService: { saveSessionParameters: vi.fn(() => true), addOrEditProfile: vi.fn(() => true) },
    };
});

vi.mock('../GlobalServiceRegistry', async () => {
    const { GlobalParameterService } = await import('../GlobalParameterService');
    const { dictionaryFileManager } = await import('src/test-support/testDictionary');
    const appManager = { getWorkingDir: () => '/wd', getGlobalParametersFile: () => '/wd/global_params.json' };
    return {
        GlobalServiceRegistry: {
            fileManger: dictionaryFileManager,
            globalParamsManager: new GlobalParameterService(appManager as any, mocks.globalFileManager as any),
            profile: mocks.profileService,
            favoriteManager: { getFavorite: vi.fn() },
            socket: { createSocket: vi.fn() },
        },
    };
});
vi.mock('src/common/Toast/Toast', () => ({ Toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('src/translations/language-manager', () => ({ LM: { getMessage: (key: string) => key } }));
vi.mock('../log-management/LogService', () => ({ LogService: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }));

import { FixSession, MessageRefError, ServerSideFixClientSession } from './FixSession';
import { buildOrderFollowUp } from './FixMessageActions';
import { Toast } from 'src/common/Toast/Toast';
import { GlobalServiceRegistry } from '../GlobalServiceRegistry';
import { SOH } from './FixDefinitionParser';
import { Subject } from 'rxjs';
import { MINIMAL_FIX44_PATH } from 'src/test-support/testDictionary';

const tagValue = (wire: string, tag: string) => wire.split(SOH).filter(Boolean).map(kv => kv.split('=')).filter(([k]) => k === tag).map(([, v]) => v);

const until = async (condition: () => any) => {
    for (let i = 0; i < 100 && !condition(); i++) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    if (!condition()) throw new Error('condition never became true');
};

const createProfile = () => ({
    name: 'test-profile', type: 'CLIENT' as const, ip: '127.0.0.1', port: 9876,
    senderCompId: 'SENDER', targetCompId: 'TARGET', dictionaryLocation: '/dictionary.xml', fixVersion: FixVersion.FIX_4,
    username: '', password: '',
    headerFields: { OnBehalfOfCompID: 'PROFILE_OBO' },
    sessionParams: { SESS: { value: 'S_' } },
});

/** Creates a session whose socket writes are captured instead of going to the network. */
const createSession = async (profile = createProfile()) => {
    const session = new FixSession(profile as any);
    await until(() => session.getMessageDef('NewOrderSingle'));
    const sent: string[] = [];
    (session as any).writeToSocket = async (data: string) => { sent.push(data); return true; };
    return { session, sent, profile };
};

const newOrder = (session: FixSession, clOrdId: string) => {
    const msg = session.createNewMessageInst('NewOrderSingle')!;
    msg.setValue({ ClOrdID: clOrdId, Instrument: { Symbol: 'ABC' }, Side: '1', OrdType: '1', TransactTime: '20260908-10:00:00.000' });
    return msg;
};

describe('FixSession parameter counter persistence', () => {
    beforeEach(async () => {
        await until(() => Object.keys(GlobalServiceRegistry.globalParamsManager.getGlobalParameters()).length > 0);
        mocks.globalParamsWrites.length = 0;
        mocks.globalFileManager.writeFile.mockClear();
        mocks.profileService.saveSessionParameters.mockClear();
        delete GlobalServiceRegistry.globalParamsManager.getGlobalParameters().ORD.count;
        GlobalServiceRegistry.globalParamsManager.persistIfChanged();
        mocks.globalParamsWrites.length = 0;
    });

    it('writes the incremented global counter to global_params.json after every send that changed it', async () => {
        const { session, sent } = await createSession();

        await session.send(newOrder(session, '{incr:ORD}'));
        expect(tagValue(sent[0], '11')).toEqual(['ORD_1']);
        expect(mocks.globalParamsWrites).toHaveLength(1);
        expect(JSON.parse(mocks.globalParamsWrites[0]).ORD).toEqual({ value: 'ORD_', count: 1 });

        await session.send(newOrder(session, '{incr:ORD}'));
        expect(tagValue(sent[1], '11')).toEqual(['ORD_2']);
        expect(JSON.parse(mocks.globalParamsWrites[1]).ORD).toEqual({ value: 'ORD_', count: 2 });

        await session.send(newOrder(session, '{get:ACC}'));
        expect(tagValue(sent[2], '11')).toEqual(['ACC-1']);
        expect(mocks.globalParamsWrites).toHaveLength(2);
        expect(mocks.profileService.saveSessionParameters).not.toHaveBeenCalled();
    });

    it('persists session parameters when a session counter changes, without the full profile save', async () => {
        const { session, sent, profile } = await createSession();

        await session.send(newOrder(session, '{incr:SESS}'));
        expect(tagValue(sent[0], '11')).toEqual(['S_1']);
        expect(mocks.profileService.saveSessionParameters).toHaveBeenCalledTimes(1);
        expect(mocks.profileService.saveSessionParameters).toHaveBeenCalledWith(profile);
        expect(profile.sessionParams.SESS).toEqual({ value: 'S_', count: 1 });
        expect(mocks.profileService.addOrEditProfile).not.toHaveBeenCalled();
        expect(mocks.globalParamsWrites).toHaveLength(0);

        await session.send(newOrder(session, 'PLAIN'));
        expect(mocks.profileService.saveSessionParameters).toHaveBeenCalledTimes(1);
    });

    it('does not re-save the profile after an explicit parameter edit that already saved it', async () => {
        const { session } = await createSession();

        session.setSessionParameter('NEW', 'n_');
        expect(mocks.profileService.addOrEditProfile).toHaveBeenCalledTimes(1);
        mocks.profileService.saveSessionParameters.mockClear();

        await session.send(newOrder(session, 'PLAIN'));
        expect(mocks.profileService.saveSessionParameters).not.toHaveBeenCalled();

        session.removeSessionParameter('NEW');
        await session.send(newOrder(session, 'PLAIN'));
        expect(mocks.profileService.saveSessionParameters).not.toHaveBeenCalled();
        mocks.profileService.addOrEditProfile.mockClear();
    });

    it('also persists counters used by scenario runs, which pass an explicit merged parameter map', async () => {
        const { session, sent } = await createSession();
        const merged = { ...session.getSessionParameters(true), CAPTURED: { value: 'X' } };

        await session.send(newOrder(session, '{incr:ORD}'), merged);
        expect(tagValue(sent[0], '11')).toEqual(['ORD_1']);
        expect(JSON.parse(mocks.globalParamsWrites[0]).ORD).toEqual({ value: 'ORD_', count: 1 });
    });

    it('still persists and releases the send lock when the socket write fails', async () => {
        const { session } = await createSession();
        (session as any).writeToSocket = async () => { throw new Error('socket closed'); };

        await expect(session.send(newOrder(session, '{incr:ORD}'))).rejects.toThrow('socket closed');
        expect(JSON.parse(mocks.globalParamsWrites[0]).ORD).toEqual({ value: 'ORD_', count: 1 });

        (session as any).writeToSocket = async () => true;
        await expect(session.send(newOrder(session, 'PLAIN'))).resolves.toBeUndefined();
    });
});

describe('FixSession message-level header overrides', () => {
    it('message-level values win over the profile header fields, empty values fall back', async () => {
        const { session, sent } = await createSession();

        const plain = newOrder(session, 'C1');
        await session.send(plain);
        expect(tagValue(sent[0], '115')).toEqual(['PROFILE_OBO']);
        expect(tagValue(sent[0], '128')).toEqual([]);

        const overridden = newOrder(session, 'C2');
        overridden.setHeaderOverrides({ OnBehalfOfCompID: 'MSG_OBO', DeliverToCompID: 'MSG_DLV' });
        await session.send(overridden);
        expect(tagValue(sent[1], '115')).toEqual(['MSG_OBO']);
        expect(tagValue(sent[1], '128')).toEqual(['MSG_DLV']);

        const partial = newOrder(session, 'C3');
        partial.setHeaderOverrides({ OnBehalfOfCompID: '', DeliverToCompID: 'ONLY_DLV' });
        await session.send(partial);
        expect(tagValue(sent[2], '115')).toEqual(['PROFILE_OBO']);
        expect(tagValue(sent[2], '128')).toEqual(['ONLY_DLV']);
    });

    it('overrides work without any profile header fields and support parameter fillers', async () => {
        const profile = { ...createProfile(), headerFields: undefined };
        const { session, sent } = await createSession(profile as any);

        const msg = newOrder(session, 'C1');
        msg.setHeaderOverrides({ OnBehalfOfCompID: '{get:ACC}' });
        await session.send(msg);
        expect(tagValue(sent[0], '115')).toEqual(['ACC-1']);
        expect(tagValue(sent[0], '128')).toEqual([]);
    });

    it('a resend replays the message with its overrides and the PossDupFlag', async () => {
        const { session, sent } = await createSession();
        session.enableResendRequest(true);

        const msg = newOrder(session, 'C1');
        msg.setHeaderOverrides({ DeliverToCompID: 'MSG_DLV' });
        await session.send(msg);

        const resendRequest = session.createNewMessageInst('ResendRequest')!;
        resendRequest.setValue({ BeginSeqNo: '1', EndSeqNo: '0' });
        (session as any).onResendRequest(resendRequest);
        await until(() => sent.length === 2);

        expect(tagValue(sent[1], '34')).toEqual(['1']);
        expect(tagValue(sent[1], '43')).toEqual(['Y']);
        expect(tagValue(sent[1], '115')).toEqual(['PROFILE_OBO']);
        expect(tagValue(sent[1], '128')).toEqual(['MSG_DLV']);
        expect(tagValue(sent[1], '11')).toEqual(['C1']);
    });
});

describe('FixSession decode paths and resend snapshots', () => {
    it('keeps wire header tags as overrides on the raw-message path but not on inbound traffic', async () => {
        const { session } = await createSession();
        const msg = newOrder(session, 'C1');
        msg.setHeaderOverrides({ OnBehalfOfCompID: 'RAW_OBO' });
        const wire = session.encodeToFix({ msgType: 'D', sequence: 1, time: '20260908-10:00:00.000', senderCompId: 'S', targetCompId: 'T' }, msg);

        const raw = session.decodeFixMessage(wire)!;
        expect(raw.getHeaderOverrides()).toEqual({ OnBehalfOfCompID: 'RAW_OBO' });
        expect(raw.getValue().ClOrdID).toBe('C1');

        const inbound: any[] = [];
        session.getFixEventObservable().subscribe(event => { if (event.data?.direction === 'IN') inbound.push(event.data.msg); });
        (session as any).onData(wire);
        expect(inbound).toHaveLength(1);
        expect(inbound[0].getHeaderOverrides()).toBeUndefined();
        expect(inbound[0].getValue().ClOrdID).toBe('C1');
    });

    it('resends what was sent under a sequence number even if the form instance changed since', async () => {
        const { session, sent } = await createSession();
        session.enableResendRequest(true);

        const instance = newOrder(session, 'FIRST');
        instance.setHeaderOverrides({ OnBehalfOfCompID: 'FIRST_OBO' });
        await session.send(instance);

        instance.setValue({ ...instance.getValue(), ClOrdID: 'SECOND' });
        instance.setHeaderOverrides({ OnBehalfOfCompID: 'SECOND_OBO' });
        await session.send(instance);

        const resendRequest = session.createNewMessageInst('ResendRequest')!;
        resendRequest.setValue({ BeginSeqNo: '1', EndSeqNo: '2' });
        (session as any).onResendRequest(resendRequest);
        await until(() => sent.length === 4);

        expect(tagValue(sent[2], '34')).toEqual(['1']);
        expect(tagValue(sent[2], '11')).toEqual(['FIRST']);
        expect(tagValue(sent[2], '115')).toEqual(['FIRST_OBO']);
        expect(tagValue(sent[3], '34')).toEqual(['2']);
        expect(tagValue(sent[3], '11')).toEqual(['SECOND']);
        expect(tagValue(sent[3], '115')).toEqual(['SECOND_OBO']);
    });

    it('notifies parameter listeners when a session counter changes', async () => {
        const { session } = await createSession();
        const updates = vi.fn();
        session.getParameterUpdateObservable().subscribe(updates);

        await session.send(newOrder(session, 'PLAIN'));
        expect(updates).not.toHaveBeenCalled();
        await session.send(newOrder(session, '{incr:SESS}'));
        expect(updates).toHaveBeenCalledTimes(1);
    });
});

const createLogon = (session: FixSession | ServerSideFixClientSession) => {
    const msg = session.createNewMessageInst('Logon')!;
    msg.setValue({ EncryptMethod: '0', HeartBtInt: '30' });
    return msg;
};

describe('FixSession auto-login initiator vs acceptor', () => {
    beforeEach(() => {
        vi.mocked(GlobalServiceRegistry.favoriteManager.getFavorite).mockReset();
    });

    it('client auto-login still sends Logon on ready', async () => {
        const profile = { ...createProfile(), autoLoginEnabled: true, autoLoginMsg: 'MyLogon' };
        const { session, sent } = await createSession(profile as any);
        const loginMsg = createLogon(session);
        vi.mocked(GlobalServiceRegistry.favoriteManager.getFavorite).mockResolvedValue(loginMsg);

        (session as any).connected = true;
        await (session as any).evaluteAndSendReady();
        await until(() => sent.length > 0);

        expect(GlobalServiceRegistry.favoriteManager.getFavorite).toHaveBeenCalledWith('MyLogon', session);
        expect(tagValue(sent[0], '35')).toEqual(['A']);
    });

    it('server-side session waits for inbound Logon then auto-replies once', async () => {
        const profile = {
            name: 'server-profile', type: 'SERVER' as const, port: 9876,
            senderCompId: 'SERVER', targetCompId: 'CLIENT',
            dictionaryLocation: MINIMAL_FIX44_PATH, fixVersion: FixVersion.FIX_4,
            autoLoginEnabled: true, autoLoginMsg: 'ServerLogon',
        };
        const socketEvents = new Subject<any>();
        const mockSocket = {
            write: vi.fn(),
            end: vi.fn(),
            getSocketEventObservable: () => socketEvents.asObservable(),
        };
        const session = new ServerSideFixClientSession(profile as any, mockSocket as any);
        const sent: string[] = [];
        (session as any).writeToSocket = async (data: string) => { sent.push(data); return true; };

        await until(() => session.isReady());
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(sent).toHaveLength(0);
        expect(GlobalServiceRegistry.favoriteManager.getFavorite).not.toHaveBeenCalled();

        const reply = createLogon(session);
        vi.mocked(GlobalServiceRegistry.favoriteManager.getFavorite).mockResolvedValue(reply);

        // Build an inbound Logon using a throwaway client session for encoding helpers.
        const { session: encoder } = await createSession();
        const inbound = createLogon(encoder);
        const wire = encoder.encodeToFix(
            { msgType: 'A', sequence: 1, time: '20260908-10:00:00.000', senderCompId: 'CLIENT', targetCompId: 'SERVER' },
            inbound,
        );

        (session as any).onData(wire);
        await until(() => sent.length === 1);

        expect(GlobalServiceRegistry.favoriteManager.getFavorite).toHaveBeenCalledWith('ServerLogon', session);
        expect(tagValue(sent[0], '35')).toEqual(['A']);

        (session as any).onData(wire);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(sent).toHaveLength(1);

        session.destroy();
    });
});

describe('FixSession test request setting', () => {
    beforeEach(() => {
        mocks.profileService.addOrEditProfile.mockClear();
    });

    it('is on for profiles saved before the setting existed and follows the profile otherwise', async () => {
        const legacy = await createSession();
        expect(legacy.session.isTestRequestEnabled()).toBe(true);

        const disabled = await createSession({ ...createProfile(), testRequestEnabled: false } as any);
        expect(disabled.session.isTestRequestEnabled()).toBe(false);

        const enabled = await createSession({ ...createProfile(), testRequestEnabled: true } as any);
        expect(enabled.session.isTestRequestEnabled()).toBe(true);
    });

    it('stores the choice in the profile so the next connection starts with it', async () => {
        const { session, profile } = await createSession();

        session.enableTestRequest(false);
        expect((profile as any).testRequestEnabled).toBe(false);
        expect(mocks.profileService.addOrEditProfile).toHaveBeenCalledWith(profile);
        expect(new FixSession(profile as any).isTestRequestEnabled()).toBe(false);

        session.enableTestRequest(true);
        expect((profile as any).testRequestEnabled).toBe(true);
        expect(new FixSession(profile as any).isTestRequestEnabled()).toBe(true);
    });

    it('sends a TestRequest on a silent interval when enabled and a Heartbeat when disabled', async () => {
        const { session, sent } = await createSession();

        (session as any).sendTestRequest();
        await until(() => sent.length === 1);
        expect(tagValue(sent[0], '35')).toEqual(['1']);
        expect(tagValue(sent[0], '112')).toEqual(['1']);

        session.enableTestRequest(false);
        (session as any).sendTestRequest();
        await until(() => sent.length === 2);
        expect(tagValue(sent[1], '35')).toEqual(['0']);
        expect(tagValue(sent[1], '112')).toEqual([]);

        session.enableHB(false);
        (session as any).sendTestRequest();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(sent).toHaveLength(2);
    });

    it('keeps the choice in memory for acceptor-side sessions, which share the server profile', async () => {
        const profile: any = {
            name: 'server-profile', type: 'SERVER', port: 9876, senderCompId: 'SERVER', targetCompId: 'CLIENT',
            dictionaryLocation: MINIMAL_FIX44_PATH, fixVersion: FixVersion.FIX_4, testRequestEnabled: false,
        };
        const socket = { write: vi.fn(), end: vi.fn(), getSocketEventObservable: () => new Subject<any>().asObservable() };

        const first = new ServerSideFixClientSession(profile, socket as any);
        expect(first.isTestRequestEnabled()).toBe(false);

        first.enableTestRequest(true);
        expect(mocks.profileService.addOrEditProfile).not.toHaveBeenCalled();
        expect(new ServerSideFixClientSession(profile, socket as any).isTestRequestEnabled()).toBe(true);
    });
});

describe('FixSession variables of sent messages', () => {
    it('keeps the variables with the sent message, for the requests that follow from it', async () => {
        const session = new FixSession(createProfile() as any);
        await until(() => session.getMessageDef('NewOrderSingle'));
        const socketEvents = new Subject<any>();
        const written: string[] = [];
        (session as any).socket = {
            write: (data: string) => { written.push(data); setTimeout(() => socketEvents.next({ type: 'result', result: true })); },
            getSocketEventObservable: () => socketEvents,
        };

        await session.send(newOrder(session, '{incr:ORD}'));
        const order = session.getEventHistory()[0].data!;
        expect(order.variables).toEqual({ body: [{ tag: '11', occurrence: 1, variable: '{incr:ORD}' }], header: {} });

        const sentClOrdId = tagValue(written[0], '11')[0];
        expect(sentClOrdId).toMatch(/^ORD_?\d+$/);
        const cancel = buildOrderFollowUp(session, order, 'cancel')!;
        expect(cancel.getValue()).toMatchObject({ OrigClOrdID: sentClOrdId, ClOrdID: '{incr:ORD}', TransactTime: '{auto-gen}' });

        // The cancel request names the order as it was sent and takes the next number itself.
        await session.send(cancel);
        expect(tagValue(written[1], '41')).toEqual([sentClOrdId]);
        expect(tagValue(written[1], '11')[0]).not.toEqual(sentClOrdId);
        expect(tagValue(written[1], '115')).toEqual(['PROFILE_OBO']);

        await session.send(newOrder(session, 'C2'));
        expect(session.getEventHistory()[2].data).not.toHaveProperty('variables');
    });
});

describe('FixSession reference values', () => {
    const header = (msgType: string, sequence: number) => ({ msgType, sequence, time: '20260908-10:00:00.000', senderCompId: 'TARGET', targetCompId: 'SENDER' });

    /** Lets the session receive a Quote and returns it as the stream would hand it to an action. */
    const receiveQuote = (session: FixSession, sequence: number, value: any) => {
        const quote = session.createNewMessageInst('Quote')!;
        quote.setValue(value);
        (session as any).onData(session.encodeToFix(header('S', sequence), quote));
        const history = session.getEventHistory();
        return history[history.length - 1].data!;
    };

    const orderFromQuote = (session: FixSession, extra: any = {}) => {
        const msg = newOrder(session, 'C1');
        msg.setValue({ ...msg.getValue(), QuoteID: '{ref:Quote.QuoteID}', Price: '{ref:Quote.OfferPx}', ...extra });
        return msg;
    };

    beforeEach(() => {
        vi.mocked(Toast.error).mockClear();
    });

    it('sends the values of the newest message of the referenced type', async () => {
        const { session, sent } = await createSession();
        receiveQuote(session, 1, { QuoteID: 'Q-1', OfferPx: '1.0842' });
        receiveQuote(session, 2, { QuoteID: 'Q-2', OfferPx: '1.0852' });

        await session.send(orderFromQuote(session));
        expect(tagValue(sent[0], '117')).toEqual(['Q-2']);
        expect(tagValue(sent[0], '44')).toEqual(['1.0852']);
    });

    it('reads from the message the send was started on rather than from the newest one', async () => {
        const { session, sent } = await createSession();
        const first = receiveQuote(session, 1, { QuoteID: 'Q-1', OfferPx: '1.0842' });
        receiveQuote(session, 2, { QuoteID: 'Q-2', OfferPx: '1.0852' });

        await session.send(orderFromQuote(session, { ClOrdID: '{ref:*.MsgSeqNum}' }), undefined, first);
        expect(tagValue(sent[0], '117')).toEqual(['Q-1']);
        expect(tagValue(sent[0], '44')).toEqual(['1.0842']);
        expect(tagValue(sent[0], '11')).toEqual(['1']);
    });

    it('refuses to send when a reference has no value, and consumes nothing', async () => {
        const { session, sent } = await createSession();
        receiveQuote(session, 1, { QuoteID: 'Q-1' });
        const counterBefore = GlobalServiceRegistry.globalParamsManager.getGlobalParameters().ORD.count;

        const error = await session.send(orderFromQuote(session, { ClOrdID: '{incr:ORD}', Side: '{ref:*.Side}' })).catch(e => e);
        expect(error).toBeInstanceOf(MessageRefError);
        expect(error.unresolved).toEqual([
            { ref: '{ref:*.Side}', failure: 'no_context' }, { ref: '{ref:Quote.OfferPx}', failure: 'no_value' }
        ]);
        expect(error.message).toBe('{ref:*.Side}: message_ref.failure_no_context\n{ref:Quote.OfferPx}: message_ref.failure_no_value');
        expect(Toast.error).toHaveBeenCalledTimes(1);
        expect(sent).toHaveLength(0);
        expect(GlobalServiceRegistry.globalParamsManager.getGlobalParameters().ORD.count).toBe(counterBefore);

        // The refused message took no sequence number.
        await session.send(newOrder(session, 'PLAIN'));
        expect(tagValue(sent[0], '34')).toEqual(['1']);
    });

    it('sends a referenced value as it was received, without reformatting it', async () => {
        const { session, sent } = await createSession();
        receiveQuote(session, 1, { QuoteID: 'Q=1', OfferPx: '1.0842000', ValidUntilTime: '{ref:x}' });
        const quote = session.getEventHistory()[0].data!;
        // The time on the wire has milliseconds, which the typed timestamp path would drop.
        quote.fixMsg = quote.fixMsg.replace(/62=[^\x01]*/, '62=20260908-10:11:12.345');

        await session.send(orderFromQuote(session, { TransactTime: '{ref:Quote.ValidUntilTime}' }));
        expect(tagValue(sent[0], '60')).toEqual(['20260908-10:11:12.345']);
        expect(tagValue(sent[0], '44')).toEqual(['1.0842000']);
        expect(sent[0]).toContain(`${SOH}117=Q=1${SOH}`);
    });

    it('resolves references in the message-level header fields', async () => {
        const { session, sent } = await createSession();
        receiveQuote(session, 1, { QuoteID: 'Q-1', OfferPx: '1.0842' });

        const msg = orderFromQuote(session);
        msg.setHeaderOverrides({ DeliverToCompID: '{ref:Quote.SenderCompID}' });
        await session.send(msg);
        expect(tagValue(sent[0], '128')).toEqual(['TARGET']);
    });

    it('resends the values that were sent, not the ones a newer message would give', async () => {
        const { session, sent } = await createSession();
        session.enableResendRequest(true);
        receiveQuote(session, 1, { QuoteID: 'Q-1', OfferPx: '1.0842' });
        await session.send(orderFromQuote(session));
        receiveQuote(session, 2, { QuoteID: 'Q-2', OfferPx: '1.0852' });

        const resendRequest = session.createNewMessageInst('ResendRequest')!;
        resendRequest.setValue({ BeginSeqNo: '1', EndSeqNo: '0' });
        (session as any).onResendRequest(resendRequest);
        await until(() => sent.length === 2);

        expect(tagValue(sent[1], '43')).toEqual(['Y']);
        expect(tagValue(sent[1], '117')).toEqual(['Q-1']);
        expect(tagValue(sent[1], '44')).toEqual(['1.0842']);
    });

    it('uses a referenced heartbeat interval for its own heartbeat timer', async () => {
        const { session, sent } = await createSession();
        const inbound = createLogon(session);
        inbound.setValue({ EncryptMethod: '0', HeartBtInt: '45' });
        (session as any).onData(session.encodeToFix(header('A', 1), inbound));

        const reply = createLogon(session);
        reply.setValue({ EncryptMethod: '0', HeartBtInt: '{ref:in:Logon.HeartBtInt}' });
        await session.send(reply);
        expect(tagValue(sent[sent.length - 1], '108')).toEqual(['45']);
        expect((session as any).hbMonitor.hbInterval).toBe(45);
        (session as any).hbMonitor.stopHBTimer();
    });

    it('never writes reference text to the socket, from the body, a group or a header field', async () => {
        const { session, sent } = await createSession();
        receiveQuote(session, 1, { QuoteID: 'Q-1', OfferPx: '1.0842' });

        const msg = orderFromQuote(session, { NoPartyIDs: [{ PartyID: '{ref:Quote.TargetCompID}', PartyRole: '1' }] });
        msg.setHeaderOverrides({ OnBehalfOfCompID: '{ref:Quote.QuoteID}' });
        await session.send(msg);
        expect(sent[0]).not.toContain('{ref:');
        expect(tagValue(sent[0], '448')).toEqual(['SENDER']);
        expect(tagValue(sent[0], '115')).toEqual(['Q-1']);
        expect(tagValue(sent[0], '117')).toEqual(['Q-1']);
    });

    it('leaves a parameter map of the caller as it was', async () => {
        const { session, sent } = await createSession();
        receiveQuote(session, 1, { QuoteID: 'Q-1', OfferPx: '1.0842' });

        const parameters = { MINE: { value: 'M-1' } };
        await session.send(orderFromQuote(session, { ClOrdID: '{get:MINE}' }), parameters);
        expect(tagValue(sent[0], '11')).toEqual(['M-1']);
        expect(tagValue(sent[0], '117')).toEqual(['Q-1']);
        expect(parameters).toEqual({ MINE: { value: 'M-1' } });
    });

    it('does not log on automatically with a reference that has no value, and says so once', async () => {
        const profile = { ...createProfile(), autoLoginEnabled: true, autoLoginMsg: 'MyLogon' };
        const { session, sent } = await createSession(profile as any);
        const loginMsg = createLogon(session);
        loginMsg.setValue({ EncryptMethod: '0', HeartBtInt: '{ref:in:Logon.HeartBtInt}' });
        vi.mocked(GlobalServiceRegistry.favoriteManager.getFavorite).mockResolvedValue(loginMsg);
        const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);

        (session as any).connected = true;
        await (session as any).evaluteAndSendReady();
        await until(() => logged.mock.calls.length > 0);
        logged.mockRestore();

        expect(sent).toHaveLength(0);
        expect(Toast.error).toHaveBeenCalledTimes(1);
        expect((session as any).hbMonitor).toBeUndefined();
    });

    it('keeps the default heartbeat interval when the Logon carries one that is not a number', async () => {
        const { session, sent } = await createSession();
        const logon = createLogon(session);
        logon.setValue({ EncryptMethod: '0', HeartBtInt: 'soon' });
        await session.send(logon);

        expect(sent).toHaveLength(1);
        expect((session as any).hbMonitor.hbInterval).toBe(DEFAULT_HB_INTERVAL);
        (session as any).hbMonitor.stopHBTimer();
    });

    it('sends heartbeats while a header field of the profile holds reference text', async () => {
        // References are not resolved in the header fields of a profile: a missing value there
        // would stop every message of the session, the heartbeat included.
        const profile = { ...createProfile(), headerFields: { OnBehalfOfCompID: '{ref:Quote.QuoteID}' } };
        const { session, sent } = await createSession(profile as any);

        (session as any).sendHB();
        await until(() => sent.length === 1);
        expect(tagValue(sent[0], '35')).toEqual(['0']);
        expect(Toast.error).not.toHaveBeenCalled();
    });

    it('previews a reference without sending', async () => {
        const { session } = await createSession();
        const quote = receiveQuote(session, 1, { QuoteID: 'Q-1' });

        expect(session.resolveMessageRef('{ref:Quote.QuoteID}')).toEqual({ value: 'Q-1', from: quote });
        expect(session.resolveMessageRef('{ref:Quote.117}').value).toBe('Q-1');
        expect(session.resolveMessageRef('{ref:Quote.OfferPx}')).toEqual({ failure: 'no_value', from: quote });
        expect(session.resolveMessageRef('{ref:Quote.NotAField}')).toEqual({ failure: 'unknown_field' });
    });
});
