import { removeFalsyKeys } from "src/utils/utils";
import { FixVersion, FixXmlNode, FixFieldDef, FixComplexType, FixField, Parameters, HeaderOverrides, MESSAGE_LEVEL_HEADER_FIELDS } from "./FixDefs";

const parser = require('xml-reader');

function mergeIntoObject(target: any, source: any) {
    for (const key in source) {
        if (source.hasOwnProperty(key)) {
            if (
                typeof source[key] === "object" &&
                source[key] !== null &&
                !Array.isArray(source[key])
            ) {
                if (!target[key] || typeof target[key] !== "object") {
                    target[key] = {}; // Ensure nested object exists
                }
                mergeIntoObject(target[key], source[key]); // Recursively merge
            } else {
                target[key] = source[key]; // Direct assignment for non-objects
            }
        }
    }
}

export type FixMessageDef = FixComplexType;
export const SOH = String.fromCharCode(1);

/** Splits "tag=value" at the first "=". A value may contain "=" itself (base64 padding, free text). */
const splitField = (field: string): string[] => {
    const pos = field.indexOf('=');
    return pos === -1 ? [field] : [field.substring(0, pos), field.substring(pos + 1)];
}

/**
 * A whole message in the form the diff viewers show it. decodeFixMessage only gives the body,
 * because header and trailer tags are not part of a message definition.
 */
export interface FixWholeMessage {
    Header: any;
    Body: any;
    Trailer: any;
    /**
     * Fields on the wire that the dictionary does not define for this message: their values by
     * tag, a list of values for a tag that repeats.
     */
    Unknown?: { [tag: string]: string | string[] };
}

const EXCLUDED_HEADERS = ["BeginString", "BodyLength", "MsgType", "SenderCompID", "TargetCompID", "MsgSeqNum", "SendingTime"];
export interface FixMsgHeader {
    msgType: string;
    sequence: number;
    time: any;
    senderCompId: string;
    targetCompId: string;
}

export class FixDefinitionParser {
    private VERSION = 'FIX.4.4';
    private BEGIN_STRING = '8=' + this.VERSION;
    private messageMap = new Map<string, FixComplexType>();
    private messageTypeMap = new Map<string, FixComplexType>();
    private fieldMap = new Map<string, FixFieldDef>();
    /** The fields by tag number. Filled on first use, once the dictionary is loaded. */
    private fieldTagMap = new Map<string, FixFieldDef>();
    private componentMap = new Map<string, FixComplexType>();
    private headerFields = new Map<string, { field: FixComplexType | FixField, type: "field" | "component" | "group" }>();
    /** The standard header and trailer as message-like definitions, to decode those parts of a message. */
    private headerDef?: FixComplexType;
    private trailerDef?: FixComplexType;

    constructor(private readonly dictionaryInfo: {
        path: string,
        fixVersion: FixVersion,
        transportDicPath?: string,
    }, private fileManager: { readFile: (path: string) => Promise<any> }, private readyCB: () => void) {

        this.parseDefinition();
    }

    private parseDefinition() {
        console.log('parser parseDefinition====>', this.dictionaryInfo);
        this.loadDictionary(this.dictionaryInfo.path, true, () => {
            console.log('parser parseDefinition1====>', this.dictionaryInfo);
            if (!this.dictionaryInfo.transportDicPath) {
                console.log('parser parseDefinition2====>', this.dictionaryInfo);
                this.readyCB()
            } else {
                console.log('parser parseDefinition3====>', this.dictionaryInfo);
                this.loadDictionary(this.dictionaryInfo.transportDicPath, true, () => {
                    console.log('parser parseDefinition4====>', this.dictionaryInfo);
                    this.readyCB()
                })
            }
        })
    }

    private setVersionInfo(xmlObj: FixXmlNode) {
        if (this.dictionaryInfo.fixVersion === FixVersion.FIX_5) {
            this.VERSION = xmlObj.attributes.type
        } else {
            this.VERSION = "FIX";
        }

        this.VERSION += `.${xmlObj.attributes.major}.${xmlObj.attributes.minor}`
        this.BEGIN_STRING = '8=' + this.VERSION;
    }

    private loadDictionary(path: string, setVersionInfo: boolean, done: () => void) {
        this.fileManager.readFile(path).then((data) => {
            const { fileData } = data;
            if (fileData) {
                const xmlObj: FixXmlNode = parser.parseSync(fileData.data);

                if (setVersionInfo) {
                    this.setVersionInfo(xmlObj);
                }

                const messages: FixXmlNode = xmlObj.children.find(inst => inst.name === "messages") as any;
                const fields: FixXmlNode = xmlObj.children.find(inst => inst.name === "fields") as any;
                const components: FixXmlNode = xmlObj.children.find(inst => inst.name === "components") as any;
                const header: FixXmlNode = xmlObj.children.find(inst => inst.name === "header") as any;

                fields.children.forEach((inst) => {
                    const field = new FixFieldDef(inst)
                    this.fieldMap.set(field.name, field);
                })

                components.children.forEach((inst) => {
                    const comp = new FixComplexType(inst, this.fieldMap)
                    this.componentMap.set(comp.name, comp);
                })

                this.componentMap.forEach(comp => {
                    comp.resolveFields(this.componentMap)
                })

                messages.children.forEach((inst) => {
                    if (!inst.name) {
                        return;
                    }
                    const comp = new FixComplexType(inst, this.fieldMap)
                    this.messageMap.set(comp.name, comp);
                    this.messageTypeMap.set(comp.id, comp);
                }, {})

                this.messageMap.forEach(comp => {
                    comp.resolveFields(this.componentMap)
                })

                header.children.forEach((inst) => {
                    if (inst.name === "field") {
                        const fieldDef = this.fieldMap.get(inst.attributes.name)
                        if (fieldDef) {
                            if (EXCLUDED_HEADERS.includes(inst.attributes.name)) {
                                return;
                            }

                            const field = new FixField(fieldDef, inst.attributes.required === "Y")
                            this.headerFields.set(field.def.name, { field, type: "field" });
                        }
                    } else if (inst.name === "group") {
                        const field = new FixComplexType(inst, this.fieldMap)
                        this.headerFields.set(field.name, { field, type: "group" });
                    } else if (inst.name === "component") {
                        const field = new FixComplexType(inst, this.fieldMap)
                        this.headerFields.set(field.name, { field, type: "component" });
                    }
                })

                this.headerFields.forEach((comp) => {
                    if (comp.type === "component" || comp.type === "group") {
                        (comp.field as FixComplexType).resolveFields(this.componentMap)
                    }
                })

                // With a transport dictionary, only one of the two files defines header and trailer.
                const trailer = xmlObj.children.find(inst => inst.name === "trailer");
                this.headerDef = this.createEnvelopeDef(header) ?? this.headerDef;
                this.trailerDef = this.createEnvelopeDef(trailer) ?? this.trailerDef;

                done();
            }
        });
    }

    private createEnvelopeDef(node?: FixXmlNode): FixComplexType | undefined {
        if (!node || !node.children.some(child => !!child.name)) {
            return undefined;
        }

        const def = new FixComplexType(node, this.fieldMap);
        def.resolveFields(this.componentMap);
        return def;
    }

    destroy() {

    }

    getHeaderFields() {
        return Array.from(this.headerFields.values());
    }

    getFieldDef(name: string): FixFieldDef | undefined {
        return this.fieldMap.get(name)
    }

    getFieldDefByTag(tag: string): FixFieldDef | undefined {
        if (this.fieldTagMap.size !== this.fieldMap.size) {
            this.fieldTagMap = new Map(Array.from(this.fieldMap.values()).map(field => [field.number, field]));
        }

        return this.fieldTagMap.get(tag);
    }

    getAllMessageDefs(): FixMessageDef[] {
        return Array.from(this.messageMap.values());
    }

    getMessageDef(name: string): FixMessageDef | undefined {
        return this.messageMap.get(name);
    }

    extractMessages(data: string, msgs: string[]): number {
        let startIndex = 0;
        let dataLen = data.length;
        let usedLen = 0;
        while (startIndex < dataLen) {
            const msgStart = data.indexOf(this.BEGIN_STRING, startIndex);
            const indexBodyLen = data.indexOf(SOH + '9=', startIndex);
            const indexChecksum = data.indexOf(SOH + '10=', startIndex);
            if (msgStart === -1 || indexBodyLen === -1 || indexChecksum === -1) {
                break;
            }
            const msgEndIndex = indexChecksum + 7;
            const msgLen = (msgEndIndex - msgStart) + 1;
            if (dataLen < msgEndIndex + 1) {
                break;
            }

            if (data[msgEndIndex] !== SOH) {
                console.error('End SOH not found');
                break;
            }

            msgs.push(data.substr(msgStart, msgLen));
            startIndex = msgEndIndex + 1;
            usedLen = startIndex;
        }
        return usedLen;
    }

    private checksum(data: string): string {
        let total: number = 0;
        for (let index = 0; index < data.length; index++) {
            total += data.charCodeAt(index);
        }

        let checksum = (total % 256).toString();

        while (checksum.length < 3) {
            checksum = '0' + checksum;
        }

        return checksum;
    }

    private encodeToFixBody(msgDef: FixComplexType, data: any, parameters?: Parameters) {
        let fixMsgBody = "";

        msgDef.getFieldOrder().forEach(inst => {
            if (data[inst.name] === undefined) {
                return "";
            }

            const msgFieldDef: any = this.fieldMap.get(inst.name);

            switch (inst.type) {
                case "field":
                    const fieldDef = msgFieldDef.formatValueToPack(data[inst.name], parameters);
                    fixMsgBody += `${msgFieldDef.number}=${fieldDef}${SOH}`
                    break;
                case "component":
                    const compDef = msgDef.components.get(inst.name);
                    if (compDef) {
                        fixMsgBody += this.encodeToFixBody(compDef, data[inst.name], parameters);
                    }
                    break;
                case "group":
                    const groupDef = msgDef.groups.get(inst.name);
                    if (groupDef) {
                        const arrayData = data[inst.name] as any[];
                        if (arrayData.length > 0) {
                            fixMsgBody += `${msgFieldDef.number}=${arrayData.length}${SOH}`;
                            arrayData.forEach(inst => {
                                fixMsgBody += this.encodeToFixBody(groupDef, inst, parameters)
                            })
                        }
                    }
                    break;
                default:
                    "";
            }

        })

        return fixMsgBody;
    }

    private encodeCustomHeaders(customHeaderData: any, parameters?: Parameters) {
        removeFalsyKeys(customHeaderData);
        const properties = Object.keys(customHeaderData);
        let fixMsgHeader = "";

        properties.forEach(property => {
            let def: any = this.fieldMap.get(property);
            if (def) {
                if (def.isGroupField) {
                    const arrayData = customHeaderData[property] as any[];
                    fixMsgHeader += `${def.number}=${arrayData.length}${SOH}`;
                    arrayData.forEach(inst => {
                        fixMsgHeader += this.encodeToFixBody(def, inst, parameters)
                    })
                } else {
                    const fielData = def.formatValueToPack(customHeaderData[property], parameters);
                    fixMsgHeader += `${def.number}=${fielData}${SOH}`
                }
            } else {
                def = this.componentMap.get(property);
                if (def) {
                    fixMsgHeader += this.encodeToFixBody(def, customHeaderData[property], parameters);
                }
            }
        })

        return fixMsgHeader;
    }

    private encodeHeader(header: FixMsgHeader, customHeaders?: any, parameters?: Parameters) {
        let ret = '35=' + header.msgType +
            `${SOH}34=` + header.sequence +
            `${SOH}52=` + header.time +
            `${SOH}49=` + header.senderCompId +
            `${SOH}56=` + header.targetCompId + SOH;

        if (customHeaders) {
            ret += this.encodeCustomHeaders(customHeaders, parameters)
        }

        return ret;
    }


    encodeToFix(msgDef: FixComplexType, data: any, header: FixMsgHeader, parameters?: Parameters, customHeaders?: any): string {
        const messageBody = this.encodeToFixBody(msgDef, data, parameters);
        const messageHeader = this.encodeHeader(header, customHeaders, parameters);
        const msg = messageHeader + messageBody;
        let message = this.BEGIN_STRING + SOH + '9=' + msg.length + SOH + msg;
        message += '10=' + this.checksum(message) + SOH;
        return message;
    }


    private getTagValue(fields: string[], tag: string): { data: string, pos: number } | undefined {

        for (let i = 0; i < fields.length; i++) {
            let temp = splitField(fields[i]);
            if (tag === temp[0]) {
                return { data: temp[1], pos: i };
            }
        }

        return undefined
    }

    private decodeHeader(fields: string[]): FixMsgHeader {
        return {
            msgType: this.getTagValue(fields, "35")?.data ?? "",
            senderCompId: this.getTagValue(fields, "49")?.data ?? "",
            targetCompId: this.getTagValue(fields, "56")?.data ?? "",
            time: this.getTagValue(fields, "52")?.data ?? "",
            sequence: Number(this.getTagValue(fields, "34")?.data) ?? 1,
        }
    }

    /**
     * Header tags are not part of a message definition, so decodeInternals drops them. The
     * message-level header fields are returned separately so a caller that re-uses the decoded
     * message (raw message tab) can keep them; inbound traffic ignores them.
     */
    private decodeMessageLevelHeaderFields(fields: string[]): HeaderOverrides | undefined {
        const overrides: HeaderOverrides = {};
        MESSAGE_LEVEL_HEADER_FIELDS.forEach(name => {
            const def = this.fieldMap.get(name);
            const tag = def ? this.getTagValue(fields, def.number) : undefined;
            if (tag && tag.data) {
                overrides[name] = tag.data;
            }
        });

        return Object.keys(overrides).length > 0 ? overrides : undefined;
    }

    private fillComponents(msgDef: FixComplexType, data: any) {
        const ret: any = {}
        Object.keys(data).forEach(key => {
            const field = msgDef.fields.get(key)
            if (field) {
                ret[key] = data[key]
                return;
            }

            const group = msgDef.groups.get(key)
            if (group && Array.isArray(data[key])) {

                ret[key] = data[key].map((inst: any) => this.fillComponents(group, inst));
                return;
            }

            const components: string[] = []
            msgDef.getComponentRefs(key, components)
            if (components.length > 0) {
                let finalRef: any = {};
                const root = finalRef;
                components.forEach(inst => {
                    finalRef[inst] = {}
                    finalRef = finalRef[inst]
                })

                finalRef[key] = data[key]
                mergeIntoObject(ret, root)
            }


        })
        return ret;
    }

    private decodeInternals(msgDef: FixComplexType, fields: string[]) {
        const data: any = {}
        const dataWithHeaders: any = {}
        const defStack = [msgDef]

        let currentDef = defStack[0]
        let currentData: any = data;
        let currentDataWithHeaders: any = dataWithHeaders;
        let currentGroupStack: {
            len: number, def: FixComplexType, value: { data: any, dataWithHeaders: any }[], currentRepetitionField: string,
            parentDef: FixComplexType, parentDataObj: any, parentDataWithHeaderObj: any
        }[] = [];

        // The entry's first item, a field or a nested group, starts a new entry of the innermost open group.
        // So does the first item read after the group's count tag when that expected first item is missing,
        // which would otherwise be written into null.
        const startEntryIfFirst = (name: string) => {
            const currentGroup = currentGroupStack[currentGroupStack.length - 1];
            if (currentGroup && (currentGroup.currentRepetitionField === name || currentData === null)) {
                currentData = {};
                currentDataWithHeaders = {};
                currentGroup.value.push({ data: currentData, dataWithHeaders: currentDataWithHeaders })
            }
        }

        fields.forEach(inst => {
            let keyValuePair = splitField(inst);
            const fieldId = keyValuePair[0];
            const fieldValue = keyValuePair[1];
            let fieldDef: any;
            do {
                fieldDef = currentDef.getFieldForId(fieldId)

                if (!fieldDef) {
                    if (currentGroupStack.length > 0) {
                        const lastGroup = currentGroupStack.pop()
                        if (!lastGroup) {
                            console.error("failed to load def for field", keyValuePair);
                            break;
                        }

                        currentDef = lastGroup.parentDef;
                        currentData = lastGroup.parentDataObj;
                        currentDataWithHeaders = lastGroup.parentDataWithHeaderObj;
                        currentData[lastGroup.def.name] = lastGroup.value.map(inst => inst.data);
                        currentDataWithHeaders[`${lastGroup.def.name}[${lastGroup.def.id}]`] = lastGroup.value.map(inst => inst.dataWithHeaders);
                    }
                }

            } while (!fieldDef && currentGroupStack.length !== 0)

            if (!fieldDef) {
                fieldDef = currentDef.getFieldForId(fieldId)
            }

            switch (fieldDef?.type) {
                case "group": {
                    const groupDef = fieldDef.field;
                    if (groupDef) {
                        startEntryIfFirst(fieldDef.name);
                        currentGroupStack.push({
                            def: groupDef, len: Number(fieldValue), value: [] as any,
                            currentRepetitionField: groupDef.getFirstWireFieldName(),
                            parentDef: currentDef,
                            parentDataObj: currentData, parentDataWithHeaderObj: currentDataWithHeaders
                        })

                        defStack.push(groupDef)
                        currentDef = defStack[defStack.length - 1]
                        currentData = null;
                        currentDataWithHeaders = null;
                    }
                    break;
                }
                case "field": {
                    startEntryIfFirst(fieldDef.name);
                    currentData[fieldDef.name] = fieldValue
                    currentDataWithHeaders[`${fieldDef.name}[${fieldId}]`] = fieldValue;
                } break;
            }

        })

        // Close any groups still open when the input ends, innermost first
        while (currentGroupStack.length > 0) {
            const lastGroup = currentGroupStack.pop()!;
            lastGroup.parentDataObj[lastGroup.def.name] = lastGroup.value.map(inst => inst.data);
            lastGroup.parentDataWithHeaderObj[`${lastGroup.def.name}[${lastGroup.def.id}]`] = lastGroup.value.map(inst => inst.dataWithHeaders);
        }

        return { data: this.fillComponents(msgDef, data), dataWithHeaders }
    }

    decodeFixMessage(msg: string): { msg: FixComplexType, header: FixMsgHeader, headerOverrides?: HeaderOverrides } | undefined {
        const fields = msg.split(SOH);

        const msgType = this.getTagValue(fields, "35")?.data;
        if (!msgType) {
            console.error("Unsupported message type: ", msgType)
            return undefined;
        }

        const msgDef = this.messageTypeMap.get(msgType);
        if (msgDef) {
            const { data, dataWithHeaders } = this.decodeInternals(msgDef, fields);
            // const headerRet = this.decodeInternals(msgDef, msg, true);

            const def = msgDef.clone();
            (def as FixComplexType).setValue(data);
            (def as FixComplexType).setValueWithHeaders(dataWithHeaders);

            return { msg: def, header: this.decodeHeader(fields), headerOverrides: this.decodeMessageLevelHeaderFields(fields) }
        }

        return undefined;
        // const msgParts = msg.split(SOH);
    }

    /**
     * Reads a wire message with the definition of another message type. The result is a new
     * message of that type which holds the fields that both types define, e.g. the start of a
     * cancel request for an order or for one of its execution reports.
     */
    projectMessage(msg: string, targetName: string): FixComplexType | undefined {
        const targetDef = this.messageMap.get(targetName);
        if (!targetDef) {
            return undefined;
        }

        const fields = msg.split(SOH).filter(field => field !== "" && !!targetDef.getFieldForId(splitField(field)[0]));
        // The empty field ends a repeating group that is still open.
        const { data } = this.decodeInternals(targetDef, [...fields, ""]);
        const ret = targetDef.clone();
        ret.setValue(data);
        return ret;
    }

    /**
     * Decodes header, body and trailer of a wire message.
     * @param keysWithTagNumbers names the fields "Name[tag]", as getValueWithHeaders() does
     */
    decodeWholeMessage(msg: string, keysWithTagNumbers = false): FixWholeMessage | undefined {
        const fields = msg.split(SOH).filter(field => field !== "");
        const msgType = this.getTagValue(fields, "35")?.data;
        const msgDef = msgType ? this.messageTypeMap.get(msgType) : undefined;
        if (!msgDef) {
            return undefined;
        }

        const header: string[] = [], body: string[] = [], trailer: string[] = [];
        const unknown: { [tag: string]: string | string[] } = {};
        fields.forEach(field => {
            const [tag, value = ""] = splitField(field);
            const inMessage = !!msgDef.getFieldForId(tag);

            // A tag that the header and the message both define belongs to the header only before the body starts.
            if (this.headerDef?.getFieldForId(tag) && !(inMessage && body.length > 0)) {
                header.push(field);
            } else if (this.trailerDef?.getFieldForId(tag) && !inMessage) {
                trailer.push(field);
            } else if (inMessage) {
                body.push(field);
            } else {
                // Kept out of the body: decodeInternals ends an open repeating group at a field it cannot place.
                const values = unknown[tag];
                unknown[tag] = values === undefined ? value : [...(Array.isArray(values) ? values : [values]), value];
            }
        });

        const decode = (def: FixComplexType | undefined, part: string[]) => {
            if (!def) {
                return {};
            }

            // The empty field ends a repeating group that is still open, as the checksum does for a full message.
            const { data, dataWithHeaders } = this.decodeInternals(def, [...part, ""]);
            return keysWithTagNumbers ? dataWithHeaders : data;
        }

        const ret: FixWholeMessage = { Header: decode(this.headerDef, header), Body: decode(msgDef, body), Trailer: decode(this.trailerDef, trailer) };
        if (Object.keys(unknown).length > 0) {
            ret.Unknown = unknown;
        }

        return ret;
    }

}