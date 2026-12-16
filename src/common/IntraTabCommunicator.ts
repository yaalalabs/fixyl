import { Observable, Subject } from "rxjs";
import { FixComplexType } from "src/services/fix/FixDefs";
import { BaseClientFixSession } from "src/services/fix/FixSession";

export interface FixCommMsg {
    def: FixComplexType,
    session: BaseClientFixSession,
    rawMsg: string,
    metaData?: any
}
export class IntraTabCommunicator {
    private msgSelectSubject = new Subject<FixCommMsg | undefined>();
    private selectedMsg?: FixCommMsg;

    onMessageSelected(msg: FixCommMsg | undefined) {
        this.selectedMsg = msg;
        this.msgSelectSubject.next(msg)
    }

    /** The current selection, for a view that is opened after the selection was made. */
    getSelectedMessage(): FixCommMsg | undefined {
        return this.selectedMsg;
    }

    getMessageSelectObservable(): Observable<FixCommMsg | undefined> {
        return this.msgSelectSubject.asObservable();
    }
}