import { Observable, Subject } from "rxjs";
import { FixComplexType } from "src/services/fix/FixDefs";
import { RefMessage } from "src/services/fix/FixMessageRef";
import { BaseClientFixSession } from "src/services/fix/FixSession";

export interface FixCommMsg {
    def: FixComplexType,
    session: BaseClientFixSession,
    rawMsg: string,
    metaData?: any
}
/** A message to open in a form, ready to be changed and sent. */
export interface ComposeRequest {
    /** What the form is for, e.g. "Cancel order". */
    title: string;
    /** A message of its own that holds the values to start with. */
    message: FixComplexType;
    /** The message the action was started on. Reference values of the form read from it first. */
    context?: RefMessage;
}

export class IntraTabCommunicator {
    private msgSelectSubject = new Subject<FixCommMsg | undefined>();
    private composeSubject = new Subject<ComposeRequest>();
    private selectedMsg?: FixCommMsg;

    /** Asks the session management pane to open a message in a form. */
    requestCompose(request: ComposeRequest) {
        this.composeSubject.next(request);
    }

    getComposeObservable(): Observable<ComposeRequest> {
        return this.composeSubject.asObservable();
    }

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