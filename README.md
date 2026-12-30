# FIXYL
![logo.png](doc_support/icon.png)

FIXYL is a tool for testing and verifying software that uses the [FIX protocol](https://www.fixtrading.org/what-is-fix/). It allows establishing FIX sessions and exchanging (and manipulating) FIX messages. As this tool can act as a FIX client or a FIX server.

The tool is based on the message definition format used in [QuickFix](https://github.com/quickfix/quickfix/tree/master/spec) and the tool provides support for all standard and custom FIX dictionaries across version 4.x and 5.x of the FIX protocol. It features a wide variety of options to support the testing and debugging of FIX gateways. You can find a sample definition [here](https://github.com/quickfix/quickfix/blob/master/spec/FIX44.xml).

This tool is created using React, is based on Electron and supports cross-platform builds.


## Installation

### Installing from binaries

Pre-built binaries can be downloaded from the [Releases Page](https://github.com/yaalalabs/fixyl/releases). Make sure to use the installer for your operating system.

|OS         |Instructions                 |
|-----------|-----------------------------|
|Windows    | Download the .exe file      |
|Mac        | Download the .dmg file      |
|Linux      | Download the .AppImage file |


### Building from source

Building from source requires NodeJS 12 or higher. Note that this step can be initiated from all major operating systems (Linux, Windows, MacOS) and produces an installer for that operating system.

**For production:**

```bash
npm install
or 
npm install --legacy-peer-deps
npm run build
```

Once the build is complete, the installer can be found inside the `dist` directory.

![build_screenshot.jpg](doc_support/build_screenshot.jpg)

**For development:**

```bash
npm install
or 
npm install --legacy-peer-deps
npm run start
```

This launches a React development server on `localhost:3000`, and starts an Electron application instance pointing to it. Make sure that port `3000` is not already occupied by some other program.

**Running the tests:**

```bash
npm test
```

This runs the unit tests (vitest) under `src/**/*.test.ts`; `npm run test:watch` keeps them running while you edit.

# Usage

### First start-up

Once you start the application for the first time, it will ask for a `working directory` to store configuration files. Set this to a valid directory.

This directory is used for storing user configurations such as profiles and favorites. Deleting this directory manually would remove such configurations and would cause the application to prompt for a working directory the next time it is launched.

![start_screenshot.jpg](doc_support/start_screenshot.jpg)

## 1. Fix client mode

### Adding a new client profile

A profile contains all of the information required for creating a new FIX session. You may open the profile creation form by clicking on the `Profile` menu item and clicking the `+` button on the top of the opened panel.

Once this form is opened, you should enter the following information of the target FIX server:

|Field               |Description                                             |
|--------------------|--------------------------------------------------------|
|Name                |Name of the profile                                     |
|IP Address          |IP address of the target server                         |
|Port                |Port address of the target server                       |
|HB Interval         |Heartbeat interval for the session                      |
|Enable test requests|Send a TestRequest when the counterparty stays silent for a heartbeat interval. Turn it off to send heartbeats only|
|SenderCompId        |Username to use for the login and sender identification |
|Password            |Password of the above user to use for login             |
|TargetCompId        |Target system/firm identification                       |
|Dictionary Location |Location of the FIX dictionary definition XML file      |
|SSL Enabled         |Whether SSL is enabled or not                           |
|SSL Server Name     |SSL Server Name (for SNI) if different from host        |
|SSL CA Certificate  |CA certificate to be used for the handshake (.pem)      |
|SSL Certificate     |Self-signed certificate if not using a public one (.pfx)|
|Certificate Password|Password to decipher self-signed certificate            |

Pressing `Save` will create a new profile with the entered information.

![existing_profile_screenshot.jpg](doc_support/existing_profile_screenshot.jpg)

The profile information will be saved in a configuration file inside the `working directory` set for the application.

### Starting a FIX session

Open the `Profile` menu and click the connect button of the profile that you have previously created. This will open a TCP connection to the FIX server mentioned in the profile, A new tab will be opened in the main window for the established session.

If the connection is successful, the connection indicator will turn `green` and the state will be presented as `CONNECTED`. 

![new_session_screenshot.jpg](doc_support/new_session_screenshot.jpg)

## FIX Session Management

Each FIX session tab consists of the following 3 sections:

1. Session management
2. Message streams
3. Message preview

### Session Management

This section provides an overview of the session and tools required to interact with the active session. The following tabs are available in this section.

|Section     |Description                                                                                                                                                                                                                                                                                                                                                                                                      |Screenshot                                                                      |
|------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------|
|General     |Provides basic information on the FIX session, such as connection details and the status. It also provides the functionality to `connect` and `disconnect` the session, and switches for heartbeats, test requests, resend requests and auto login.                                                                                                                                                                                                                                          |![general_section_screenshot.jpg](doc_support/general_section_screenshot.jpg)   |
|New Message |Use this to send a new message through your FIX session. A message definition can be found using the dropdown menu (which supports auto complete). Selecting a message definition will prompt a form to fill the relevant fields before sending the message. You can also add the message you have saved to your favorites for later use. Refer [FIX Message Form](#fix-message-form) for more information. |                                                                                |
|Raw Data    |This is another way of sending a message. If you have a raw FIX message with printable field separators, use this tab to send it.                                                                                                                                                                                                                                                                                |![raw_data_section_screenshot.jpg](doc_support/raw_data_section_screenshot.jpg) |
|Favorites   |All the favorites that you have saved previously are listed here. You can select a saved favorite message and send it.                                                                                                                                                                                                                                                                                             |![favorite_section_screenshot.jpg](doc_support/favorite_section_screenshot.jpg) |
|Scenarios   |[EXPERIMATAL] This section gives users the ability to add automated testing for a message flow to cover a scenario. Refer [Scenario Configuration](#scenario-configuration) section for more information.                                                                                                                                                                                                    |                                                                                |

### Message Stream

This section shows all incoming and outgoing messages of the session. You can filter by `Heartbeat` , `In-coming` and `Out-going` messages. While `Scroll lock` is checked, the stream follows the newest message. Uncheck it to stay at the message you are reading.

You can select a message to get a preview of it. You can also select two messages (by selecting while pressing `Ctrl`) and click `View Diff` to compare the selected two messages in the message stream. The comparison covers the whole message: header, body and trailer.

![diff_view_screenshot.jpg](doc_support/diff_view_screenshot.jpg)

#### Actions on a message

Right-click a message in the stream to act on it.

|Action                |Description                                                                                                                                                                                                                                         |
|----------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
|Send favorite         |Sends one of your favorites at once. Reference values in the favorite are read from the message you clicked. Refer [Values from other messages](#values-from-other-messages). Favorites that read from this type of message are listed first.    |
|Open favorite         |Opens the favorite in the message form with the values it would send, so you can change it before you send it.                                                                                                                                     |
|Cancel order          |Opens an `OrderCancelRequest` for the order of the message. Available on every message that carries a `ClOrdID [11]`, for example the order you sent or an execution report you received for it.                                                   |
|Modify order          |Opens an `OrderCancelReplaceRequest` for the order of the message, in the same way.                                                                                                                                                                 |
|Edit as new message   |Opens a copy of the message in the message form.                                                                                                                                                                                                    |
|Copy FIX message      |Copies the raw message with `^A` between the fields, ready to paste into the Raw Data, Msg. Viewer or Msg. Diff form.                                                                                                                               |

A cancel or modify request is filled from the message you clicked:

1. `OrigClOrdID [41]` is the `ClOrdID` of the order as it was sent.
2. The fields that the request shares with the order are copied.
3. Variables that the order was sent with (`{incr:name}`, `{get:name}`, `{set:name}`, `{auto-gen}`) are taken over, also from the `Header Overrides`. An order sent with `ClOrdID = {incr:ORD}` gives a request with `OrigClOrdID = ORD_5` and `ClOrdID = {incr:ORD}`, so the request gets the next number. This works from the sent order and from an execution report received for it.
4. `ClOrdID [11]` and `TransactTime [60]` are set to `{auto-gen}` when the order had no variable there.

Nothing is sent until you press `Send` in the form.

### Message Preview

This section visualizes a message selected in the message stream. The search field highlights a tag, a field name or a value in the message.

![message_preview_screenshot.jpg](doc_support/message_preview_screenshot.jpg)

Each message is shown in two formats.

1. Decoded format where fields are shown in a tabular manner.
2. Raw format where raw data of the message is shown. Raw data of the message can be copied by clicking on this section.

The preview can be closed with the `X` in its title bar. The message stream and the session management pane then share its space. The `Show Message View` button in the title bar of the message stream brings it back.

## FIX Message Form

This form is used for editing messages before they are sent on the session. It can also be used for adding a configured message to the list of favorites for later use.

Following are some noteworthy features of this form:

1. If you press `Ctrl + F` you will get a search panel for searching through message fields.
2. The form also supports auto-generated fields. In order to use this, set the value of the field to `{auto-gen}`. Currently, auto generation of values are only supported on FIX fields of type `string`, `char`, `int`, `float`, `utctimestamp`, `monthyear`, `utcdateonly`, and `utctimeonly`. For example, if a date/time field is set to auto generate, the field value would be auto populated with the date always being set to the current date.
3. The `Header Overrides` section at the top of the form lets you set `OnBehalfOfCompID [115]` and `DeliverToCompID [128]` for that message only. A value entered here replaces the value configured in the profile's `Header Fields` (General tab); an empty field keeps the profile value. The overrides are stored with favorites and scenario input messages, and a raw message that already carries tag 115 or 128 keeps them as well.
4. The `⋮` button next to a field sets its value to a variable: an auto-generated value, a parameter (refer [Parameters](#parameters)) or a value from another message of the session (refer [Values from other messages](#values-from-other-messages)).

## Parameters

Global parameters (`Parameters` menu) and session parameters (General tab of a session) can be referenced from any field with `{get:name}`, `{set:name}` and `{incr:name}`. `{incr:name}` appends a counter to the parameter value and increments it each time a field that references it is encoded (once per such field, per sent message). The counter is written to the working directory together with the parameter (`global_params.json` for global parameters, `profiles.json` for session parameters), so it continues where it left off after a restart. Adding a parameter again with the same name resets its counter.

## Values from other messages

A field can take its value from another message of the session at the moment the message is sent. A typical case is a `NewOrderSingle` that carries the `QuoteID` and the price of a `Quote` you received.

Choose `Value from another message…` in the `⋮` menu of a field. The dialog lists the fields of the chosen message with their current values. Choose one and press `Use this value`. The field then shows the reference and the value it would send now.

A reference is a text of this form. You can also type it into a field.

|Reference                                 |Value that is sent                                              |
|------------------------------------------|----------------------------------------------------------------|
|`{ref:Quote.QuoteID}`                     |`QuoteID` of the latest `Quote`, sent or received               |
|`{ref:in:ExecutionReport.OrderID}`        |Received messages only. `out:` reads sent messages only         |
|`{ref:ExecutionReport[ExecType=F].LastPx}`|Latest `ExecutionReport` that carries `ExecType=F`              |
|`{ref:Quote.PartyID[2]}`                  |Second `PartyID` of the message, for repeating groups           |
|`{ref:Quote.5001}`                        |A tag number in place of a field name, also for custom tags     |
|`{ref:*.ClOrdID}`                         |`ClOrdID` of the message you right-clicked, whatever its type   |

Save a message with references to your favorites to use it again:

1. Sent from the form or from the `Favorites` tab, a reference reads the latest message that fits.
2. Sent from the right-click menu of the message stream (`Send favorite`, `Open favorite`), a reference reads the message you clicked when that message fits. So one favorite serves "the latest quote" and "exactly this quote".
3. In the dialog you can also choose `exactly` and one message of the session. The reference then names that message by its sequence number.

The value is taken from the raw message, so header and trailer tags can be read as well. When a reference finds no value, the message is not sent and a notification says which reference failed.

## Scenario Configuration

This section gives the user the ability to configure test scenarios. A scenario can have multiple stages and each stage has an input and an output. Both input and output can have multiple messages and each can be selected either from your favorites or manually.

![scenarios_screenshot.jpg](doc_support/scenarios_screenshot.jpg)

Execution is done stage by stage and the application will send each message in the input list and check the received messages against the ones mentioned in the output list. Each output message should have the field values that you want to check when the actual message is received. You can exempt a field from this validation by not having them in the  output messages.

You can also capture field values from the output message and use it in an input message. In the above screenshot, the `order` stage contains an input message for submitting a new order and the output message as the execution report that can be received if the order submission is successful. 

![scenarios_output_screenshot.jpg](doc_support/scenarios_output_screenshot.jpg)

The values received from the execution report can be captured using `{get: <unique name>}` tag.

The captured values are used in the next stage of this example by using `{set: <unique name>}` to send an order cancellation request.

IMPORTANT: This feature is currently in an experimental stage so you may find some issues. 

## 2. Fix server mode

### Adding a new server profile

First click on server option from side menu and go to the newly opened server tab. Next click on + to create a new server.
A server profile contains all of the information required for creating a new FIX server session. 

Once this form is opened, you should enter the following information of the target FIX server:

|Field               |Description                                             |
|--------------------|--------------------------------------------------------|
|Name                |Name of the profile                                     |
|Port                |Port address of the target server                       |
|HB Interval         |Heartbeat interval for the session                      |
|Enable test requests|Send a TestRequest when the counterparty stays silent for a heartbeat interval. Turn it off to send heartbeats only|
|SenderCompId        |Username to use for the login and sender identification |
|TargetCompId        |Target system/firm identification                       |
|Fix Version         |Fix 4 or Fix 5                                          |
|Dictionary Location |Location of the FIX dictionary definition XML file      |

Pressing `Save` will create a new profile with the entered information and start a new server.

When a new client connected to the server, the server tab will show it in list which can be selected to send and receive messages.

![scenarios_input_screenshot.jpg](doc_support/server_screenshot.jpg)

## Trubleshooting

The logs generated while running the application are captured in logs files. These logs will kept for 5 days and will be removed accordingly. The logs also consists of a log rotation which will rotate the log when logs file size exceeds 50 MB.

Following are the log file locations for each OS,
```
Windows
%USERPROFILE%\AppData\Roaming\fixyl\logs

Linux
~/.config/fixyl/logs/

MacOS
~/Library/Logs/fixyl/
```

## License 

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)

## Contribution

You may contribute to this project in any of the following manners.

* Use it in your work, and tell us about your experience. You can suggest changes, propose new features and report bugs.
* Better yet, fix bugs and implement features and submit your contribution as a pull request. We will review and merge. Note that all code contributed in this manner would be published under the same license terms as the main project.

---

Copyright 2026 [Yaala Labs](https://yaalalabs.com)

![yl_logo.png](doc_support/yl_logo.png)
