import React from 'react';
import { BaseClientFixSession, FixSession } from 'src/services/fix/FixSession';
import './SessionTab.scss';
import FlexLayout, { Actions, DockLocation, IJsonModel, Model, TabSetNode } from "flexlayout-react";
import { SessionManagement } from './SessionManagement/SessionManagement';
import { SessoinMessageStream } from './SessoinMessageStream/SessoinMessageStream';
import { SessionMessageView } from '../../../common/SessionMessageView/SessionMessageView';
import { IntraTabCommunicator } from '../../../common/IntraTabCommunicator';
import { GlobalServiceRegistry } from 'src/services/GlobalServiceRegistry';


export enum SessionTabComponents {
  SESSION_MANAGEMENT = "session_management",
  SESSION_MESSSAGE_STREAM = "session_messsage_stream",
  SESSION_MESSAGE_VIEW = "session_message_view"
}

interface SessionTabProps {
  session: BaseClientFixSession;
  communicator: IntraTabCommunicator;
}

interface SessionTabState {
  model: Model;
  messageViewVisible: boolean;
}

const MESSAGE_STREAM_TABSET_ID = "session_message_stream_tabset";
const MESSAGE_VIEW_TAB_ID = "session_message_view_tab";

const MAXIMIZED_VERSION: IJsonModel = {
  global: {
    splitterSize: 2,
    enableEdgeDock: false,
    tabEnableClose: false,
    tabSetEnableTabStrip: false,
  },
  borders: [],
  layout: {
    type: "row",
    weight: 100,
    children: [
      {
        type: "tabset",
        weight: 25,
        selected: 0,
        enableMaximize: true,
        children: [
          {
            type: "tab",
            component: SessionTabComponents.SESSION_MANAGEMENT,
          },
        ]
      },
      {
        type: "tabset",
        id: MESSAGE_STREAM_TABSET_ID,
        weight: 35,
        selected: 0,
        enableMaximize: false,
        children: [
          {
            type: "tab",
            component: SessionTabComponents.SESSION_MESSSAGE_STREAM,
          },
        ]
      }, {
        type: "tabset",
        weight: 40,
        selected: 0,
        enableMaximize: false,
        children: [
          {
            type: "tab",
            id: MESSAGE_VIEW_TAB_ID,
            component: SessionTabComponents.SESSION_MESSAGE_VIEW,
          },
        ]
      },
    ]
  }
};

export class SessionTab extends React.Component<SessionTabProps, SessionTabState> {

  constructor(props: any) {
    super(props);
    this.state = {
      model: FlexLayout.Model.fromJson(MAXIMIZED_VERSION),
      messageViewVisible: true
    }
  }

  private messageViewWeights?: { stream: number, view: number };

  /** Closes the Message View pane, leaving its space to the other panes, or brings it back. */
  private setMessageViewVisible = (visible: boolean) => {
    const { model } = this.state;
    const streamTabset = model.getNodeById(MESSAGE_STREAM_TABSET_ID) as TabSetNode;
    const viewTab = model.getNodeById(MESSAGE_VIEW_TAB_ID);

    if (!visible && viewTab) {
      this.messageViewWeights = { stream: streamTabset.getWeight(), view: (viewTab.getParent() as TabSetNode).getWeight() };
      model.doAction(Actions.deleteTab(MESSAGE_VIEW_TAB_ID));
    } else if (visible && !viewTab) {
      model.doAction(Actions.addNode({ type: "tab", id: MESSAGE_VIEW_TAB_ID, component: SessionTabComponents.SESSION_MESSAGE_VIEW },
        MESSAGE_STREAM_TABSET_ID, DockLocation.RIGHT, -1));

      // Docking splits the stream pane in half. Give both panes back the share they had before.
      const viewTabset = model.getNodeById(MESSAGE_VIEW_TAB_ID)?.getParent();
      if (viewTabset && this.messageViewWeights) {
        model.doAction(Actions.updateNodeAttributes(MESSAGE_STREAM_TABSET_ID, { weight: this.messageViewWeights.stream }));
        model.doAction(Actions.updateNodeAttributes(viewTabset.getId(), { weight: this.messageViewWeights.view }));
      }
    }

    this.setState({ messageViewVisible: visible });
  }

  componentWillUnmount() {
    GlobalServiceRegistry.fix.destroyFixSession(this.props.session.getProfile());
  }

  private tabFactory = (node: any) => {
    const { session, communicator } = this.props;
    const comp = node.getComponent();

    switch (comp) {
      case SessionTabComponents.SESSION_MANAGEMENT:
        return <SessionManagement session={session} communicator={communicator} />
      case SessionTabComponents.SESSION_MESSSAGE_STREAM:
        return <SessoinMessageStream session={session} communicator={communicator}
          messageViewVisible={this.state.messageViewVisible} onShowMessageView={() => this.setMessageViewVisible(true)} />
      case SessionTabComponents.SESSION_MESSAGE_VIEW:
        return <SessionMessageView session={session} communicator={communicator} onClose={() => this.setMessageViewVisible(false)} />
    }
  }

  render() {
    return <FlexLayout.Layout model={this.state.model} factory={this.tabFactory} />
  }
}

