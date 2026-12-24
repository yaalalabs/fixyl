import React from 'react';
import { SendOutlined, StopOutlined } from '@ant-design/icons';
import { Toast } from 'src/common/Toast/Toast';
import './SessionManagement.scss';
import { Tabs, Button, Drawer } from 'antd';
import { BaseClientFixSession, FixSession, FixSessionEventType } from 'src/services/fix/FixSession';
import { HeaderOverrides } from 'src/services/fix/FixDefs';
import { LM } from 'src/translations/language-manager';
import { NewMessage } from './NewMessage';
import { ComposeRequest, IntraTabCommunicator } from '../../../../common/IntraTabCommunicator';
import { RefMessageLabel } from 'src/common/MessageRef/RefMessageLabel';
import { FixForm } from './FixForm';
import { GeneralInfo } from './GeneralInfo';
import { Favorites } from './Favorites';
import { Scenarios } from './Scenarios/Scenarios';
import { NewMessageFromRaw } from './NewMessageFromRaw';
import { Subscription } from 'rxjs';
import { LogService } from 'src/services/log-management/LogService';

const { TabPane } = Tabs;

const getIntlMessage = (msg: string, opt?: any) => {
  return LM.getMessage(`session_management.${msg}`, opt);
}

interface SessionManagementProps {
  session: BaseClientFixSession;
  communicator: IntraTabCommunicator;
}

interface SessionManagementoState {
  connected: boolean;
  connecting: boolean;
  /** A message that an action of the message stream opened in a form, e.g. the cancel request of an order. */
  compose?: ComposeRequest;
  /** Changes with every request, so that each one gets a form of its own. */
  composeId: number;
  composeVisible: boolean;
}

export class SessionManagement extends React.Component<SessionManagementProps, SessionManagementoState> {
  private sessionSub?: Subscription;
  private composeSub?: Subscription;
  private composeCloseTimer?: any;

  constructor(props: any) {
    super(props)
    const { session } = this.props;
    this.state = {
      connected: session.isReady(),
      connecting: false,
      composeId: 0,
      composeVisible: false,
    }
  }

  componentDidMount() {
    this.subscribeSession();
    this.subscribeCompose();
  }

  componentDidUpdate(prevProps: Readonly<SessionManagementProps>, prevState: Readonly<SessionManagementoState>, snapshot?: any): void {
    if (prevProps.session !== this.props.session) {
      this.setState({ connected: this.props.session.isReady(), compose: undefined, composeVisible: false })
      this.subscribeSession();
    }

    if (prevProps.communicator !== this.props.communicator) {
      this.subscribeCompose();
    }
  }

  private subscribeCompose() {
    this.composeSub?.unsubscribe();
    this.composeSub = this.props.communicator.getComposeObservable().subscribe(compose => {
      clearTimeout(this.composeCloseTimer);
      this.setState(({ composeId }) => ({ compose, composeId: composeId + 1, composeVisible: true }));
    });
  }

  private onComposeClose = () => {
    this.setState({ composeVisible: false });
    // The form stays until the drawer has slid out.
    clearTimeout(this.composeCloseTimer);
    this.composeCloseTimer = setTimeout(() => this.setState({ compose: undefined }), 300);
  }

  private onComposeSend = (data: any, headerOverrides?: HeaderOverrides) => {
    const { compose, composeId } = this.state;
    if (!compose) {
      return;
    }

    const msg = compose.message.clone();
    msg.setValue(data);
    msg.setHeaderOverrides(headerOverrides);
    this.props.session.send(msg, undefined, compose.context).then(() => {
      if (this.state.composeId === composeId) {
        this.onComposeClose();
      }
    }).catch(() => {
      // The session has reported why the message was not sent. The form stays open.
    });
  }

  private subscribeSession() {
    this.sessionSub?.unsubscribe();
    this.sessionSub = this.props.session.getFixEventObservable().subscribe(eventData => {
      this.forceUpdate();
      this.setState({ connected: eventData.event !== FixSessionEventType.DISCONNECT, connecting: false })
    })
  }

  componentWillUnmount() {
    this.sessionSub?.unsubscribe();
    this.composeSub?.unsubscribe();
    clearTimeout(this.composeCloseTimer);
  }

  private getSessionName() {
    const { session } = this.props;
    if (session.getType() === "CLIENT") {
      return session.profile.name;
    } else {
      return "SSC_" + session.getSocket()?.id;
    }
  }

  render() {
    const { session } = this.props;
    const { connected, connecting, compose, composeId, composeVisible } = this.state;

    return <div className="session-management-warpper">
      <div className="fix-session-connectivity">
        <div className="fix-session-title">
          <div className={`status-indic ${connected ? "connected" : "disconnected"}`}></div>
          <div className="fix-session-title-text">{getIntlMessage("fix_session_connectivity", { name: this.getSessionName() })}</div>
        </div>
        {session.getType() === "CLIENT" && <div className="connect-btn-wrapper">
          {!connected && <Button loading={connecting} icon={<SendOutlined />} type="primary" onClick={() => {

            this.setState({ connecting: true });

            (session as FixSession).connect().catch((err) => {
              this.setState({ connecting: false })
              LogService.error('Failed to connect to fix session', err);
              Toast.error(getIntlMessage("msg_connection_failed_title"), getIntlMessage("msg_connection_failed_desc", { error: err.message }))
            })

          }}>{getIntlMessage("connect")}</Button>}
          {connected && <Button className="disconnect-btn" icon={<StopOutlined />} type="ghost" onClick={() => {
            session.disconnect();
          }}>{getIntlMessage("disconnect")}</Button>}
        </div>}
      </div>
      <div className="tab-view">
        <Tabs defaultActiveKey="0">
          <TabPane tab={getIntlMessage("general")} key="0">
            <GeneralInfo session={session} />
          </TabPane>
          <TabPane tab={getIntlMessage("new_msg")} key="1">
            <NewMessage session={session} />
          </TabPane>
          <TabPane tab={getIntlMessage("new_msg_from_raw_data")} key="2">
            <NewMessageFromRaw session={session} />
          </TabPane>
          <TabPane tab={getIntlMessage("favorites")} key="3">
            <Favorites session={session} />
          </TabPane>
          <TabPane tab={getIntlMessage("scenarios")} key="4">
            <Scenarios session={session} />
          </TabPane>
        </Tabs>
      </div>
      {compose && <Drawer
        title={<div className="compose-drawer-header">
          <div className="compose-title">{getIntlMessage("compose_title", { title: compose.title, msg: compose.message.name })}</div>
          {compose.context && <div className="compose-context">{getIntlMessage("compose_context")} <RefMessageLabel message={compose.context} /></div>}
        </div>}
        className="compose-drawer"
        placement="right"
        onClose={this.onComposeClose}
        visible={composeVisible}
        getContainer={false}
        width="100%"
        style={{ position: 'absolute' }}
      >
        <FixForm key={composeId} message={compose.message} session={session} name="compose" value={compose.message.getValue() ?? {}}
          hideTitle={true} refContext={compose.context} disabled={!connected} onSend={this.onComposeSend} />
      </Drawer>}
    </div>
  }
}

