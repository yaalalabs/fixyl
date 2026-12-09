import { CloseOutlined, MessageOutlined } from '@ant-design/icons';
import { Button, Tooltip } from 'antd';
import React from 'react';
import { Subscription } from 'rxjs';
import { LM } from 'src/translations/language-manager';
import { FixCommMsg, IntraTabCommunicator } from '../IntraTabCommunicator';
import { MessageView } from '../MessageView/MessageView';
import './SessionMessageView.scss';
import { BaseClientFixSession } from 'src/services/fix/FixSession';


const getIntlMessage = (msg: string, options?: any) => {
  return LM.getMessage(`session_message_view.${msg}`, options);
}

interface SessionMessageViewProps {
  session?: BaseClientFixSession;
  communicator: IntraTabCommunicator;
  /** When given, the pane shows a close button. */
  onClose?: () => void;
}

interface SessionMessageViewState {
  selectedMsg?: FixCommMsg;
}
export class SessionMessageView extends React.Component<SessionMessageViewProps, SessionMessageViewState> {
  private msgSelectSubscription?: Subscription;

  constructor(props: any) {
    super(props);
    // A pane that is reopened shows the message that is still selected in its session.
    const selectedMsg = this.props.communicator.getSelectedMessage();
    this.state = { selectedMsg: selectedMsg && selectedMsg.session === this.props.session ? selectedMsg : undefined }
  }

  componentDidMount() {
    this.msgSelectSubscription = this.props.communicator.getMessageSelectObservable().subscribe(selectedMsg => {
      this.setState({ selectedMsg })
    })

  }

  componentDidUpdate(prevProps: Readonly<SessionMessageViewProps>, prevState: Readonly<SessionMessageViewState>, snapshot?: any): void {
    if (prevProps.session !== this.props.session) {
      this.setState({ selectedMsg: undefined })
    }
  }

  componentWillUnmount() {
    this.msgSelectSubscription?.unsubscribe();
  }

  render() {
    const { selectedMsg } = this.state;
    return <div className="session-message-view-wrapper ">
      <div className="header">
        <div className="title"><MessageOutlined />{getIntlMessage("title")}</div>
        {this.props.onClose && <Tooltip title={getIntlMessage("close")}>
          <Button shape="circle" className="close-btn" icon={<CloseOutlined />} onClick={this.props.onClose} />
        </Tooltip>}
      </div>
      <div className="body">
        <MessageView selectedMsg={selectedMsg} />
      </div>
    </div>
  }
}

