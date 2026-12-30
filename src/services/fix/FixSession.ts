import moment from 'moment';
import { Observable, Subject, Subscription } from 'rxjs';
import { Toast } from 'src/common/Toast/Toast';
import { LM } from 'src/translations/language-manager';
import { deepCopyObject } from 'src/utils/utils';
import { GlobalServiceRegistry } from '../GlobalServiceRegistry';
import { BaseProfile, Profile, ProfileWithCredentials, ServerProfile, ServerSideClientProfile } from '../profile/ProfileDefs';
import { SocketInst, SocketSSLConfigs } from '../socket-management/SocketManagementSevice';
import { FixDefinitionParser, FixMessageDef, FixMsgHeader } from './FixDefinitionParser';
import { DEFAULT_HB_INTERVAL, FixComplexType, FixFieldDef, HBMonitor, getEffectiveHeaderOverrides } from './FixDefs';
import { collectVariables, SentVariables } from './FixMessageActions';
import { collectMessageRefs, RefFailure, RefMessage, RefResolution, RefSource, resolveMessageRef, resolveMessageRefs, UnresolvedRef } from './FixMessageRef';
import { LogService } from '../log-management/LogService';

const { log } = console;

export enum GatewayType {
    TRADING = "TRADING",
    POST_TRADE = "POST_TRADE"
}

export class SocketTimeOutError extends Error {

    constructor() {
        super("ConnectionError")
        this.name = "SocketTimeOutError";
    }
}

/** A send that was refused because a reference value ("{ref:...}") has no value. Nothing went out. */
export class MessageRefError extends Error {

    constructor(message: string, public readonly unresolved: UnresolvedRef[]) {
        super(message)
        this.name = "MessageRefError";
    }
}

/** Why a reference value has no value, as shown to the user. */
export const getRefFailureText = (failure: RefFailure): string => {
    return LM.getMessage(`message_ref.failure_${failure}`);
}

export enum FixSessionEventType {
    READY,
    DISCONNECT,
    DATA
}

export interface FixSessionEvent {
    event: FixSessionEventType,
    data?: {
        direction: "IN" | "OUT",
        msg: FixMessage,
        timestamp: any,
        length: number,
        fixMsg: string,
        sequence: number,
        /** The variables ({incr:name}, ...) a sent message had in place of values. */
        variables?: SentVariables
    }
}

export interface Parameter {
    value: any;
    count?: number;
}

export type Parameters = { [key: string]: Parameter };

export type FixMessage = FixMessageDef;

const getIntlMessage = (msg: string, options?: any) => {
    return LM.getMessage(`fix_session.${msg}`, options);
}


export abstract class BaseClientFixSession {
    protected type: "SERVER_SIDE_CLIENT" | "CLIENT" = "CLIENT"
    protected socket?: SocketInst;
    protected connected = false;
    protected parserInitialized = false;
    protected socketDataSubject = new Subject<FixSessionEvent>();
    protected parameterUpdateSubject = new Subject<void>();
    protected parser: FixDefinitionParser;

    protected txLock: Promise<any>;
    protected tx: number = 1;
    protected rx: number = 1;
    protected inputStream: string = "";
    protected hbMonitor?: HBMonitor;
    protected testRequestid = 1;
    protected connectedTime: any;
    protected isDestroyed = false;
    protected hbEnabled = true;
    protected testRequestEnabled = true;
    protected autoLoginEnabled = false;
    /** Prevents an acceptor session from auto-replying to more than one inbound Logon. */
    protected logonReplySent = false;
    protected sequenceResetRequestEnabled = false;
    protected resendRequestEnabled = false;
    protected sessionParams: Parameters = {};
    /** JSON of the session parameters as last persisted; lets send() skip redundant profile writes. */
    protected sessionParamsSnapshot = JSON.stringify({});
    protected socketDataEventHistory: FixSessionEvent[] = []

    protected resendCache = new Map<number, { msgDef: FixComplexType, header: FixMsgHeader, parameters?: Parameters }>();

    constructor(public readonly profile: BaseProfile) {
        this.txLock = Promise.resolve();

        this.parser = new FixDefinitionParser({
            path: profile.dictionaryLocation,
            transportDicPath: profile.transportDictionaryLocation,
            fixVersion: profile.fixVersion
        }, GlobalServiceRegistry.fileManger, () => {
            this.parserInitialized = true;
            this.evaluteAndSendReady();
        });

        this.initAutoSessionControlInfo();
    }

    protected initAutoSessionControlInfo() {
        this.autoLoginEnabled = !!this.profile.autoLoginEnabled && !!this.profile.autoLoginMsg;
        this.sequenceResetRequestEnabled = !!this.profile.sequenceResetRequestEnabled;
        this.resendRequestEnabled = !!this.profile.resendRequestEnabled;
        // Profiles saved before the option existed have no value: test requests stay on.
        this.testRequestEnabled = this.profile.testRequestEnabled !== false;
        this.sessionParams = this.profile.sessionParams ? this.profile.sessionParams : {};
        this.sessionParamsSnapshot = JSON.stringify(this.sessionParams);
    }

    protected publishSocketEvent(event: FixSessionEvent) {
        this.socketDataEventHistory.push(event)
        this.socketDataSubject.next(event)
    }

    getEventHistory() {
        return this.socketDataEventHistory;
    }

    getSocket() {
        return this.socket;
    }

    getType() {
        return this.type
    }

    getSessionParameters(includeGlobal: boolean): Parameters {
        return includeGlobal ? { ...GlobalServiceRegistry.globalParamsManager.getGlobalParameters(), ...this.sessionParams } : this.sessionParams;
    }

    setSessionParameter(param: string, value: any) {
        this.sessionParams[param] = { value };
        this.profile.sessionParams = this.sessionParams;
        this.sessionParamsSnapshot = JSON.stringify(this.sessionParams);
        this.updateProfile();
        this.parameterUpdateSubject.next();
    }

    removeSessionParameter(param: string) {
        delete this.sessionParams[param];
        this.profile.sessionParams = this.sessionParams;
        this.sessionParamsSnapshot = JSON.stringify(this.sessionParams);
        this.updateProfile();
        this.parameterUpdateSubject.next();
    }

    /** Emits whenever the session parameters change, including counters incremented by a send. */
    getParameterUpdateObservable(): Observable<void> {
        return this.parameterUpdateSubject.asObservable();
    }

    /**
     * The `{incr:}` field filler increments Parameter.count on the live global and session
     * parameter objects while a message is encoded. Write those counters to disk so they survive
     * an application restart. Cheap no-op when nothing changed; never throws.
     */
    protected persistParameterCounters() {
        try {
            GlobalServiceRegistry.globalParamsManager.persistIfChanged();

            const snapshot = JSON.stringify(this.sessionParams);
            if (snapshot !== this.sessionParamsSnapshot) {
                this.sessionParamsSnapshot = snapshot;
                this.persistSessionParameters();
                this.parameterUpdateSubject.next();
            }
        } catch (error) {
            console.error("Failed to persist parameter counters", error);
        }
    }

    destroy() {
        LogService.log("Session destroyed");
        this.hbMonitor?.stopHBTimer();
        this.connected = false;
        this.parser.destroy();
        this.socket?.end();
        this.socket = undefined;
        this.isDestroyed = true;
    }

    isSessionDestroyed() {
        return this.isDestroyed;
    }

    getProfile(): BaseProfile {
        return this.profile;
    }

    getFixEventObservable(): Observable<FixSessionEvent> {
        return this.socketDataSubject.asObservable();
    }

    getAllMessageDefs(): FixMessageDef[] {
        return this.parser.getAllMessageDefs();
    }

    getMessageDef(name: string): FixMessageDef | undefined {
        return this.parser.getMessageDef(name);
    }

    getFieldDef(name: string): FixFieldDef | undefined {
        return this.parser.getFieldDef(name)
    }

    getFieldDefByTag(tag: string): FixFieldDef | undefined {
        return this.parser.getFieldDefByTag(tag);
    }

    createNewMessageInst(defName: string): FixMessage | undefined {
        const def = this.getMessageDef(defName);
        if (def) {
            return def.clone();
        }

        return undefined;
    }

    enableHB(state: boolean) {
        this.hbEnabled = state;
    }

    /** Kept in the profile, so the choice applies from the first heartbeat of the next connection. */
    enableTestRequest(state: boolean) {
        this.testRequestEnabled = state;
        this.profile.testRequestEnabled = state;
        this.updateProfile();
    }

    enableAutoLogin(state: boolean, preferedLoginMsg: any) {
        this.autoLoginEnabled = state;
        this.profile.autoLoginEnabled = state;
        this.profile.autoLoginMsg = preferedLoginMsg;
        this.updateProfile();
    }

    enableSequenceResetRequest(state: boolean) {
        this.sequenceResetRequestEnabled = state;
        this.profile.sequenceResetRequestEnabled = state;
        this.updateProfile();
    }

    enableResendRequest(state: boolean) {
        this.resendRequestEnabled = state;
        this.profile.resendRequestEnabled = state;
        this.updateProfile();
    }

    protected abstract updateProfile(): void;

    /** Writes the session parameters (including counters) to the profile store. */
    protected abstract persistSessionParameters(): void;

    getConnectedTime() {
        if (this.connectedTime) {
            return moment(this.connectedTime).format("YYYY-MM-DD HH:mm:ss.000");
        }

        return "-"
    }

    isHBEnabled() {
        return this.hbEnabled
    }

    isTestRequestEnabled() {
        return this.testRequestEnabled;
    }

    isAutoLoginEnabled() {
        return this.autoLoginEnabled;
    }

    isSequenceResetRequestEnabled() {
        return this.sequenceResetRequestEnabled;
    }

    isResendRequestEnabled() {
        return this.resendRequestEnabled;
    }

    isReady() {
        return this.connected && this.parserInitialized;
    }

    protected async evaluteAndSendReady() {
        if (this.isReady()) {
            this.publishSocketEvent({ event: FixSessionEventType.READY })
            // Initiator only: acceptors wait for an inbound Logon (see evaluateInputMessage).
            if (this.type === "CLIENT" && this.autoLoginEnabled && this.profile.autoLoginMsg) {
                try {
                    const loginMsg = await GlobalServiceRegistry.favoriteManager.getFavorite(this.profile.autoLoginMsg, this);
                    if (loginMsg) {
                        this.send(loginMsg).catch(error => console.error("Auto login message was not sent", { error }))
                    }
                } catch (error) {
                    console.error("Error occurred while sending auto login message", { error })
                }
            }
        }
    }

    protected async acquireLock(): Promise<() => void> {
        let releaseLock: () => void;
        const nextLock = new Promise<void>(resolve => {
            releaseLock = resolve; // capture the resolver to release the lock
        });
        await this.txLock; // wait for the current lock to resolve
        this.txLock = nextLock;
        return releaseLock!; // return the resolver function to release the lock
    }

    /**
     * The messages that a reference value can read from. `context` is the message an action was
     * started on (a right-click in the message stream); it is preferred over the newest message.
     */
    public getRefSource(context?: RefMessage): RefSource {
        return {
            history: this.socketDataEventHistory,
            context,
            tagOf: name => this.parser.getFieldDef(name)?.number,
        };
    }

    /** What a reference value would send right now. Used by the forms to preview it. */
    public resolveMessageRef(ref: string, context?: RefMessage): RefResolution {
        return resolveMessageRef(ref, this.getRefSource(context));
    }

    /**
     * Resolves the reference values of a message, keyed by the reference text as the encoder
     * expects them. Throws when one has no value, so that a reference never reaches the wire.
     */
    private resolveRefValues(msgDef: FixMessageDef, context?: RefMessage): Parameters | undefined {
        const refs = collectMessageRefs(msgDef.getValue(), msgDef.getHeaderOverrides());
        if (refs.length === 0) {
            return undefined;
        }

        const { values, unresolved } = resolveMessageRefs(refs, this.getRefSource(context));
        if (unresolved.length > 0) {
            const reasons = unresolved.map(({ ref, failure }) => `${ref}: ${getRefFailureText(failure)}`).join("\n");
            Toast.error(LM.getMessage("message_ref.not_sent_title", { msg: msgDef.name }), reasons);
            throw new MessageRefError(reasons, unresolved);
        }

        const refValues: Parameters = {};
        Object.keys(values).forEach(ref => refValues[ref] = { value: values[ref] });
        return refValues;
    }

    /**
     * @param refContext the message the send was started on; reference values prefer it over
     *                   the newest message of its type.
     */
    public async send(msgDef: FixMessageDef, parameters?: Parameters, refContext?: RefMessage): Promise<any> {
        // Before anything else: a message that cannot be completed must not reset the session
        // (Logon), take a sequence number or advance a counter.
        const refValues = this.resolveRefValues(msgDef, refContext);
        const sendParams = parameters ?? this.getSessionParameters(true);
        // The counters of {incr:} live on the parameter objects, which both maps share.
        const resolvedParams = refValues ? { ...sendParams, ...refValues } : sendParams;
        this.evaluateOutputMessage(msgDef, refValues);
        const releaseLock = await this.acquireLock(); // accuire lock
        try {
            const header = this.generateFixMessageHeaders(msgDef, this.tx);
            const result = await this.sendInternal(header, msgDef, resolvedParams);
            if (result) {
                if (this.resendRequestEnabled) {
                    this.resendCache.set(this.tx, {
                        msgDef: this.snapshotMessage(msgDef), header,
                        parameters: resolvedParams ? deepCopyObject(resolvedParams) : undefined
                    });
                }

                this.tx++;
            }
        } catch (error) {
            throw error;
        } finally {
            releaseLock();
            this.persistParameterCounters();
        }
    }

    /**
     * Copies a message's body and header overrides. The forms keep editing the same instance
     * between sends, so the resend cache must hold what was actually sent under a sequence number.
     */
    protected snapshotMessage(msgDef: FixMessageDef): FixMessageDef {
        const snapshot = msgDef.clone();
        snapshot.setValue(deepCopyObject(msgDef.getValue()));
        snapshot.setHeaderOverrides(msgDef.getHeaderOverrides());
        return snapshot;
    }

    protected sendInternal(header: FixMsgHeader, msgDef: FixMessageDef, parameters?: Parameters, additionalHeaders?: any): Promise<any> {
        const data = this.encodeToFix(header, msgDef, parameters, additionalHeaders);
        const variables = collectVariables(msgDef);

        return new Promise(async (resolve, reject) => {
            try {
                const result = await this.writeToSocket(data, variables)
                resolve(result);
            } catch (error) {
                reject(error);
            }
        });
    }

    /** @param variables kept with the sent message in the history of the session */
    protected writeToSocket = (data: string, variables?: SentVariables) => {
        this.socket?.write(data);
        return new Promise((resolve, reject) => {
            let sub: Subscription | undefined;
            try {
                sub = this.socket?.getSocketEventObservable().subscribe(event => {
                    if (event.type === "disconnect") {
                        sub?.unsubscribe();
                        reject(new Error("socket closed"));
                    } else if (event.type === "result") {
                        const msgInst = this.parser.decodeFixMessage(data);
                        if (msgInst) {
                            this.publishSocketEvent({
                                event: FixSessionEventType.DATA, data: {
                                    direction: "OUT",
                                    msg: msgInst.msg as any,
                                    length: data.length,
                                    timestamp: Date.now(),
                                    fixMsg: data,
                                    sequence: msgInst.header.sequence,
                                    ...(variables ? { variables } : {})
                                }
                            })
                        }
                        sub?.unsubscribe();
                        resolve(event.result)
                    }
                })
            } catch (error) {
                sub?.unsubscribe();
                reject(error);
            }
        })
    }

    protected evaluateInputMessage = (msg: FixMessageDef) => {
        switch (msg.name.toLowerCase()) {
            case "testrequest":
                this.sendHB();
                break;
            case "logon":
                if (this.type === "SERVER_SIDE_CLIENT" && this.autoLoginEnabled && this.profile.autoLoginMsg && !this.logonReplySent) {
                    this.logonReplySent = true;
                    void this.sendAcceptorLogonReply();
                } else {
                    this.hbMonitor?.startHBTimer();
                }
                break;
            case "resendrequest":
                this.onResendRequest(msg);
                break;
            case "logout":
                this.disconnect(true);
                const data = msg.getValue();
                if (data.Text) {
                    Toast.error("Logout message: " + data.Text);
                }
                break;

        }
    }

    /** Acceptor auto-login: reply to an inbound Logon with the configured favorite, then start HB. */
    protected async sendAcceptorLogonReply() {
        try {
            const loginMsg = await GlobalServiceRegistry.favoriteManager.getFavorite(this.profile.autoLoginMsg, this);
            if (loginMsg) {
                await this.send(loginMsg);
            }
        } catch (error) {
            this.logonReplySent = false;
            console.error("Error occurred while sending acceptor auto login reply", { error });
        } finally {
            this.hbMonitor?.startHBTimer();
        }
    }

    protected evaluateOutputMessage = (msg: FixMessageDef, refValues?: Parameters) => {
        switch (msg.name.toLowerCase()) {
            case "logon":
                const data = msg.getValue();
                // A field may hold a reference value. The session acts on what will be sent.
                const sent = (name: string) => refValues?.[data[name]]?.value ?? data[name];
                if (sent("ResetSeqNumFlag") === "Y") {
                    this.tx = 1;
                    this.rx = 1;
                    this.testRequestid = 1;
                }

                this.hbMonitor?.stopHBTimer();

                const interval = Number(sent("HeartBtInt") ?? DEFAULT_HB_INTERVAL);
                this.hbMonitor = new HBMonitor(this.sendTestRequest, this.disconnect, this.sendHB,
                    Number.isNaN(interval) ? DEFAULT_HB_INTERVAL : interval);
                break;
        }
    }

    protected onResendRequest = (msg: FixMessageDef) => {
        const beginSeqNo = msg.getFieldValue("BeginSeqNo");
        const endSeqNo = msg.getFieldValue("EndSeqNo");

        if (beginSeqNo && endSeqNo) {
            const trueEnd = Number(endSeqNo) === 0 ? this.tx - 1 : endSeqNo;

            let adminSeqStart = -1;
            for (var i = Number(beginSeqNo); i <= trueEnd; i++) {
                const inst = this.resendCache.get(i);
                if (inst) {
                    if (inst.msgDef.msgcat === "admin" && inst.msgDef.name !== "Reject") {
                        if (adminSeqStart === -1) {
                            adminSeqStart = i;
                        }
                    } else {
                        if (adminSeqStart !== -1) {
                            this.sendSeqReset(adminSeqStart, i);
                        }

                        adminSeqStart = -1;
                        this.resendMsg(inst.msgDef, inst.header, i, inst.parameters);
                    }
                }
            }
            if (adminSeqStart !== -1) {
                this.sendSeqReset(adminSeqStart, i);
            }
        } else {
            console.error("BeginSeqNo or EndSeqNo is missing from the resend request", { beginSeqNo, endSeqNo })
        }
    }

    protected resendMsg(msgDef: FixComplexType, prevHeader: FixMsgHeader, tx: number, parameters?: Parameters) {
        const header = this.generateFixMessageHeaders(msgDef, tx);
        this.sendInternal(header, msgDef, parameters, { PossDupFlag: "Y", OrigSendingTime: moment(prevHeader.time, "YYYYMMDD-HH:mm:ss.000").toISOString() });
    }

    protected sendSeqReset(tx: number, end: number) {
        const msg = this.createNewMessageInst("SequenceReset");
        if (msg) {
            msg.setValue({ GapFillFlag: "Y", NewSeqNo: end });
            this.sendInternal(this.generateFixMessageHeaders(msg, tx), msg);
        }
    }

    protected sendHB = (data?: any) => {
        if (!this.hbEnabled) {
            return;
        }

        const msg = this.createNewMessageInst("Heartbeat");
        if (msg) {
            msg.setValue(data ?? {})
            this.send(msg);
        }
    }

    protected sendTestRequest = () => {
        if (!this.testRequestEnabled) {
            // The heartbeat timer calls this instead of sending a heartbeat on the tick where the
            // counterparty has been silent. Without a test request the heartbeat is still due.
            this.sendHB();
            return;
        }

        const msg = this.createNewMessageInst("TestRequest");
        if (msg) {
            msg.setValue({ TestReqID: this.testRequestid++ });
            this.send(msg);
        }
    }

    public getHeaderFields = () => {
        return this.parser.getHeaderFields();
    }

    public disconnect = async (dontSendMsg?: boolean) => {
        const msg = this.createNewMessageInst("Logout");
        if (!dontSendMsg && msg) {
            msg.setValue({ Text: this.testRequestid++ });
            await this.send(msg);
        }
        this.hbMonitor?.stopHBTimer();
        this.connected = false;
        this.logonReplySent = false;
        this.publishSocketEvent({ event: FixSessionEventType.DISCONNECT });
        await this.socket?.end();
    }

    protected generateFixMessageHeaders = (msgDef: FixMessageDef, tx: number): FixMsgHeader => {
        return {
            msgType: msgDef.id,
            senderCompId: this.profile.senderCompId,
            targetCompId: this.profile.targetCompId,
            sequence: tx,
            time: moment(new Date()).utc().format("YYYYMMDD-HH:mm:ss.000"),
        }
    }

    public encodeToFix = (header: FixMsgHeader, msgDef: FixMessageDef, parameters?: Parameters, additionalHeaders?: any): string => {
        // Precedence, lowest to highest: profile header fields, message-level overrides,
        // headers the session itself has to force (e.g. PossDupFlag on a resend).
        // Deep copy: the encoder strips empty keys from the object it receives.
        let newHeaders: any = {
            ...deepCopyObject(this.profile.headerFields ?? {}),
            ...getEffectiveHeaderOverrides(msgDef.getHeaderOverrides()),
        };

        if (additionalHeaders) {
            newHeaders = { ...newHeaders, ...additionalHeaders }
        }

        return this.parser.encodeToFix(msgDef, msgDef.getValue(), header, parameters, newHeaders)
    }

    /**
     * Decodes a wire message for re-use (raw message tab, message viewers). Message-level header
     * tags found on the wire are kept as overrides so the message can be sent or saved with them.
     */
    public decodeFixMessage = (msg: string) => {
        const decoded = this.parser.decodeFixMessage(msg);
        if (!decoded) {
            return undefined;
        }

        decoded.msg.setHeaderOverrides(decoded.headerOverrides);
        return decoded.msg;
    }

    /** A new message of another type with the fields it shares with a wire message. */
    public projectMessage = (msg: string, targetName: string) => {
        return this.parser.projectMessage(msg, targetName);
    }

    /** Header, body and trailer of a wire message, for the views that compare whole messages. */
    public decodeWholeMessage = (msg: string, keysWithTagNumbers = false) => {
        return this.parser.decodeWholeMessage(msg, keysWithTagNumbers);
    }
}


export class FixSession extends BaseClientFixSession {

    constructor(public readonly profile: ProfileWithCredentials) {
        super(profile)
    }

    protected updateProfile() {
        GlobalServiceRegistry.profile.addOrEditProfile(this.profile);
    }

    protected persistSessionParameters() {
        GlobalServiceRegistry.profile.saveSessionParameters(this.profile);
    }

    private onData(data: string) {
        this.hbMonitor?.resetHB();

        this.inputStream += data;
        let messages: string[] = [];
        let length = this.parser.extractMessages(this.inputStream, messages);
        if (length > 0) {
            this.inputStream = this.inputStream.substring(length);
        }

        messages.forEach(msg => {
            const msgInst = this.parser.decodeFixMessage(msg);

            if (msgInst) {
                this.rx++;
                this.evaluateInputMessage(msgInst.msg);

                this.publishSocketEvent({
                    event: FixSessionEventType.DATA, data: {
                        direction: "IN",
                        msg: msgInst.msg,
                        length: msg.length,
                        timestamp: Date.now(),
                        fixMsg: msg,
                        sequence: msgInst.header.sequence
                    }
                })
            }
        });
    }


    private onDisconnect() {
        log('(' + this.profile.name + ') disconnected');
        this.connected = false;
        this.publishSocketEvent({ event: FixSessionEventType.DISCONNECT })
        Toast.error(getIntlMessage("msg_disconnect", { name: this.profile.name, ip: this.profile.ip }))
    }

    async connect(): Promise<void> {
        if (this.socket) {
            this.socket.end();
            this.socket = undefined;
        }

        const { ip, port } = this.profile;
        const sslConfigs: SocketSSLConfigs = {
            sslEnabled: this.profile.sslEnabled, sslProtocol: this.profile.sslProtocol
            , sslCACertificate: this.profile.sslCACertificate, sslServerName: this.profile.sslServerName
            , sslCertificate: this.profile.sslCertificate, sslCertificatePassword: this.profile.sslCertificatePassword
        };
        this.socket = GlobalServiceRegistry.socket.createSocket(ip, port, sslConfigs);

        return new Promise(async (resolve, reject) => {
            try {

                await new Promise((resolve, reject) => {
                    log('(' + this.profile.name + ') connecting to ' + ip + ':' + port);
                    this.socket?.getSocketEventObservable().subscribe(event => {
                        switch (event.type) {
                            case "connect":
                                log('(' + this.profile.name + ') connected');
                                this.connected = true;
                                this.evaluteAndSendReady();
                                this.connectedTime = Date.now();
                                resolve(this.socket);
                                break;
                            case "error":
                                log('(' + this.profile.name + ') connection error', event.error);
                                this.connected = false;
                                this.publishSocketEvent({ event: FixSessionEventType.DISCONNECT })
                                reject(event.error ? new Error(event.error) : new SocketTimeOutError());
                                break;
                            case "disconnect":
                                this.onDisconnect();
                                break;
                            case "data":
                                this.onData(event.data);
                                break;
                        }
                    })
                })
            } catch (error) {
                reject(error);
            }

            resolve();
        });
    }
}

export class ServerSideFixClientSession extends BaseClientFixSession {
    protected type: "SERVER_SIDE_CLIENT" | "CLIENT" = "SERVER_SIDE_CLIENT"

    constructor(public readonly profile: ServerSideClientProfile, socket: SocketInst) {
        super(profile)
        this.socket = socket;
        this.connected = true;
        this.listenToEvents()
    }

    protected updateProfile() {
        // GlobalServiceRegistry.profile.addOrEditProfile(this.profile);
    }

    protected persistSessionParameters() {
        // Server side client sessions share the server profile, which is not persisted from here.
    }

    private onData(data: string) {
        this.hbMonitor?.resetHB();

        this.inputStream += data;
        let messages: string[] = [];
        let length = this.parser.extractMessages(this.inputStream, messages);
        if (length > 0) {
            this.inputStream = this.inputStream.substring(length);
        }

        messages.forEach(msg => {
            const msgInst = this.parser.decodeFixMessage(msg);

            if (msgInst) {
                this.rx++;
                this.evaluateInputMessage(msgInst.msg);

                this.publishSocketEvent({
                    event: FixSessionEventType.DATA, data: {
                        direction: "IN",
                        msg: msgInst.msg,
                        length: msg.length,
                        timestamp: Date.now(),
                        fixMsg: msg,
                        sequence: msgInst.header.sequence
                    }
                })
            }
        });
    }

    private onDisconnect() {
        log('server side client disconnected');
        this.connected = false;
        this.logonReplySent = false;
        this.publishSocketEvent({ event: FixSessionEventType.DISCONNECT })
        Toast.error(getIntlMessage("msg_server_disconnect"))
    }

    async listenToEvents(): Promise<void> {
        log('listening to server side client events');
        this.socket?.getSocketEventObservable().subscribe(event => {
            switch (event.type) {
                case "error":
                    this.connected = false;
                    this.publishSocketEvent({ event: FixSessionEventType.DISCONNECT })
                    break;
                case "disconnect":
                    this.onDisconnect();
                    break;
                case "data":
                    this.onData(event.data);
                    break;
            }
        })
    }
}