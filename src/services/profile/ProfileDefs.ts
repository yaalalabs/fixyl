import { FixVersion } from "../fix/FixDefs";

export interface BaseProfile {
    type?: "CLIENT" | "SERVER",
    name: string;
    targetCompId: string;
    senderCompId: string;
    dictionaryLocation: string;
    fixVersion: FixVersion;
    hbInterval?: number;
    transportDictionaryLocation?: string;
    sslEnabled?: boolean;
    sslServerName?: string;
    sslCACertificate?: string;
    sslCertificate?: string;
    sslProtocol?: string;
    headerFields?: any;
    autoLoginEnabled?: boolean;
    autoLoginMsg?: any;
    sequenceResetRequestEnabled?: boolean;
    resendRequestEnabled?: boolean;
    /** Send a TestRequest when the counterparty stays silent. Absent means enabled. */
    testRequestEnabled?: boolean;
    sessionParams?: any;
}

export interface Profile extends BaseProfile {
    ip: string;
    port: number;
}

export interface ProfileWithCredentials extends Profile {
    username: string;
    password: string;
    sslCertificatePassword?: string;
}


export interface ServerSideClientProfile extends BaseProfile {    
}
export interface ServerProfile extends BaseProfile {
    port: number;
}
