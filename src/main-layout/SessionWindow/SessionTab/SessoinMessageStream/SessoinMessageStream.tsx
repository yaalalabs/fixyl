import { ClearOutlined, SwapOutlined, WechatOutlined, MoreOutlined, DiffOutlined, MessageOutlined } from '@ant-design/icons';
import { Switch, Form, Button, Tooltip, Checkbox, Popover, Dropdown, } from 'antd';
import React from 'react';
import { BaseClientFixSession, FixSession, FixSessionEventType } from 'src/services/fix/FixSession';
import { LM } from 'src/translations/language-manager';
import './SessoinMessageStream.scss';
import { transformDate } from 'src/utils/utils';
import { Subscription } from 'rxjs';
import { IntraTabCommunicator, FixCommMsg } from '../../../../common/IntraTabCommunicator';
import { MessageDiffViewer } from './MessageDiffViewer';
import { ColDef, GridApi, IRowNode } from 'ag-grid-community';
import { AgGridReact } from "ag-grid-react";
import { GlobalServiceRegistry } from 'src/services/GlobalServiceRegistry';
import { RefMessage } from 'src/services/fix/FixMessageRef';
import { StreamRowMenu, StreamTemplate } from './StreamRowMenu';
import { DirectionIcon, MessageDirection } from 'src/common/DirectionIcon/DirectionIcon';

const getIntlMessage = (msg: string) => {
  return LM.getMessage(`session_message_stream.${msg}`);
}

/** The first column of the stream: an arrow for a received or a sent message. */
const DirectionCell = ({ value }: { value: MessageDirection }) => <DirectionIcon direction={value} />;

interface SessoinMessageStreamProps {
  session: BaseClientFixSession;
  communicator: IntraTabCommunicator;
  /** False while the Message View pane next to the stream is closed. */
  messageViewVisible?: boolean;
  onShowMessageView?: () => void;
}


interface SessoinMessageStreamState {
  columnConfig: any;
  rowData: any[];
  selectedRow?: FixCommMsg;
  selectedRows?: FixCommMsg[];
  hb: boolean;
  input: boolean;
  output: boolean;
  showDiffModal: boolean;
  showSideBySideModal: boolean;
  diffModeEnabled: boolean;
  scrollLocked: boolean;
  minimizedMode: boolean;
  /** The message whose context menu is open. */
  menuRow?: RefMessage;
  /** The saved messages that the context menu offers to send. */
  templates: StreamTemplate[];
}

export class SessoinMessageStream extends React.Component<SessoinMessageStreamProps, SessoinMessageStreamState> {
  protected gridApi?: GridApi;
  /**
   * Options handed to the grid keep their identity between renders. The grid applies an option
   * again whenever it gets a new object, and a redraw between mouse down and mouse up replaces
   * the cell, so the click that selects the row is lost.
   */
  private columnDefs: ColDef[];
  private sessionSub?: Subscription;
  private templateSub?: Subscription;
  private ref: any = React.createRef();
  private resizeObserver: any;
  private followEndTimer?: any;
  private arrivals = 0;
  private displayedRows = 0;

  constructor(props: any) {
    super(props);

    this.state = {
      columnConfig: [
        {
          label: "", key: 'direction', width: 30, minWidth: 30, maxWidth: 30, sortable: false,
          pinned: true, headerClassName: "hide-resizer", renderer: DirectionCell
        },
        { label: getIntlMessage("message"), key: 'message', flex: 1 },
        { label: getIntlMessage("sequence"), key: 'sequence', width: 130, type: "number" },
        { label: getIntlMessage("time"), key: 'time', width: 100, type: "time" }

      ],
      rowData: [],
      hb: true,
      input: true,
      output: true,
      showDiffModal: false,
      diffModeEnabled: false,
      scrollLocked: true,
      minimizedMode: false,
      showSideBySideModal: false,
      templates: []
    }

    this.columnDefs = this.getColDef(this.state.columnConfig);
  }

  protected getCellRenderer = (col: any) => {
    return col.renderer;
  }

  protected getValueGetter = (col: any, params: any) => {
    if (col.type === 'time') {
      return transformDate(params.data[col.key], 'HH:mm:ss:ms');
    }

    return params.data[col.key];
  }

  protected onGridReady = (params: any): void => {
    this.gridApi = params.api;
  }

  private getRowId = ({ data }: any) => data.id;

  componentDidMount() {
    this.subscribeSession()
    this.onResizeObserver();
    this.loadTemplates();
    this.templateSub = GlobalServiceRegistry.favoriteManager.getFavoriteUpdateObservable().subscribe(this.loadTemplates);
  }

  private loadTemplates = () => {
    const { session } = this.props;
    GlobalServiceRegistry.favoriteManager.getAllFavorites(session).then(templates => {
      if (session === this.props.session) {
        this.setState({ templates });
      }
    }).catch(() => {
      // No favorites are stored for this dictionary yet.
      this.setState({ templates: [] });
    });
  }

  /**
   * Opens the context menu for the row under the mouse. The row is taken here, from the event:
   * the stream may scroll or change its focus while the menu is open.
   */
  private onContextMenu = (event: React.MouseEvent) => {
    const rowId = (event.target as HTMLElement).closest?.(".ag-row")?.getAttribute("row-id");
    const row = rowId ? this.gridApi?.getRowNode(rowId)?.data : undefined;
    this.setState({ menuRow: row?.source });
  }

  private onMenuVisibleChange = (visible: boolean) => {
    if (!visible) {
      this.setState({ menuRow: undefined });
    }
  }

  private closeMenu = () => {
    this.setState({ menuRow: undefined });
  }


  private subscribeSession() {
    this.sessionSub?.unsubscribe();
    this.setState({ rowData: this.props.session.getEventHistory().map(event => this.getDataFromEvent(event)).filter(data => !!data) })

    this.sessionSub = this.props.session.getFixEventObservable().subscribe(event => {
      const data = this.getDataFromEvent(event)
      if (data) {
        this.gridApi?.applyTransaction({
          add: [data]
        })
      }
    })
  }

  /**
   * Keeps the newest message in view while "Scroll lock" is on. It follows the newest displayed
   * row rather than the row that was just added: a row hidden by a filter has no position, and
   * rows added while the pane was not on screen could not be scrolled to at that time.
   */
  private followEnd = () => {
    if (!this.state.scrollLocked || this.followEndTimer) {
      return;
    }

    // Deferred so that a burst of messages scrolls once, after the grid has positioned the rows.
    this.followEndTimer = setTimeout(() => {
      this.followEndTimer = undefined;
      const api = this.gridApi;
      const lastIndex = (api?.getDisplayedRowCount() ?? 0) - 1;
      if (!api || !this.state.scrollLocked || lastIndex < 0) {
        return;
      }

      if (!api.getColumnState().some(column => !!column.sort)) {
        // In the order of arrival the newest message is the last row.
        api.ensureIndexVisible(lastIndex, 'bottom');
        return;
      }

      // Sorted by a column, the newest message can be anywhere: at the top when the time descends.
      let newest = undefined as IRowNode | undefined;
      api.forEachNodeAfterFilterAndSort(node => {
        if (!newest || node.data.arrival > newest.data.arrival) {
          newest = node;
        }
      });
      if (newest) {
        api.ensureNodeVisible(newest);
      }
    }, 0);
  }

  /**
   * The grid reports every refresh of its rows, also one that shows the same rows again. Only a
   * change of the rows on display moves the view: a message that a filter hides, or a refresh
   * without new rows, leaves it where the user has scrolled to.
   */
  private onModelUpdated = () => {
    const displayedRows = this.gridApi?.getDisplayedRowCount() ?? 0;
    if (displayedRows !== this.displayedRows) {
      this.displayedRows = displayedRows;
      this.followEnd();
    }
  }

  private getDataFromEvent(event: any) {
    const { data } = event;

    if (event.event === FixSessionEventType.DATA && data) {
      const id = `${data.direction}-${data.sequence}-${data.msg.name}-${data.timestamp}`;
      return {
        direction: data.direction, message: data.msg.name,
        length: data.length, time: data.timestamp, msg: data.msg,
        rawMsg: data.fixMsg, sequence: data.sequence, id,
        // Counts the rows as they come in. Timestamps do not tell the order: they repeat.
        arrival: this.arrivals++,
        // The message as the session holds it, for the actions of the context menu.
        source: data as RefMessage
      }

    }

    return null;
  }

  componentDidUpdate(prevProps: Readonly<SessoinMessageStreamProps>, prevState: Readonly<SessoinMessageStreamState>, snapshot?: any): void {
    if (prevProps.session !== this.props.session) {
      this.subscribeSession()
      this.setState({ menuRow: undefined });
      this.loadTemplates();
    }
  }

  componentWillUnmount() {
    this.sessionSub?.unsubscribe();
    this.templateSub?.unsubscribe();
    this.resizeObserver?.disconnect();
    clearTimeout(this.followEndTimer);
  }

  private onResizeObserver() {
    this.resizeObserver = new ResizeObserver((entries: ResizeObserverEntry[]) => {
      if (!Array.isArray(entries)) {
        return;
      }

      const entry = entries[0];
      const width = (entry.contentRect.width);

      if (width < 491) {
        this.setState({ minimizedMode: true });
      } else {
        this.setState({ minimizedMode: false });
      }

      if (width > 0) {
        // The pane is back on screen (its tab was selected again) or was resized.
        this.followEnd();
      }
    });

    this.resizeObserver.observe(this.ref.current);
  }

  /** The focused row is the one the Message View shows. It follows the mouse and the arrow keys. */
  private onRowFocused = (event: { rowIndex: number | null }) => {
    const node = event.rowIndex === null ? undefined : this.gridApi?.getDisplayedRowAtIndex(event.rowIndex);

    this.setState({ selectedRow: node?.data });
    this.props.communicator.onMessageSelected({ def: node?.data.msg as any, session: this.props.session, rawMsg: node?.data.rawMsg });
  }

  /** Two selected rows can be compared. Rows are selected by the click, which comes after the focus. */
  private onSelectionChanged = () => {
    const rows = this.gridApi?.getSelectedRows();
    if (rows?.length === 2) {
      this.setState({
        selectedRows: rows.map((row: any) => ({
          def: row.msg,
          // The diff compares header, body and trailer.
          rawMsg: JSON.stringify(this.props.session.decodeWholeMessage(row.rawMsg) ?? row.msg.getValue(), null, 2),
          session: this.props.session
        })), diffModeEnabled: true
      })
    } else {
      this.setState({ selectedRows: [], diffModeEnabled: false })
    }
  }

  private onFilterHB = (hb: boolean) => {
    this.setState({ hb })
    if (!hb) {
      const filterModel = this.gridApi?.getFilterModel();
      this.gridApi?.setFilterModel({
        ...filterModel,
        message: {
          filterType: 'text',
          type: 'notEqual',
          filter: ["Heartbeat"]
        }
      });
    } else {
      const filterModel = this.gridApi?.getFilterModel();
      this.gridApi?.setFilterModel({ ...filterModel, message: null });
    }

    this.gridApi?.onFilterChanged();
  }

  private onFilterInput = (input: boolean) => {
    this.setState({ input })
    if (!input) {
      const filterModel = this.gridApi?.getFilterModel();
      this.gridApi?.setFilterModel({
        ...filterModel,
        direction: {
          filterType: 'text',
          type: 'equals',
          filter: ["IN"]
        }
      });
    } else {
      const filterModel = this.gridApi?.getFilterModel();
      this.gridApi?.setFilterModel({ ...filterModel, direction: null });
    }

    this.gridApi?.onFilterChanged();
  }

  private onFilterOutput = (output: boolean) => {
    this.setState({ output })
    if (!output) {
      const filterModel = this.gridApi?.getFilterModel();

      this.gridApi?.setFilterModel({
        ...filterModel,
        direction: {
          filterType: 'text',
          type: 'equals',
          filter: ["OUT"]
        }
      });
    } else {
      const filterModel = this.gridApi?.getFilterModel();
      this.gridApi?.setFilterModel({ ...filterModel, direction: null });
    }

    this.gridApi?.onFilterChanged();
  }

  private onScrollLockChanged = (e: any) => {
    this.setState({ scrollLocked: e.target.checked }, this.followEnd)
  }

  private onClear = () => {
    this.gridApi?.setGridOption('rowData', [])
  }

  private getPopoverForm = () => {
    const { input, output, hb, } = this.state;
    return <div className="menu-popover">
      <Form.Item name="switch" label={getIntlMessage("hide_hb")} >
        <Switch checked={hb} onChange={this.onFilterHB} />
      </Form.Item>
      <Form.Item name="switch" label={getIntlMessage("input")} >
        <Switch checked={input} onChange={this.onFilterInput} />
      </Form.Item>
      <Form.Item name="switch" label={getIntlMessage("output")} >
        <Switch checked={output} onChange={this.onFilterOutput} />
      </Form.Item>
    </div>
  }


  private getColDef = (cols: any[]): ColDef[] => {
    return cols.map(col => ({
      field: col.key,
      resizable: true,
      key: col.key,
      sortable: true,
      sort: col.sort,
      hide: col.hide ?? false,
      type: col.type === 'number' ? 'numericColumn' : undefined,
      headerName: col.label,
      minWidth: col.minWidth,
      maxWidth: col.maxWidth,
      initialWidth: col.width || 200,
      initialFlex: col.flex,
      cellClass: col.className,
      headerClass: col.headerClassName,
      cellRenderer: this.getCellRenderer(col),
      pinned: col.pinned,
      lockPinned: true,
      lockPosition: col.key === 'checked',
      cellClassRules: {
        'right-aligned': () => col.type === 'number',
        'direction-cell': () => col.key === 'direction',
      },
      filter: true,
      filterParams: col.filterParams,
      suppressColumnsToolPanel: col.type === 'custom',
      valueGetter: (params: any) => this.getValueGetter(col, params),
      comparator: col.comparator,
    }));
  }

  render() {
    const { diffModeEnabled, selectedRows, input,
      output, hb, showDiffModal, showSideBySideModal, scrollLocked, minimizedMode, menuRow, templates } = this.state;
    const { session, communicator } = this.props;

    return <div className="session-message-stream-wrapper" ref={this.ref}>
      <div className="header">
        <div className="title"><WechatOutlined />{getIntlMessage("title")}</div>
        <Form className="form-container">
          <Tooltip title={getIntlMessage("diff")}>
            <Button shape="circle" disabled={!diffModeEnabled} onClick={() => {
              this.setState({ showDiffModal: true })
            }} icon={<DiffOutlined />}></Button>
          </Tooltip>
          <Tooltip title={getIntlMessage("side_by_side")}>
            <Button shape="circle" disabled={!diffModeEnabled} onClick={() => {
              this.setState({ showSideBySideModal: true })
            }} icon={<SwapOutlined />}></Button>
          </Tooltip>

          {!minimizedMode && <div className="maximized-header">
            <Form.Item name="switch" label={getIntlMessage("hide_hb")} >
              <Switch checked={hb} onChange={this.onFilterHB} />
            </Form.Item>
            <Form.Item name="switch" label={getIntlMessage("input")} >
              <Switch checked={input} onChange={this.onFilterInput} />
            </Form.Item>
            <Form.Item name="switch" label={getIntlMessage("output")} >
              <Switch checked={output} onChange={this.onFilterOutput} />
            </Form.Item>
          </div>}
          {minimizedMode && <div className="minimized-header">
            <Popover content={this.getPopoverForm} trigger={["click"]} overlayClassName="header-menu-wrapper">
              <div className="menu-button">
                <MoreOutlined />
              </div>
            </Popover>
          </div>}
          {this.props.messageViewVisible === false && <Tooltip title={getIntlMessage("show_message_view")}>
            <Button shape="circle" className="show-message-view-btn" onClick={this.props.onShowMessageView} icon={<MessageOutlined />}></Button>
          </Tooltip>}
        </Form>
      </div>
      <div className="body">
        <div className="ag-theme-alpine message-table" >
          <Dropdown trigger={["contextMenu"]} visible={!!menuRow} onVisibleChange={this.onMenuVisibleChange}
            overlay={menuRow ? <StreamRowMenu session={session} communicator={communicator} row={menuRow}
              templates={templates} onDone={this.closeMenu} /> : <span />}>
            <div className="message-grid" onContextMenu={this.onContextMenu}>
              <AgGridReact
                onGridReady={this.onGridReady}
                onModelUpdated={this.onModelUpdated}
                onSortChanged={this.followEnd}
                rowData={this.state.rowData}
                suppressMenuHide={false}
                animateRows
                rowSelection="multiple"
                onCellFocused={this.onRowFocused}
                onSelectionChanged={this.onSelectionChanged}
                getRowId={this.getRowId}
                columnDefs={this.columnDefs}
              />
            </div>
          </Dropdown>
          {/* <AgGridReact
            modules={AllCommunityModules}
            rowData={this.state.rowData}
            onGridReady={this.onGridReady}
            rowSelection="multiple"
            onCellClicked={this.onRowSelected}
            getRowNodeId={(data) => data.id}
            animateRows={true}>
            {columnConfig.map((col: any) => {
              return <AgGridColumn
                field={col.key}
                resizable={true}
                key={col.key}
                sortable={true}
                sort={col.sort}
                hide={col.hide ?? false}
                type={col.type === 'number' ? 'numericColumn' : undefined}
                headerName={col.label}
                initialWidth={col.width || 200}
                initialFlex={col.flex}
                minWidth={col.minWidth}
                maxWidth={col.maxWidth}
                cellClass={col.className}
                headerClass={col.headerClassName}
                cellClassRules={{
                  'right-aligned': () => col.type === 'number',
                  'direction-cell': () => col.key === 'direction',
                }}
                cellRenderer={this.getCellRenderer(col)}
                valueGetter={(params) => this.getValueGetter(col, params)}
                suppressMovable={true}
              />
            })}
          </AgGridReact> */}
          <MessageDiffViewer msg1={selectedRows?.[0]?.rawMsg} msg2={selectedRows?.[1]?.rawMsg} visible={showDiffModal || showSideBySideModal}
            sideBySide={showSideBySideModal}
            msgObj1={selectedRows?.[0]} msgObj2={selectedRows?.[1]}
            closable={true} onDialogClosed={() => {
              this.setState({ showDiffModal: false, showSideBySideModal: false })
            }} />
        </div>

      </div>
      <div className="footer">
        <Button onClick={this.onClear} icon={<ClearOutlined />} className="clear-btn"> {getIntlMessage("clear")}</Button>
        <Checkbox onChange={this.onScrollLockChanged} checked={scrollLocked}>{getIntlMessage("scroll_lock")}</Checkbox>
      </div>
    </div>
  }
}

