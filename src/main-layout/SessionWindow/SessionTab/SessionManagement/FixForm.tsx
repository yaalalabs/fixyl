import {
    CloseOutlined, MinusCircleOutlined, PlusOutlined,
    SendOutlined, StarOutlined, DownOutlined, UpOutlined
} from '@ant-design/icons';
import { Form, Input, Button, Popover, Collapse } from 'antd';
import moment from 'moment';
import React, { useRef } from 'react';
import { IgnorableInput } from 'src/common/IgnorableInput/IgnorableInput';
import { Toast } from 'src/common/Toast/Toast';
import { FixComplexType, FixField, HeaderOverrides, MESSAGE_LEVEL_HEADER_FIELDS, getEffectiveHeaderOverrides, isFieldFiller } from 'src/services/fix/FixDefs';
import { RefMessage } from 'src/services/fix/FixMessageRef';
import { MessageRefScope, MessageRefScopeValue } from 'src/common/MessageRef/MessageRefScope';
import { BaseClientFixSession, FixMessage, FixSession } from 'src/services/fix/FixSession';
import { GlobalServiceRegistry } from 'src/services/GlobalServiceRegistry';
import { LM } from 'src/translations/language-manager';
import "./FixForm.scss";
import { LogService } from 'src/services/log-management/LogService';

const Mark = require("mark.js");
const { Panel } = Collapse;

const getIntlMessage = (msg: string, options?: any) => {
    return LM.getMessage(`fix_form.${msg}`, options);
}

/** Form-name namespace of the message-level header fields; body fields live under "root". */
const HEADER_FIELD_PREFIX = "header";
const HEADER_PANEL_KEY = "header-overrides";
/** Text the field search must not mark: collapsed panel content and the explanatory hint. */
const SEARCH_EXCLUDES = [".ant-collapse-content-hidden", ".ant-collapse-content-hidden *", ".header-overrides-hint", ".header-overrides-hint *"];

const SaveAsForm = ({ togglePopover, onAddToFavorites, name }: {
    togglePopover: (state: boolean) => void,
    onAddToFavorites: (data: any) => void,
    name?: string
}) => {
    const formRef: any = useRef(null);

    const checkFormHasErrors = (): boolean => {
        const fields = formRef.current?.getFieldsError() ?? [];

        for (let i = 0; i < fields.length; i++) {
            const field = fields[i];
            if (field.errors.length > 0) {
                return true;
            }
        }

        return false;
    }

    return (<div className="save-as-form-container">
        <div className="header">
            <div className="close" onClick={() => togglePopover(false)}>✕</div>
        </div>
        <Form ref={formRef} layout="vertical" initialValues={{ name }} className="save-as-form"
            onFinish={(values) => {
                onAddToFavorites(values)
            }}>
            <div className="form-item-container">
                <Form.Item name="name" rules={[{
                    required: true,
                }]} label={getIntlMessage("name")}>
                    <Input />
                </Form.Item>
            </div>
            <div style={{ textAlign: "center" }}>
                <Button className="button-v2" type="primary" style={{ marginLeft: "auto" }}
                    htmlType="submit" onClick={() => {
                        setTimeout(() => {
                            if (!checkFormHasErrors()) {
                                togglePopover(false)
                            }
                        }, 10)
                    }}>
                    {getIntlMessage("save").toUpperCase()}
                </Button>
            </div>
        </Form>
    </div>);
}

interface FixFormProps {
    message: FixMessage;
    session: BaseClientFixSession;
    hideTitle?: boolean;
    removeNonFilledFields?: boolean;
    value?: any;
    disabled?: boolean;
    viewOnly?: boolean;
    /** Body values, and the message-level header fields (undefined when none are set). */
    onSend?: (data: any, headerOverrides?: HeaderOverrides) => void;
    name?: string;
    saveMode?: boolean;
    enableIgnore?: boolean;
    preferredFavName?: string;
    /** Hides the message-level header section, e.g. for expected incoming messages. */
    hideHeaderOverrides?: boolean;
    /** The message the form was opened on. Reference values ("{ref:...}") read from it first. */
    refContext?: RefMessage;
}

interface FixFormState {
    initialized: boolean;
    saving: boolean;
    confirmVisible: boolean;
    searchText?: string;
    markedItems: any[];
    currentMarkedIndex?: any;
    headerPanelOpen: boolean;
}

export class FixForm extends React.Component<FixFormProps, FixFormState> {
    fieldIterationIndex = 0;
    private formRef: any = React.createRef();
    private searchFormRef: any = React.createRef();
    private markInstance: any;
    private martkUpdateTimeout: any;
    private refScope?: MessageRefScopeValue;

    constructor(props: any) {
        super(props)
        this.state = {
            initialized: true,
            saving: false,
            confirmVisible: false,
            markedItems: [],
            headerPanelOpen: !!props.message?.getHeaderOverrides()
        }
    }

    componentDidUpdate(prevProp: FixFormProps) {
        if (prevProp.message !== this.props.message || prevProp.value !== this.props.value) {
            this.setState({ initialized: false, headerPanelOpen: !!this.props.message.getHeaderOverrides() })

            setTimeout(() => {
                this.setState({ initialized: true })
            }, 10)
        }
    }

    private getFieldValues = (def: FixMessage, inputData: any, namePrefix: string, fieldIterationIndex: number) => {
        const ret: any = {};
        const properties = Object.keys(inputData)
        def.fields.forEach(field => {
            const name = field.def.name;
            const filteredProperties = properties.filter(property => property.indexOf(`${namePrefix}__${name}__${fieldIterationIndex}`) > -1)
            filteredProperties.forEach(property => {
                let value = inputData[property]
                switch (field.def.type.toLowerCase()) {
                    case "utctimestamp":
                    case 'monthyear':
                    case 'utcdateonly':
                    case 'utctimeonly':
                        if (typeof value === "object") {
                            value = value?.toISOString();
                        }
                        break;
                }

                if (!field.required && value === "") {
                    return;
                }

                ret[name] = value
            })
        })

        return ret;
    }

    private getGroupValues = (def: FixMessage, inputData: any, namePrefix: string) => {
        const ret: any = [];
        (def.groupInstances[namePrefix] as any[])?.forEach((inst: any, index) => {
            const fieldData = this.getFieldValues(def, inputData, `${namePrefix}|G:${def.name}:${index}`, index)
            let groupData: any = {};
            def.groups.forEach(group => {
                groupData[group.name] = this.getGroupValues(group, inputData, `${namePrefix}|G:${def.name}:${index}`);
            })

            let componentData: any = {};
            def.components.forEach(comp => {
                componentData[comp.name] = this.getComponentValues(comp, inputData, `${namePrefix}|G:${def.name}:${index}`);
            })

            ret.push({ ...fieldData, ...groupData, ...componentData })
        })


        return ret;
    }

    private getComponentValues = (def: FixMessage, inputData: any, namePrefix: string) => {
        const fieldData = this.getFieldValues(def, inputData, `${namePrefix}|C:${def.name}:0`, 0)
        let groupData: any = {};
        def.groups.forEach(group => {
            groupData[group.name] = this.getGroupValues(group, inputData, `${namePrefix}|C:${def.name}:0`);
        })

        let componentData: any = {};
        def.components.forEach(comp => {
            componentData[comp.name] = this.getComponentValues(comp, inputData, `${namePrefix}|C:${def.name}:0`);
        })

        return { ...fieldData, ...groupData, ...componentData };
    }

    private getMessageData = (data: any) => {
        const { message } = this.props;
        const fieldData = this.getFieldValues(message, data, "root", 0)
        let groupData: any = {};
        message.groups.forEach(group => {
            groupData[group.name] = this.getGroupValues(group, data, "root")
        })

        let componentData: any = {};
        message.components.forEach(comp => {
            componentData[comp.name] = this.getComponentValues(comp, data, "root")
        })

        return { ...fieldData, ...groupData, ...componentData };
    }

    /**
     * Header fields that may be set on this message (see MESSAGE_LEVEL_HEADER_FIELDS), resolved
     * against the loaded dictionary. Never required here: an empty value means "use the profile".
     */
    private getMessageLevelHeaderFields = (): FixField[] => {
        const { session } = this.props;
        const headerFields = session.getHeaderFields();
        const fields: FixField[] = [];

        MESSAGE_LEVEL_HEADER_FIELDS.forEach(name => {
            const headerField = headerFields.find(inst => inst.type === "field" && (inst.field as FixField).def.name === name);
            const def = headerField ? (headerField.field as FixField).def : session.getFieldDef(name);
            if (def) {
                fields.push(new FixField(def, false));
            }
        });

        return fields;
    }

    private getHeaderOverrideData = (data: any): HeaderOverrides | undefined => {
        const raw: HeaderOverrides = {};
        this.getMessageLevelHeaderFields().forEach(field => {
            let value = data?.[`${HEADER_FIELD_PREFIX}__${field.def.name}__0`];
            if (typeof value === "object" && value !== null && typeof value.toISOString === "function") {
                value = value.toISOString();
            }

            raw[field.def.name] = value;
        })

        // Same normalisation as the encoder, so what gets saved is exactly what gets sent.
        const effective = getEffectiveHeaderOverrides(raw);
        return Object.keys(effective).length > 0 ? effective : undefined;
    }

    private createHeaderOverrideFormData = () => {
        const overrides = this.props.message.getHeaderOverrides();
        const ret: any = {};
        this.getMessageLevelHeaderFields().forEach(field => {
            ret[`${HEADER_FIELD_PREFIX}__${field.def.name}__0`] = this.getValue(field, overrides);
        })

        return ret;
    }

    onFinished = (data: any) => {
        const { onSend } = this.props;
        const ret = this.getMessageData(data);

        onSend?.(ret, this.getHeaderOverrideData(data));
    }

    private onAddToFavorites = (name: string) => {
        const { session, message } = this.props;
        const data = this.formRef.current?.getFieldsValue();
        const ret = this.getMessageData(data);
        const headerOverrides = this.getHeaderOverrideData(data);
        this.setState({ saving: true })

        GlobalServiceRegistry.favoriteManager.addToFavorites((session as FixSession).profile, message, name, ret, headerOverrides).then(() => {
            this.setState({ saving: false })
            LogService.log('Add to favorites successful', name);
            Toast.success(getIntlMessage("msg_saving_success_title"), getIntlMessage("msg_saving_success", { name }))
        }).catch(error => {
            this.setState({ saving: false })
            LogService.error('Saving failed', error);
            Toast.error(getIntlMessage("msg_saving_failed_title"), getIntlMessage("msg_saving_failed"))
        });
    }

    private getValue = (field: FixField, inputData: any) => {
        if (!inputData) {
            return undefined;
        }

        const name = field.def.name;
        const value = inputData[name];
        if (!value) {
            return undefined;
        }

        const type = field.def.type.toLowerCase();
        switch (type) {
            case "utctimestamp":
            case "monthyear":
            case "utcdateonly":
            case "utctimeonly": {
                if (isFieldFiller(value)) {
                    return value;
                }
                const fixFormats: Record<string, string> = {
                    utctimestamp: "YYYYMMDD-HH:mm:ss.SSS",
                    monthyear: "YYYYMM",
                    utcdateonly: "YYYYMMDD",
                    utctimeonly: "HH:mm:ss.SSS",
                };
                return moment(value, [fixFormats[type], moment.ISO_8601]);
            }
            default:
                return value;
        }
    }

    private createFieldValues = (def: FixMessage, inputData: any, namePrefix: string, fieldIterationIndex: number) => {
        const ret: any = {};
        def.fields.forEach(field => {
            const name = field.def.name;
            ret[`${namePrefix}__${name}__${fieldIterationIndex}`] = this.getValue(field, inputData)
        })

        return ret;
    }

    private createGroupValues = (def: FixMessage, inputData: any, namePrefix: string) => {
        let ret: any = {};
        inputData?.forEach((inst: any, index: number) => {
            const groupName = `${namePrefix}|G:${def.name}:${index}`;

            const fieldData = this.createFieldValues(def, inst, groupName, index)
            let groupData: any = {};
            def.groups.forEach(group => {
                groupData = { ...groupData, ...this.createGroupValues(group, inst?.[group.name], groupName) };
            })

            let componentData: any = {};
            def.components.forEach(comp => {
                componentData = { ...componentData, ...this.createComponentValues(comp, inst?.[comp.name], groupName) };
            })

            ret = { ...ret, ...fieldData, ...groupData, ...componentData }
        });

        def.groupInstances[namePrefix] = def.groupInstances[namePrefix] ?? (inputData ? inputData.map(() => ({})) : [])

        return ret;
    }

    private createComponentValues = (def: FixMessage, inputData: any, namePrefix: string) => {
        const fieldData = this.createFieldValues(def, inputData, `${namePrefix}|C:${def.name}:0`, 0)
        let groupData: any = {};
        def.groups.forEach(group => {
            groupData = { ...groupData, ...this.createGroupValues(group, inputData?.[group.name], `${namePrefix}|C:${def.name}:0`) };
        })

        let componentData: any = {};
        def.components.forEach(comp => {
            componentData = { ...componentData, ...this.createComponentValues(comp, inputData?.[comp.name], `${namePrefix}|C:${def.name}:0`) };
        })

        return { ...fieldData, ...groupData, ...componentData };
    }

    private createFormData = (data: any) => {
        const { message } = this.props;
        const fieldData = this.createFieldValues(message, data, "root", 0)
        let groupData: any = {};
        message.groups.forEach(group => {
            groupData = { ...groupData, ...this.createGroupValues(group, data[group.name], `root`) }
        })

        let componentData: any = {};
        message.components.forEach(comp => {
            componentData = { ...componentData, ...this.createComponentValues(comp, data[comp.name], "root") }
        })

        return { ...fieldData, ...groupData, ...componentData };
    }

    private getInitialValues() {
        const { session, value } = this.props;
        const { hbInterval, password } = (session as FixSession).profile;
        const headerValues = this.createHeaderOverrideFormData();
        if (value) {
            return { ...this.createFormData(value), ...headerValues };
        }

        return {
            root__HeartBtInt__0: hbInterval,
            root__Password__0: password,
            ...headerValues
        };
    }

    private togglePopover = (state: boolean) => {
        this.setState({ confirmVisible: state })
    }

    /**
     * Lets the fields offer reference values. Not for the expected messages of a scenario: those
     * are compared with what arrives, not sent. The object is kept, so that the fields are not
     * rendered again on every render of the form.
     */
    private getRefScope = (): MessageRefScopeValue | undefined => {
        const { session, refContext, enableIgnore } = this.props;
        if (enableIgnore) {
            return undefined;
        }

        if (this.refScope?.session !== session || this.refScope?.context !== refContext) {
            this.refScope = { session, context: refContext };
        }

        return this.refScope;
    }

    private getFieldRender = (field: FixField, required: boolean, parent: string, fieldIterationIndex: number) => {
        const { enableIgnore } = this.props;
        return <IgnorableInput enableIgnore={enableIgnore} componentProps={{ field, required, parent, fieldIterationIndex }} />
    }

    renderField = (field: FixField, level: number, fieldIterationIndex: number, parent: string) => {
        const { def } = field;
        const fieldName = `${parent}__${def.name}__${fieldIterationIndex}`;

        if (this.props.removeNonFilledFields) {
            const initialValues = this.getInitialValues();
            if (initialValues[fieldName] === undefined) {
                return null
            }
        }

        return <div className="fix-field-wrapper" key={fieldName} style={{ marginLeft: level * 10 }}>
            {<Form.Item name={fieldName} label={<span>{def.name}<span className="field-number">[{def.number}]</span></span>}
                rules={[{ required: field.required, message: 'Please input valid value!' }]} >
                {this.getFieldRender(field, field.required, parent, fieldIterationIndex)}
            </Form.Item>}
        </div>
    }

    renderGroups = (group: FixComplexType, level: number, parent: string) => {
        const newLevel = level++;
        if (!group.groupInstances[parent]) {
            if (group.required) {
                group.groupInstances[parent] = [{}];
            } else {
                group.groupInstances[parent] = [];
            }
        }

        const remove = (index: number) => {
            const array = group.groupInstances[parent];
            array.splice(index, 1);
            group.groupInstances[parent] = [...array];
            this.forceUpdate();
        }

        return <div className="fix-group" style={{ marginLeft: level * 10 }}>
            <div className="fix-group-title">{getIntlMessage("group", { type: `${group.name} [${group.id}]` })}
                <div className="fix-group-insert" onClick={() => {
                    group.groupInstances[parent].push({})
                    this.forceUpdate();
                }}><PlusOutlined /></div></div>
            <div className="fix-group-fields">
                {(group.groupInstances[parent] as any[])?.map((val, i) => {
                    return <div className="repitition-block" key={i}>
                        <div className="repitition-block-content">
                            {this.renderFormFields(group, newLevel, i, `${parent}|G:${group.name}:${i}`)}
                        </div>
                        <MinusCircleOutlined
                            className="dynamic-delete-button"
                            onClick={() => remove(i)}
                        />
                    </div>
                })}
            </div>
        </div>
    }

    renderComponents = (component: FixComplexType, level: number, parent: string) => {
        const newLevel = level++;
        return <div className="fix-component" style={{ marginLeft: level * 10 }} key={component.name + newLevel}>
            <div className="fix-component-title">{getIntlMessage("component", { type: component.name })}</div>
            <div className="fix-component-fields">
                {this.renderFormFields(component, newLevel, 0, `${parent}|C:${component.name}:0`)}
            </div>
        </div>
    }

    /**
     * True when the search text names one of the message-level header fields, e.g. "OnBehalf".
     * Needs a few characters so that typing the first letter of a body field does not open the panel.
     */
    private searchHitsHeaderField = (searchText?: string) => {
        if (!searchText || searchText.trim().length < 3 || this.props.hideHeaderOverrides) {
            return false;
        }

        const needle = searchText.trim().toLowerCase();
        return this.getMessageLevelHeaderFields().some(field => field.def.name.toLowerCase().indexOf(needle) > -1);
    }

    private renderHeaderOverrides = () => {
        const { hideHeaderOverrides, removeNonFilledFields, message } = this.props;
        const { headerPanelOpen } = this.state;
        if (hideHeaderOverrides) {
            return null;
        }

        const fields = this.getMessageLevelHeaderFields();
        const hasOverrides = !!message.getHeaderOverrides();
        if (fields.length === 0 || (removeNonFilledFields && !hasOverrides)) {
            return null;
        }

        // forceRender keeps the fields in the form while collapsed, so the field search can find them.
        return <Collapse className="header-overrides" activeKey={headerPanelOpen ? [HEADER_PANEL_KEY] : []} expandIconPosition="end"
            onChange={(keys) => this.setState({ headerPanelOpen: (Array.isArray(keys) ? keys : [keys]).indexOf(HEADER_PANEL_KEY) > -1 })}>
            <Panel header={getIntlMessage("header_overrides")} key={HEADER_PANEL_KEY} forceRender>
                <div className="header-overrides-hint">{getIntlMessage("header_overrides_hint")}</div>
                {fields.map(field => this.renderField(field, 0, 0, HEADER_FIELD_PREFIX))}
            </Panel>
        </Collapse>
    }

    private renderFormFields = (message: FixComplexType, level: number, fieldIterationIndex: number, parent: string) => {
        return message.getFieldOrder().map(inst => {
            switch (inst.type) {
                case "field":
                    const field = message.fields.get(inst.name);
                    return field && this.renderField(field, level, fieldIterationIndex, parent)
                case "component":
                    const comp = message.components.get(inst.name);
                    return comp && this.renderComponents(comp, level, parent)
                case "group":
                    const group = message.groups.get(inst.name);
                    return group && this.renderGroups(group, level, parent)
                default:
                    return null;
            }
        })
    }

    private renderSearchForm = () => {
        const { name } = this.props;
        const { currentMarkedIndex, markedItems } = this.state;

        return <div className="search-wrapper">
            <Form ref={this.searchFormRef}>
                <Form.Item name="search">
                    <Input placeholder={getIntlMessage("search")} onChange={(e) => {
                        const searchText = e.target.value;
                        // Open the header panel when the search names one of its fields, otherwise its matches stay hidden.
                        const headerPanelOpen = this.state.headerPanelOpen || this.searchHitsHeaderField(searchText);
                        this.setState({ searchText, markedItems: [], currentMarkedIndex: undefined, headerPanelOpen }, () => {
                            clearTimeout(this.martkUpdateTimeout);
                            const itemArray: any[] = [];

                            this.markInstance = new Mark(document.querySelector(`#search-node${name}`));
                            this.markInstance.unmark({
                                done: () => {
                                    this.markInstance.mark(this.state.searchText, {
                                        exclude: SEARCH_EXCLUDES,
                                        each: (data: any) => {
                                            clearTimeout(this.martkUpdateTimeout);
                                            itemArray.push(data);

                                            this.martkUpdateTimeout = setTimeout(() => {
                                                let currentMarkedIndex = undefined;
                                                if (itemArray.length > 0) {
                                                    currentMarkedIndex = 0;
                                                    itemArray[0].scrollIntoView();
                                                }

                                                this.setState({ markedItems: itemArray, currentMarkedIndex })
                                            })
                                        },
                                    });
                                }
                            });
                        });

                    }} />
                </Form.Item>
            </Form>
            {currentMarkedIndex !== undefined && <div className="search-selector">
                <DownOutlined onClick={() => {
                    const markedIndex = currentMarkedIndex + 1;
                    if (markedIndex < markedItems.length) {
                        markedItems[markedIndex]?.scrollIntoView();
                        this.setState({ currentMarkedIndex: markedIndex })
                    }
                }} />
                <UpOutlined onClick={() => {
                    const markedIndex = currentMarkedIndex - 1;
                    if (markedIndex > -1) {
                        markedItems[markedIndex]?.scrollIntoView();
                        this.setState({ currentMarkedIndex: markedIndex })
                    }
                }} />
                <span className="search-selector-text">{(currentMarkedIndex + 1)}/{markedItems.length}  </span>
            </div>}
            <CloseOutlined onClick={() => {
                this.setState({ markedItems: [], currentMarkedIndex: undefined })
                this.markInstance?.unmark();
                this.searchFormRef?.current.resetFields();
            }} />
        </div>
    }

    render() {
        const { hideTitle, session, message, viewOnly, disabled, name, saveMode, preferredFavName } = this.props;
        const { initialized, confirmVisible, saving } = this.state;

        return <div className="fix-form-container">

            {!hideTitle && <div className="form-header">
                <div className="title">
                    {getIntlMessage("title", { type: message.name })}
                </div>
            </div>}
            {this.renderSearchForm()}
            {initialized && <Form ref={this.formRef} layout="horizontal" initialValues={this.getInitialValues()} labelCol={{ span: 10 }} labelAlign="left" onFinish={this.onFinished}>
                <div className="form-body" id={`search-node${name}`}>
                    <MessageRefScope.Provider value={this.getRefScope()}>
                        {this.renderHeaderOverrides()}
                        {this.renderFormFields(message, 0, 0, "root")}
                    </MessageRefScope.Provider>
                </div>
                {!viewOnly && <div className="form-footer">
                    {(!saveMode) && <React.Fragment>
                        <Popover
                            content={<SaveAsForm togglePopover={this.togglePopover} name={preferredFavName}
                                onAddToFavorites={(data) => { this.onAddToFavorites(data.name); }} />}
                            title={getIntlMessage("save_as").toUpperCase()}
                            placement="top"
                            visible={confirmVisible}
                        >
                            <Button type="ghost" loading={saving} icon={<StarOutlined />} onClick={() => this.togglePopover(true)}>{getIntlMessage("add_to_fav")}</Button>
                        </Popover>

                        <Button disabled={disabled} htmlType="submit" type="primary" icon={<SendOutlined />}>{getIntlMessage("send")}</Button>
                    </React.Fragment>}
                    {saveMode && <Button disabled={disabled} htmlType="submit" type="primary" className="save-btn" icon={<SendOutlined />}>{getIntlMessage("save")}</Button>}
                </div>}
            </Form>}
        </div>

    }

}
