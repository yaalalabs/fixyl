import React from 'react';
import { Menu } from 'antd';
import { CloseCircleOutlined, CopyOutlined, EditOutlined, FormOutlined, RedoOutlined, SendOutlined } from '@ant-design/icons';
import { IntraTabCommunicator } from 'src/common/IntraTabCommunicator';
import { RefMessageLabel } from 'src/common/MessageRef/RefMessageLabel';
import { SOH } from 'src/services/fix/FixDefinitionParser';
import { FixComplexType } from 'src/services/fix/FixDefs';
import { buildMessageCopy, buildOrderFollowUp, getOrderFollowUpDef, OrderFollowUp } from 'src/services/fix/FixMessageActions';
import { RefMessage } from 'src/services/fix/FixMessageRef';
import { getRefStatus, RefStatus } from 'src/services/fix/FixMessageRefOptions';
import { BaseClientFixSession, getRefFailureText } from 'src/services/fix/FixSession';
import { LM } from 'src/translations/language-manager';

const getIntlMessage = (msg: string, options?: any) => {
  return LM.getMessage(`session_message_stream.${msg}`, options);
}

/**
 * The separator that the "Raw Data", "Msg. Viewer" and "Msg. Diff" forms start with, so that a
 * copied message can be pasted there as it is.
 */
const COPY_SEPARATOR = "^A";

export interface StreamTemplate {
  name: string;
  msg: FixComplexType;
}

interface StreamRowMenuProps {
  session: BaseClientFixSession;
  communicator: IntraTabCommunicator;
  /** The message that was right-clicked. */
  row: RefMessage;
  /** The saved messages ("Favorites") of the session. */
  templates: StreamTemplate[];
  onDone: () => void;
}

const describeStatus = ({ resolved, unresolved }: RefStatus): string | undefined => {
  if (unresolved.length > 0) {
    return unresolved.map(({ ref, failure }) => `${ref}: ${getRefFailureText(failure)}`).join("\n");
  }

  return resolved.length > 0 ? resolved.map(({ ref, value }) => `${ref} = ${value}`).join("\n") : undefined;
}

/** A message of its own with the content of a saved one. The form changes the message it shows. */
const copyTemplate = ({ msg }: StreamTemplate): FixComplexType => {
  const copy = msg.clone();
  copy.setValue(JSON.parse(JSON.stringify(msg.getValue() ?? {})));
  copy.setHeaderOverrides(msg.getHeaderOverrides());
  return copy;
}

/**
 * The actions on one message of the stream. A saved message that is sent or opened from here
 * reads its reference values ("{ref:...}") from this message where it can.
 */
export const StreamRowMenu = ({ session, communicator, row, templates, onDone }: StreamRowMenuProps) => {
  const connected = session.isReady();
  const source = session.getRefSource(row);
  const entries = templates.map(template => ({ template, status: getRefStatus(template.msg, source) }))
    .sort((a, b) => Number(b.status.usesContext) - Number(a.status.usesContext)
      || a.template.name.localeCompare(b.template.name) || a.template.msg.name.localeCompare(b.template.msg.name));

  const open = (title: string, message?: FixComplexType) => {
    if (message) {
      communicator.requestCompose({ title, message, context: row });
    }
  }

  const templateItems = (action: "send" | "open") => {
    if (entries.length === 0) {
      return [{ key: `${action}-none`, disabled: true, label: getIntlMessage("menu_no_templates") }];
    }

    const toItem = ({ template, status }: typeof entries[0]) => ({
      key: `${action}:${template.msg.name}:${template.name}`,
      title: describeStatus(status),
      // A template that cannot be completed can still be opened, to see what is missing.
      disabled: action === "send" && (!connected || status.unresolved.length > 0),
      label: <span className="template-entry">{template.name}<span className="template-type">{template.msg.name}</span></span>,
      onClick: () => {
        if (action === "open") {
          return open(template.name, copyTemplate(template));
        }

        // The session reports a message that it could not send.
        session.send(template.msg, undefined, row).catch(() => undefined);
      }
    });

    const withThisMessage = entries.filter(({ status }) => status.usesContext);
    const others = entries.filter(({ status }) => !status.usesContext);
    if (withThisMessage.length === 0 || others.length === 0) {
      return entries.map(toItem);
    }

    return [
      { type: "group" as const, key: `${action}-with`, label: getIntlMessage("menu_templates_with_message"), children: withThisMessage.map(toItem) },
      { type: "group" as const, key: `${action}-others`, label: getIntlMessage("menu_templates_others"), children: others.map(toItem) },
    ];
  }

  const followUpItem = (kind: OrderFollowUp, icon: React.ReactNode) => {
    const title = getIntlMessage(`menu_${kind}`);
    return {
      key: kind, icon, label: `${title}…`, disabled: !getOrderFollowUpDef(session, row, kind),
      onClick: () => open(title, buildOrderFollowUp(session, row, kind)),
    };
  }

  return <Menu className="stream-row-menu" selectable={false} onClick={onDone} items={[
    { key: "message", disabled: true, className: "menu-message", label: <RefMessageLabel message={row} /> },
    { type: "divider" },
    { key: "send", icon: <SendOutlined />, label: getIntlMessage("menu_send_template"), popupClassName: "stream-row-submenu", children: templateItems("send") },
    { key: "open", icon: <FormOutlined />, label: getIntlMessage("menu_open_template"), popupClassName: "stream-row-submenu", children: templateItems("open") },
    { type: "divider" },
    followUpItem("cancel", <CloseCircleOutlined />),
    followUpItem("replace", <EditOutlined />),
    {
      key: "resend", icon: <RedoOutlined />, label: `${getIntlMessage("menu_resend")}…`,
      onClick: () => open(getIntlMessage("menu_resend"), buildMessageCopy(session, row)),
    },
    { type: "divider" },
    {
      key: "copy", icon: <CopyOutlined />, label: getIntlMessage("menu_copy"),
      onClick: () => navigator.clipboard.writeText(row.fixMsg.split(SOH).join(COPY_SEPARATOR)),
    },
  ]} />
}
