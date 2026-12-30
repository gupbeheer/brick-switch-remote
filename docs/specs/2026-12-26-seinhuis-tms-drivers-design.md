# Seinhuis TMS: pluggable drivers

Date: 2026-12-26
Status: built on branch tms-drivers; hand check pending
Builds on: part 1 (`docs/specs/2026-12-25-seinhuis-tms-design.md`) and part 2
(`docs/specs/2026-12-25-seinhuis-tms-part2-design.md`).
Branch: `tms-drivers`, started from `tms-part2`.

Trains and switches can be driven by different mechanisms. A *driver* is one kind of
mechanism. The controller talks to every driver through one interface, so a new
mechanism is a new driver folder and nothing else in the server or the page changes.

## Scope

- A driver interface and a registry of drivers in the server.
- Four roles filled by three drivers:
  - `poweredUp`: trains on Powered Up hubs (88009). Today's code behind the interface.
  - `aseries`: switches on A Series boxes (today's pulse) and, new, trains on an A
    Series output.
  - `mqtt`: switches on an ESP32 board (or anything else that speaks the topics below)
    over MQTT, with a broker built into the server (Aedes).
- Driver settings described as field lists. The server checks them; the Settings page
  draws its forms from them.
- `config.json` in a new shape, with the part 1 file converted on load.

## Non-goals

- ESP32 firmware. This spec fixes only the MQTT topics and payloads.
- An ESP32 (or MQTT) train driver. The interface allows it; it is not built now.
- Drivers as separate npm packages, or loaded or changed while the server runs.
- TLS on the MQTT port. Boards log in with a name and password on the local network.
- Telling two A Series boxes apart (part 1 Task 1 decides whether that is possible).

## Words

- **Driver**: code for one kind of mechanism, in `server/src/drivers/<id>/`.
- **Device**: one physical thing a driver talks to: a Powered Up hub, an A Series box,
  an MQTT board. A train or a switch belongs to exactly one device.
- **Fields**: the settings a driver asks for, per driver, per device, per train and per
  switch.

## Driver interface

In `server/src/drivers/types.ts`. Pure types; the web page imports them type-only.

```ts
type Role = 'train' | 'switch';

type Field =
  | { key: string; type: 'number'; min: number; max: number; step?: number; unit?: string; default: number }
  | { key: string; type: 'boolean'; default: boolean }
  | { key: string; type: 'choice'; options: string[]; default: string }
  | { key: string; type: 'text'; pattern: string; maxLength: number; default: string; secret?: boolean }
  | { key: string; type: 'found'; default: '' };   // one of the driver's found items (e.g. a scanned hub)

type Settings = Record<string, number | boolean | string>;

interface DriverInfo {
  id: string;                       // 'poweredUp' | 'aseries' | 'mqtt'
  roles: Role[];
  driverFields: Field[];            // once per driver, e.g. the MQTT board password
  deviceFields: Field[];
  trainFields: Field[];             // empty when 'train' is not in roles
  switchFields: Field[];
  deviceActions: string[];          // e.g. ['pair'], ['connect']
  driverActions: string[];          // e.g. ['scan']
}

interface DeviceStatus {
  ready: boolean;                   // commands can be sent now
  status: string;                   // i18n key part: 'paired' | 'notPaired' | 'connected' | 'disconnected' | 'online' | 'offline'
  battery?: number | null;
}

interface DriverConfig {            // the part of the config that belongs to this driver
  settings: Settings;
  devices: DeviceConfig[];
  trains: TrainConfig[];
  switches: SwitchConfig[];
}

interface Driver {
  readonly info: DriverInfo;
  start(): Promise<void>;
  close(): Promise<void>;
  /** Cross-item rules the field checks cannot see. Each problem is one line of the message; null is fine. */
  check(config: DriverConfig): string | null;
  /** Called with the new config after every accepted change, and once before start(). */
  configure(config: DriverConfig): void;
  status(): { devices: Record<string, DeviceStatus>; found: { id: string; name: string }[] };
  deviceAction(deviceId: string, action: string): Promise<void>;
  driverAction(action: string): Promise<void>;
  setSpeed(train: TrainConfig, percent: number): Promise<void>;      // -100..100
  throwSwitch(item: SwitchConfig, position: Position): Promise<void>; // resolves once the switch is there
  /** Stops everything this driver moves. Must settle within 1 s; never throws for one failed item. */
  stopAll(): Promise<void>;
  onChange(cb: () => void): void;
  /** A device reports a switch position on its own (MQTT boards do). */
  onPosition(cb: (switchId: string, position: Position | null) => void): void;
  /** Something the user must see: a failed or late stop, a lost device. With stopAll, the
   *  controller stops every driver (a lost Powered Up hub does this, as in part 1). */
  onFault?(cb: (fault: { message: string; stopAll?: boolean }) => void): void;
}
```

- `tuning: true` marks a field that does not change wiring; changing only such fields keeps a switch's known position.
- The registry (`server/src/drivers/index.ts`) lists the drivers. Adding a driver is a
  folder plus one line there, plus its labels in `en.json` and `nl.json`.
- Labels: `drivers.<id>.name`, `drivers.<id>.fields.<key>`, `drivers.<id>.status.<status>`,
  `drivers.<id>.actions.<action>`, choice values `drivers.<id>.options.<key>.<value>`.
  A missing label shows the key itself; a test checks that every built-in driver has all
  of its labels in both languages.

## Fields and checks

`server/src/drivers/fields.ts` checks a `Settings` object against a field list:
unknown keys are dropped, a missing key takes the default, a value of the wrong type or
out of range is refused with the field named (`trains[2].settings.port: must be A or B`).
A `number` with `step` must be a whole multiple of it. `text` must match `pattern` (whole
string) and `maxLength`. A `found` value is any non-empty string up to 64 characters
(found items change; it is checked against the found list only when used).

A secret text may also be `""`, meaning not set; the pattern applies to other values.
A `found` field has default `""`, so a device cannot be saved until one is picked.

Secret fields (`secret: true`) never leave the server: in `State` the value is replaced by
`""` and `secretsSet: string[]` names the keys that have a value. Saving with `""` keeps
the old value; `null` clears it.

## Config, version 2

```ts
interface Config {
  version: 2;
  drivers: Record<string, Settings>;           // driverFields per driver id
  devices: DeviceConfig[];                     // { id, name, driver, settings }
  trains: TrainConfig[];                       // { id, name, deviceId, settings }
  switches: SwitchConfig[];                    // { id, name, deviceId, settings }
  pin: string | null;
}
```

- `deviceId` must name a device whose driver has the role. Ids keep part 1's rules and
  are unique per list. A device with trains or switches cannot be deleted ("device still
  has trains or switches"). A switch linked in the layout still cannot be deleted.
- After the field checks, each driver's `check` runs on its part; a problem refuses the
  whole change and names the driver. Only problems the saved config did not already have
  refuse a change, so a config that loaded with a problem can still be edited (the startup
  error stays in errors).
- **Conversion from part 1** (a file without `version`):
  - each box → a device `{ id, name, driver: 'aseries', settings: {} }`;
  - each switch → `{ id, name, deviceId: boxId, settings: { output, power, ms, straightIsForward } }`;
  - each distinct train `hubId` → a device `{ id: 'hub-' + n (1, 2, …), name: hubId,
    driver: 'poweredUp', settings: { hubId } }`, and the train gets `deviceId` and
    `settings: { port }`;
  - the PIN is kept.
  The part 1 file is copied to `config.v1.json.bak` first, then the new shape is saved.
  A file that is neither shape goes to `config.json.bak` as before.

## State and messages

`State` drops `hubs` and `pairedBoxes` and gains:

```ts
drivers: DriverInfo[];
devices: Record<string, DeviceStatus>;              // by device id
found: Record<string, { id: string; name: string }[]>; // by driver id
secretsSet: Record<string, string[]>;               // by driver id
```

`config` in `State` has secrets blanked (see Fields). `switchPositions`, `speeds`, `busy`,
`errors`, `layout` stay.

Messages (all need the PIN, as before):

| Old | New |
|---|---|
| `saveBox`, `deleteBox` | `saveDevice { device }`, `deleteDevice { id }` |
| `pairBox`, `connectHub` | `deviceAction { deviceId, action }` |
| `scanHubs` | `driverAction { driver, action }` |
| — | `saveDriverSettings { driver, settings }` |

`saveTrain`, `saveSwitch` carry the new shapes. An unknown action is refused.

## Controller

- Holds one instance of each registered driver, built in `main.ts` with what it needs
  (the advertiser, the hubs, the MQTT port). Tests pass fake drivers.
- `setSpeed` and `throwSwitch` look up the item, refuse when its device is not `ready`
  (`"<device name> is not ready"`), and call the driver. Switch positions: unknown (null)
  while a throw runs, the position once `throwSwitch` resolves, null when it fails.
  `onPosition` from a driver sets the position directly.
- `stopAll` calls every driver's `stopAll` at once (`Promise.allSettled`) and does not
  wait longer than 1 s for any of them; a driver that is late or fails is reported in
  `errors` and the others are not held up. Speeds go to 0 at once.
- `onChange` from any driver sends a new state.
- `onFault` from a driver adds its message to `errors`; with `stopAll: true` the controller
  runs `stopAll` with that message as the reason.
- Before a change to a train's device or settings, or its deletion, is applied, the
  controller stops that train with its old config (`setSpeed(old, 0)`), as part 1 did.
  The same for every train on a device whose settings change or that is deleted.

## Driver: poweredUp

Roles: train. Device fields: `hubId` (`found`). Train fields: `port` (`choice` A, B;
default A). Device action: `connect`. Driver action: `scan`. Found: the scanned hubs.
When the scan finds the hub of a device, it is connected as if `connect` was pressed
(added 30 December 2026); a failure is reported once until a connect succeeds.
Status: `connected` (ready) or `disconnected`, with battery. Behaviour as in part 1.
A hub that disconnects: the driver stops its own trains and reports
`{ message: "hub disconnected: <name>", stopAll: true }`. `stopAll` skips a train whose
device is missing and still stops the others; a failed or late hub is reported through
`onFault`.

## Driver: aseries

Roles: train, switch. Device fields: none. Device action: `pair`. Status `paired` (ready)
or `notPaired`.

- Switch fields: `output` (A, B), `power` (number 1..100, step 1, unit %, default 60),
  `ms` (number 10..2000, step 1, unit ms, default 50), `straightIsForward` (boolean, default true).
- Train fields: `output` (A, B), `reverse` (boolean, default false).

**One radio for all boxes.** Every A Series packet carries a speed for output A and for
output B, and every paired box obeys it. The driver therefore owns the packet queue and
keeps the current train speed for A and for B:

- Between commands the packet on air is `packet(trainA, trainB)`, not STOP. With no train
  running that equals STOP.
- A switch pulse on output A sends `packet(pulse, trainB)`, then returns to the idle
  packet; the same the other way round.
- `setSpeed` on an A Series train changes its output's speed and puts the new idle packet
  on air (queued behind a running pulse; never interrupting it). While a pulse is on air, its
  packet is sent again at once with the new train speed, for the pulse's remaining time.
  Speed steps as in part 1.
- `check` refuses a config where an output is used by a train and a switch, or by two
  trains: "A Series output A is used by a train and a switch". (Two switches on the same
  output of different boxes stay allowed, as in part 1.)
- `pair` is refused while an A Series train runs: "stop the A Series trains first"
  (pairing takes the air for 3.5 s).
- `stopAll` sets both train speeds to 0 and cancels the queue with STOP.

## Driver: mqtt

Roles: switch. Driver fields: `boardPassword` (text, secret, pattern `.{8,64}`, default `""`). Device fields: `board` (text, pattern `[a-z0-9-]{1,32}`, the board's MQTT name),
`answerMs` (number 500..10000, step 100, unit ms, default 2000). Switch fields: `index`
(number 0..31, step 1, default 0). No actions. Status `online` (ready) or `offline`.
`check` refuses two devices with the same `board` ("board b1 is used twice") and two switches
with the same device and `index` ("board b1 switch 3 is used twice").

**Broker.** Aedes 2 (`aedes`, `Aedes.createBroker()`), listening on TCP port `MQTT_PORT`
(default 1883) on all interfaces. The driver itself is an MQTT client (`mqtt` package,
mqtt.js 5) connected to it, so the same code works against an outside broker:
`MQTT_URL` (with `MQTT_USERNAME`, `MQTT_PASSWORD`) skips the built-in broker.

**Who may connect** (built-in broker only):
- The server's own client: user `seinhuis-server`, password a random 32-byte token made
  at start.
- A board: user = a configured device's `board`, password = `boardPassword`. Without a
  `boardPassword`, or for an unknown name, the login is refused. A refused login is
  answered after 1 s. At most 8 logins are checked at once; more are refused at once
  (the server's own login is exempt).
- A board may publish only to `seinhuis/<board>/status` and
  `seinhuis/<board>/switch/<n>/state`, and subscribe only to
  `seinhuis/<board>/switch/+/set`. Anything else is refused.

**Topics** (`<n>` is the switch's `index`):

| Topic | Payload | From | QoS | Retained |
|---|---|---|---|---|
| `seinhuis/<board>/switch/<n>/set` | `straight` or `turn` | server | 1 | no |
| `seinhuis/<board>/switch/<n>/state` | `straight`, `turn` or `unknown` | board | 1 | yes |
| `seinhuis/<board>/status` | `online` or `offline` | board (offline as its last will) | 1 | yes |

- `throwSwitch` refuses when the board is offline, publishes `set`, and resolves when that
  switch's `state` equals the position; after `answerMs` without it the throw fails with
  "<switch name> did not answer".
- A `state` that arrives on its own goes through `onPosition` (`unknown` → null).
- A board that goes offline sets its switches to unknown.
- `stopAll` has nothing to stop (switch moves are short and end on their own); it resolves.
- `close` ends the client and the broker.

## Settings page

General tab, built only from `State.drivers` and the field lists:

- **Devices**: a list; "Add device" asks for the driver first, then name and the device
  fields. Each device shows its status and its action buttons. Driver actions (Scan)
  sit at the top of that driver's devices.
- **Driver settings** per driver that has `driverFields` (MQTT board password: shows
  "set" / "not set", a field to change it, and Clear).
- **Switches** and **Trains**: pick the device (only devices whose driver has the role),
  then the driver's fields for that role.
- One component draws a field list: number (input with min/max/step and unit), boolean
  (checkbox), choice (select with labels), text (input; password input for secrets),
  found (select from `found[driver]`, plus the current value if it is not in the list).
- Text through `t()`; driver labels as listed above.

## Drive page

Train cards and the drawing use `devices[deviceId].ready` and its status label instead of
hubs and paired boxes. "Pair the box first" becomes "<device name> is not ready"
(`drive.deviceNotReady`). Otherwise unchanged.

## Errors and safety

- Nothing moves without an explicit command, as before. A retained `set` cannot exist:
  the server publishes `set` without retain and boards may not publish `set`.
- Stop all reaches every driver at once; a slow or failed driver does not delay the
  others.
- A driver that throws in `start` is reported in `errors`; the other drivers still start.

## Testing

- `fields.ts`: every field type, defaults, ranges, step, pattern, unknown keys, secrets.
- Config: version 2 checks; conversion of a real part 1 file (boxes, switches, two trains
  on one hub, one on another), with `config.v1.json.bak` written and the PIN kept.
- A contract test file run against every driver with its fakes: info is consistent
  (fields only for its roles), `stopAll` settles within 1 s, unknown actions refused.
- aseries with `FakeAdvertiser`: idle packet carries the train speeds; a pulse on A keeps
  B's train speed; the output clash refused; pair refused while a train runs.
- mqtt with a real Aedes on a free port and an mqtt.js client as a fake board: login
  rules, topic rules, throw resolves on `state`, timeout, offline via last will, a state
  sent on its own.
- Controller with fake drivers: not-ready refusal, stopAll with one hanging driver
  returns within about 1 s.
- Web: the field-list form for each type; device, switch and train forms; Dutch labels;
  every built-in driver label present in both languages.
- By hand: the user's part 1 config converts and still drives the A Series switches and the
  Powered Up train; an A Series box drives a train motor while a switch on the other
  output is thrown; a fake board (`npx mqtt sub/pub`) throws and reports a switch.
