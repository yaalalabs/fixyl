import { Form, Input, Skeleton } from 'antd';
import React from 'react';
import { SOH } from 'src/services/fix/FixDefinitionParser';
import { FixFieldDef, FixFieldOption } from 'src/services/fix/FixDefs';
import { LM } from 'src/translations/language-manager';
import { removeFalsyKeys } from 'src/utils/utils';
import { FixCommMsg, } from '../IntraTabCommunicator';
import './MessageView.scss';

const getIntlMessage = (msg: string, options?: any) => {
  return LM.getMessage(`session_message_view.${msg}`, options);
}

interface MessageViewProps {
  selectedMsg?: FixCommMsg;
  hideRawMsg?: boolean
}

interface MessageViewState {
  searchText: string;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export class MessageView extends React.Component<MessageViewProps, MessageViewState> {
  state: MessageViewState = { searchText: "" };
  private searchFormRef: any = React.createRef();
  private viewRef = React.createRef<HTMLDivElement>();

  componentDidUpdate(prevProps: MessageViewProps, prevState: MessageViewState) {
    if (this.state.searchText && prevState.searchText !== this.state.searchText) {
      this.viewRef.current?.querySelector("mark")?.scrollIntoView({ block: "nearest" });
    }

    if (prevProps.selectedMsg && !this.props.selectedMsg && this.state.searchText) {
      // The search field goes away with the message and comes back empty.
      this.setState({ searchText: "" });
    }
  }

  /**
   * Marks the matches of the search text. The marks are part of what is rendered, so they
   * follow the message that is shown and never change the page behind React's back. Like the
   * search of the forms, it ignores case and looks for each word on its own.
   */
  private highlight = (text: any): React.ReactNode => {
    const terms = this.state.searchText.trim().split(/\s+/).filter(term => term !== "");
    if (terms.length === 0 || text === undefined || text === null) {
      return text;
    }

    const matcher = new RegExp(`(${terms.map(escapeRegExp).join("|")})`, "gi");
    // With one capture group, split() puts the matches at the odd positions.
    return String(text).split(matcher).map((part, index) => index % 2 === 1 ? <mark key={index}>{part}</mark> : part);
  }


  private isEmpty = (value: any) => {
    const processedValue = JSON.parse(JSON.stringify(value));
    removeFalsyKeys(processedValue);

    return !processedValue || (typeof processedValue === "object" && Object.keys(processedValue).length === 0)
  }

  private isNotMulti = (def?: FixFieldDef) => {
    return def && ["multiplevaluestring", "multiplecharvalue"].indexOf(def.type.toLowerCase()) > -1
  }

  private getValueFromOptions = (options: FixFieldOption[], value: string) => {
    const option = options.filter(inst => inst.value === value)[0];
    if (option) {
      return option.displayValue;
    }

    return value;
  }

  private renderValues = (value: any): any => {
    const processedValue = JSON.parse(JSON.stringify(value));
    removeFalsyKeys(processedValue);

    if (!processedValue || this.isEmpty(processedValue)) {
      return null
    }

    const { selectedMsg } = this.props;
    if (!selectedMsg) {
      return
    }

    const { session } = selectedMsg;
    if (Array.isArray(processedValue)) {
      return processedValue.map((inst: any, index) => {
        if (typeof inst === "object") {
          return <React.Fragment key={index}>{this.renderValues(inst)}</React.Fragment>;
        } else {
          return <React.Fragment key={index}>{this.highlight(inst)},</React.Fragment>
        }

      });
    }

    return <table className="styled-table">
      <thead>
        <tr>
          <th>{getIntlMessage("tag")}</th>
          <th>{getIntlMessage("name")}</th>
          <th>{getIntlMessage("value")}</th>
        </tr>
      </thead>

      <tbody>
        {Object.keys(processedValue).map((key, index) => {
          const def = session.getFieldDef(key)
          if (typeof processedValue[key] === "object") {

            return <tr key={index}>
              <td>{this.highlight(def?.number)}</td>
              <td>{this.highlight(key)}</td>
              <td>
                {Array.isArray(processedValue[key]) && !this.isNotMulti(def) && <div className="group-size">{processedValue[key].length} </div>}
                {this.renderValues(processedValue[key])}
              </td>
            </tr>;
          } else {
            return <tr key={index}>
              <td>{this.highlight(def?.number)}</td>
              <td>{this.highlight(key)}</td>
              <td>{this.highlight(def?.options ? this.getValueFromOptions(def.options, processedValue[key]) : processedValue[key])}</td>
            </tr>
          }
        })}
      </tbody>
    </table>
  }

  private copyToClipboard = (msg: string) => {
    navigator.clipboard.writeText(msg);
  }

  private alterMsgToDisplay = (rawMsg: string) => {
    return rawMsg.replaceAll(SOH, "^");
  }

  render() {
    const { selectedMsg, hideRawMsg } = this.props;
    return <div className="message-data-view-wrapper" ref={this.viewRef}>

      {selectedMsg && <div className="message-wrapper">
        <div className="title">{getIntlMessage("message", { msg: selectedMsg.def.name })}</div>
        <div className="field-search">
          <Form ref={this.searchFormRef}>
            <Form.Item name="search">
              <Input placeholder={getIntlMessage("search")} allowClear onChange={(e) => this.setState({ searchText: e.target.value })} />
            </Form.Item>
          </Form>
        </div>
        {!this.isEmpty(selectedMsg.def.getValue()) ? <div>{this.renderValues(selectedMsg.def.getValue())}</div>
          : <div className="no-data">{getIntlMessage("no_data")}</div>}
      </div>}

      {selectedMsg && !hideRawMsg && <div className="raw-message-wrapper">
        <div className="title">{getIntlMessage("raw_message")}</div>
        <div className="raw-msg" onClick={() => this.copyToClipboard(selectedMsg.rawMsg)}>
          {this.highlight(this.alterMsgToDisplay(selectedMsg.rawMsg))}
          <div className="copy-indicator">{getIntlMessage("copy")}</div>
        </div>
      </div>}
      {!selectedMsg && <Skeleton />}
    </div>
  }
}

