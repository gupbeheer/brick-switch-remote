# Seinhuis TMS user guide

Seinhuis TMS drives your trains and throws your track switches from a web page.
A small computer runs the server. Any phone, tablet or computer on your home
network can open the page.

**Note:** Seinhuis TMS is still in development. It has not yet been tried on
real hardware. Keep your hand near the trains the first time.

The page is in English, or in Dutch when your browser is set to Dutch. This
guide uses the English names. Messages of the server are translated too, except the
ones that come from the computer itself, such as a network error.

## 1. What you need

**A computer for the server**

- A Mac, or
- a Raspberry Pi. A Pi 5 is best, a Pi 4 is fine. Use a network cable.

Both need Node 24 or newer. Check with `node --version`.

**Something that moves your trains and switches**

| Box or board | Trains | Switches | Lights | Sensors |
|---|---|---|---|---|
| Powered Up hub (88009) | yes | no | no | no |
| XP Block hub, named `JG_JMC-…`, such as the XC-5 (outputs A to F, or A to D) | yes | yes | yes | no |
| "A Series" box (outputs A to D) | yes | yes | yes | no |
| Xinlijie box, of the "新立捷" app (outputs A to D) | yes | yes | yes | no |
| MQTT board, such as an ESP32 (optional) | no | yes | yes | yes |

About the A Series boxes: at the moment, every paired box obeys the same
command. Output A on one box does the same as output A on all other boxes. So
you have four A Series outputs in total, A to D, however many boxes you own.
Xinlijie boxes work the same way, also with four outputs in total. You can use both
kinds together: they do not react to each other.

About the MQTT board: for sensors and lights, this project includes firmware for an ESP32 or ESP8266 in
[`sensor-board/`](../../sensor-board/README.md). For switches on an MQTT board there is
no firmware yet: write or find it yourself. See [MQTT boards](#mqtt-boards).

For the printed switch drive, see the
[switch drive instructions](../../switch-drive/README.md).

You can also try everything without any hardware. See
[Test mode first](#3-test-mode-first).

## 2. Installing and starting

### On a Mac

Open Terminal and type:

```sh
git clone https://github.com/gupbeheer/brick-switch-remote.git
cd brick-switch-remote/Seinhuis-TMS
npm install
npm run build:web
npm start
```

The server uses Bluetooth. If macOS asks whether Terminal may use Bluetooth,
say yes.

To stop the server, press Ctrl-C. It stops the trains first.

Next time, you only need:

```sh
cd brick-switch-remote/Seinhuis-TMS
npm start
```

### On a Raspberry Pi

You need the 64-bit version of Raspberry Pi OS.

1. Download the project:
   ```sh
   git clone https://github.com/gupbeheer/brick-switch-remote.git ~/seinhuis-tms
   ```
2. Install it:
   ```sh
   sudo bash ~/seinhuis-tms/Seinhuis-TMS/server/deploy/install-pi.sh
   ```
   This installs Node 24, builds the page, switches Bluetooth on and starts the server.
   Do not use `npm install` on the Pi: it fails there.

The server now starts when the Pi starts. To read its messages:

```sh
journalctl -u seinhuis-tms -f
```

To restart it: `sudo systemctl restart seinhuis-tms`.

To update to the newest version, first stop the trains, then:

```sh
git -C ~/seinhuis-tms pull
sudo bash ~/seinhuis-tms/Seinhuis-TMS/server/deploy/install-pi.sh
```

The Pi can search for hubs and send over Bluetooth, but this has not been tried with real
trains and switches yet. If it does not work, see
[Bluetooth on Linux](../CLAUDE.md#bluetooth-on-linux) for two other ways.

### Settings for the server

You can change these with environment variables. Most people need none.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | Port of the web page |
| `DATA_DIR` | `Seinhuis-TMS/server/data` | Where your settings and track are kept |
| `MQTT_PORT` | `1883` | Port for MQTT boards |
| `MQTT_URL` | not set | Use your own MQTT broker instead of the built-in one |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | not set | Login for your own broker |

Example on a Mac: `PORT=9000 npm start`. On a Pi, run
`sudo systemctl edit seinhuis-tms`, add a line `[Service]` and under it a line such as
`Environment=PORT=9000`, then restart the server.

Your settings are in two files in the data folder: `config.json` and
`layout.json`. Copy them to make a backup. If you copy them from a Mac to a Pi, or back,
pick your Powered Up hubs again in Settings: the two computers name them differently.

### Opening the page

When the server starts, it prints its addresses, such as:

```
Seinhuis TMS on:
  http://localhost:8080
  http://your-computer.local:8080
  http://192.168.1.20:8080
```

On the same computer, use `localhost`. On a phone or tablet on the same network,
use the address with `.local` or the number (IP address). Other names, such as
`pi.lan` from your router, do not work.

The top of the page has a red **Emergency stop** button. The button with three lines
(**Menu**) lets you choose between two pages, **Drive** and **Settings**. Below that
the page shows **Connected** when all is well.

**Settings** has a list on the left: **Hardware**, **Layout** (with **Drawing**,
**Switches**, **Lights**, **Signals** and **Sensors**), **Trains** and
**System**. Choose a row and it is shown on the right. Each device, switch,
light, signal, sensor and train has its own row. The list starts
folded; the small arrow before a row shows the rows under it, or folds them away.
What you typed stays when you choose another row, as long as you stay on
**Settings**. On a narrow screen, such as a phone, you see the list or the chosen row; **← Back** returns to the list.

### The PIN

By default anyone on your network can use the page. To add a PIN:

1. Go to **Settings** > **System** > **PIN**.
2. Type 4 to 8 digits and press **Save**.

Other browsers now have to type the PIN once and press **Unlock**. **Remove
PIN** takes it away again. The emergency stop works without the PIN.

Forgot the PIN? Stop the server. Open `config.json` in the data folder. Change
the `"pin"` line to `"pin": null` and start the server again.

## 3. Test mode first

Test mode runs the server with pretend hardware. No Bluetooth is used and no
MQTT broker is started. You can draw a track, add switches, signals, sensors and plans,
and watch the trains drive, before you build anything.

```sh
cd brick-switch-remote/Seinhuis-TMS
npm run build:web     # only needed once, and after an update
npm run simulate
```

A yellow bar says **Test mode: no hardware is used**.

- Test mode has its own data, in the `simulation` folder inside the data folder.
  Your real settings and track are not read or changed.
- It has its own PIN.
- It uses the same port as the real server. To run both at once, use another
  port: `PORT=8081 npm run simulate`.
- The only driver is **Simulated**. Every device is always online and every
  command works at once. Manual switches still ask you to throw them.

### Try your layout

1. **Settings** > **Hardware** > **Simulated** > **New device**. Type a name
   and press **Add**.
2. Add your switches, trains, lights and signals (section 4 and 6).
3. **Settings** > **Layout** > **Drawing**: draw the track (section 5) and press **Save**.
4. Estimate the times (below).
5. Place a train, make a plan and press **Start** (sections 7 and 8).

### Speed-up

The yellow bar has the buttons **1×**, **2×**, **5×** and **10×**. They make
time run faster, so you do not have to wait for a slow train.

### Estimating times

A plan needs to know how long a train takes through each block. In test mode you
can work this out from the drawing.

1. In **Settings** > **Trains**, choose your train. Under it is a box called
   **Estimate for** and the train's name.
2. Fill in **Cells per second at 100%**. This is how many grid squares the train
   passes per second at full speed. The default is 2.
3. Press **Estimate times from the drawing**. The box says how many times were
   estimated.

If you change the class speeds, press **Save** first. Estimate again after you
change the track or the speeds. Times you measured yourself are kept.

### What test mode cannot tell you

It does not know real distances, the length of your train, whether a train fits
in a block, or radio problems.

### Moving to the real setup

Test mode data is separate. Set up the real server with your real devices. There
is no button to copy a layout. You can copy `layout.json` from the `simulation`
folder to the data folder while the server is stopped. This replaces your real
track, so make a backup first. Then link the switches, lamps and signals again
in the editor. Do not copy `config.json`: the real server does not know the
Simulated driver.

## 4. Adding devices and trains

Everything is on **Settings**.

A **device** is a real box, hub or board. A **train**, **switch**, **light** or
**sensor** is something connected to a device. So add the device first.

### Powered Up hub (for a train)

1. Switch the hub on.
2. Under **Hardware** > **Powered Up**, press **Scan for hubs**. The names of
   the hubs it finds are shown after **Found:**.
3. Choose **New device** under **Powered Up**. Type a name, choose the **Hub**
   and press **Add**.
4. Press **Connect** on the new device. It shows **Connected** and the battery
   level.

From then on, the hub connects by itself when a scan finds it. A scan goes on until
the server stops, so a hub you switch on later, or one that was lost, connects too.
Its trains stay stopped. After a restart of the server, press **Scan for hubs** again.
A scan pauses for a moment while a switch is thrown, so that the switch gets its full push.

A hub that is not connected switches itself off after a while. Switch it on again.

### XP Block hub (JG_JMC)

This is for hubs of the XP Block app whose Bluetooth name starts with `JG_JMC`,
such as the XC-5.

1. Switch the hub on and close the XP Block app.
2. Under **Hardware** > **XP Block hub (JG_JMC)**, press **Scan for hubs**. The
   scan lasts a minute. The hubs it finds are shown after **Found:**.
3. Choose **New device** under **XP Block hub (JG_JMC)**. Type a name, choose the
   **Hub** and the **Number of outputs** (6 or 4), and press **Add**.
4. Press **Connect** on the new device. It shows **Connected** and the battery
   level.

Outputs A and B share one speed, and so do C and D. E and F each have their own.
So put trains on E and F first; a train on A to D needs a pair of its own. Two
switches can share a pair. If the speed does not change or E and F do nothing,
check the **Number of outputs**.

**The motors keep running when the connection drops**, for example when the
server loses power. If the server still runs, it looks for the hub for two
minutes and stops it. Otherwise, switch the hub off by hand.

After a restart of the server, scan and connect again.

### A Series box

1. Choose **Hardware** > **A Series box** > **New device**, type a name and
   press **Add**.
2. Switch the box on. Close the Power Box app on your phone.
3. Press **Pair** on the device. It takes a few seconds and then shows
   **Paired**.

Pair again after every restart of the server. The box only listens, so the
server cannot tell if it is off. If nothing moves, switch the box on and press
**Pair again**. Stop A Series trains before pairing.

### Xinlijie box

This is the box that comes with the "新立捷" app. Choose driver **Xinlijie box**
and follow the steps for the A Series box, but close the 新立捷 app instead. Stop
Xinlijie trains before pairing.

If you pair both an A Series and a Xinlijie box, the server sends to them in
turns. This works, but with trains on both kinds a motor may stutter now and then.

### MQTT boards

1. Under **Hardware** > **MQTT board**, type a **Board password** of 8 to 64
   characters and press **Save**.
2. Choose **New device** under **MQTT board**. Fill in:

| Field | Meaning |
|---|---|
| **Board name** | The name your board logs in with. Small letters, digits and `-`, up to 32. |
| **Answer time** | How long to wait for the board to confirm a switch. Default 2000 ms. |

The board connects to the server on port 1883. Its user name is the board name
and its password is the board password. It shows **Online** when connected.

For firmware writers, with `<board>` the board name and `<n>` the switch,
light or sensor number:

| Topic | Payload | Sent by | Retained |
|---|---|---|---|
| `seinhuis/<board>/switch/<n>/set` | `straight` or `turn` | server | no |
| `seinhuis/<board>/switch/<n>/state` | `straight`, `turn` or `unknown` | board | yes |
| `seinhuis/<board>/light/<n>/set` | `on` or `off` | server | no |
| `seinhuis/<board>/light/<n>/state` | `on` or `off`, once it is switched | board | yes |
| `seinhuis/<board>/sensor/<n>/hit` | `hit` | board | no |
| `seinhuis/<board>/status` | `online`, or `offline` as last will | board | yes |

Send `hit` once when a train passes: when the magnet passes a hall sensor, or
when the beam of a light gate breaks. Send it with QoS 0 and not retained.

Start with all lights off, and subscribe to `light/+/set` before you send `online`: the server
answers that with every light it has set before. Switch the lights off when the server is gone.

### Switches

Choose **Layout** > **Switches** > **New switch**. Type a name, choose the **Device**,
fill in the fields and press **Add**.

| Device | Field | Meaning |
|---|---|---|
| XP Block | **Output** | A to F (or A to D) |
| XP Block | **Power**, **Run time**, **Straight is forward** | As for Xinlijie |
| A Series | **Output** | A, B, C or D |
| A Series | **Power** | Motor power, default 60% |
| A Series | **Run time** | Length of the pulse, default 50 ms |
| A Series | **Straight is forward** | Untick if the switch goes the wrong way |
| Xinlijie | **Output** | A, B, C or D |
| Xinlijie | **Power**, **Straight is forward** | As for the A Series |
| Xinlijie | **Run time** | Length of the pulse, default 100 ms |
| MQTT | **Switch number** | 0 to 31, as your board numbers it |

If an A Series or Xinlijie switch does not snap over, raise the power in steps of 10%
first. Then raise the run time in steps of 20 ms.

**Test straight** and **Test turn** below a saved switch throw it with its saved
settings, also if it is already in that position. Use them to try the settings, or
when the switch is not where the page says it is. Look at the switch first: pushing
towards the side it is already on can break a gear.

### Trains

Choose **Trains** > **New train**. Type a name, choose the **Device** and fill in the fields.

| Device | Field | Meaning |
|---|---|---|
| Powered Up | **Port** | A or B, where the motor is plugged in |
| XP Block | **Output** | A to F (or A to D) |
| XP Block | **Reverse** | Tick if the train drives the wrong way |
| A Series | **Output** | A, B, C or D |
| A Series | **Reverse** | Tick if the train drives the wrong way |
| Xinlijie | **Output** | A, B, C or D |
| Xinlijie | **Reverse** | Tick if the train drives the wrong way |

Each train also has **Class speeds (%)**: **Fast** 80, **Normal** 60, **Slow**
40 and **Crawl** 25. Plans use these speeds. Each block of your track has one of
these four classes.

An output can do only one job. An A Series or Xinlijie output cannot serve two trains, a
train and a switch, or a light and anything else. The server refuses to save it.
Two switches on the same output are allowed, but they will move together.

To change something, edit it and press **Save**. **Delete** removes it.

## 5. Drawing the track

Go to **Settings** > **Layout** > **Drawing**. On a wide screen, **Hide list**
gives the drawing the full width; **Show list** brings the list back. The drawing is a schematic, not to scale. It
only has to show how the track is connected.

Nothing is saved until you press **Save**. **Undo**, **Redo** and **Discard**
work on your changes.

There are five modes: **Track**, **Blocks**, **Stop points**, **Links** and
**Trackside**.

### Track

Pick a piece, then tap a square.

- The pieces are **Straight**, **Curve**, **Switch left**, **Switch right**,
  **Manual switch left**, **Manual switch right**, **Crossing**, **Diagonal
  crossing** and **Buffer**.
- Tap the same square with the same piece again to turn it 45 degrees.
- A **Curve** is a bend of 45 degrees. A quarter turn takes two squares.
- A diagonal piece connects to the square diagonally next to it.
- **Mirror** swaps left and right on the selected switch.
- **Eraser** removes what is in a square.

Orange dots mark track ends that connect to nothing. **Open ends** counts them.
That is fine while you are still drawing.

A **manual switch** is a switch without a motor. You throw it by hand and tell
the page.

At the bottom you can set **Width** and **Height** (4 to 64 squares, default 24
by 16) and press **Apply**.

The editor has no zoom buttons; the grid scrolls. The drawing on the **Drive**
page has **−**, **+** and **Fit**.

### Blocks

A block is a piece of track that only one train may use at a time.

1. Press **Add block**.
2. Tap the squares that belong to it. Tap again to take one out.
3. Give it a **Name**, a colour and a **Speed** (**Fast**, **Normal**, **Slow**
   or **Crawl**).

Put **every** piece of track that a train drives over in a block. A route over
track without a block is refused.

Make blocks longer than your trains. The server does not know how long a train
is.

A crossing is in one block, so only one train can be on it.

### Stop points

A stop point is where a train stops, and in which direction it is going.

- Tap a square of a block to add an arrow.
- Tap it again to turn the arrow to the next direction the track allows.
- **Delete stop point** removes it.

A block can have at most two stop points. For two directions, put them on two
different squares. A plan can only drive a train into a block that has a stop
point in the direction the train is going.

### Links

This connects a drawn switch to a switch from your settings. Tap a switch
square, then choose the name. **None** removes the link. Manual switches need
no link.

Link every motor switch on a route. A train cannot pass an unlinked one.

## 6. Lights and signals

### Lights

Lights use an XP Block, A Series or Xinlijie output (or Simulated in test mode). Under **Layout** >
**Lights** > **New light**, choose a name and a **Device**. For these boxes, also choose
**Output** and **Power** (default 100%). On an MQTT board you choose the **Light number**, 0 to 31, as your board numbers it.

**Follow** decides who switches the light:

- **Manual**: you do, with a button.
- **Switch**: the light is on when that switch is **Straight**, or **Turn**.
- **Train**: the light is on when that train is **Moving**, or **Stopped**.

### Signals

A signal is one or more lights that show **Stop**, **Go** or **Caution**.

1. Under **Layout** > **Signals** > **New signal**, type a name.
2. Choose a light for one or more of **Stop**, **Go** and **Caution**. Only
   lights with **Follow** set to **Manual** that are not in another signal are
   listed. A signal with only a red light is fine.
3. Choose **Manual**, **Auto** or **Follows the route** and press **Add**.

A manual signal shows what you tap. An auto signal uses rules. A signal that follows the route goes by the
trains that come past it.

### A signal that follows the route

Put the signal in the drawing, with the **Direction** it is for (see [below](#putting-them-in-the-drawing)).
It needs no rules, and works for trains that run a plan:

| The signal shows | When |
|---|---|
| **Stop** | No train is on its way past it, or the train has passed. |
| **Go** | A train has its route and is on its way to the signal. |
| **Caution** | As **Go**, but the train goes over the turn of a switch, or it stops in the next block and the block after that is held by another train or the track ends there. |

Without a light for **Caution**, it shows **Go** instead.

The signal leaves **Stop** when the train departs, so leave some track between the stop point and the signal: with the
stop point right at the signal, you see the colour only for a moment. Trains driven by hand or being
calibrated do not change it. When a train passes is worked out from its times, corrected by the sensors.

### Signal rules

In an auto signal, press **Add rule**. Pick the **Aspect** the rule shows. Press
**Add condition** and choose:

| **Condition** | **State** |
|---|---|
| **Switch** | **Straight** or **Turn** |
| **Train** | **Moving** or **Stopped** |
| **Block** | **Reserved** or **Free** |

The server reads the rules from top to bottom. The first rule whose conditions
are all true wins. If none is true, the signal shows **Stop**. A rule without
conditions is always true.

Example: show **Go** when **Block** "Station" is **Free**.

**A signal does not stop a train.** It only shows a colour.

### A signal with LEDs on a board

For a signal with three LEDs, such as the printed [track signal](../../track-signal/README.md), on an ESP32 or
ESP8266 with the [sensor board firmware](../../sensor-board/README.md#leds-and-signals):

1. Add the board as a device (see [MQTT boards](#mqtt-boards)), if it is not there yet.
2. Add three lights on that device, for example "Exit green", "Exit yellow" and "Exit red", with the
   light numbers from the board's `config.h`. Leave **Follow** on **Manual**.
3. Add a signal. Choose the green light for **Go**, the yellow one for **Caution** and the red one for **Stop**.
4. Try it with **Manual** first: tap the signal on the **Drive** page.
5. Then choose **Follows the route** and put the signal in the drawing.

You can also use **Auto** with a rule, such as **Go** when the next block is **Free**. But a block also counts as
**Reserved** for the train that is on its way into it. So that signal goes back to **Stop** when the train gets
its route, not when it passes.

When the board loses the server, it switches its LEDs off. Once it is back, the signal shows the
right colour again.

### Putting them in the drawing

In **Settings** > **Layout** > **Drawing**, choose **Trackside**.

- **Lamp**: tap any square, then choose a light.
- **Signal**: tap a square with track, choose a signal, then choose the
  **Direction** of travel it is for.

Press **Save**. On the **Drive** page you can tap a manual lamp or a manual
signal in the drawing.

The third tool here, **Sensor**, is described in [Sensors](#9-sensors).

## 7. Placing trains and measuring times

### Using the Drive page

The drawing is at the top. Below it are the trains, lights and signals. The title,
the **Emergency stop** and the drawing stay on the screen while you scroll. The
drawing takes at most half the height of the window; **Fit** makes all of it fit in
that. In a very low window, such as a phone on its side, it scrolls along with the
page.

- Tap a switch in the drawing to throw it. If its position is unknown, the page first asks
  how it is now: choose **Now straight** or **Now turn**. This only records the position; the motor
  does not run. After a restart, all motor switches are unknown.
- A switch that is not in the drawing has two buttons. Only the one for the other
  position works. To throw a switch to the position it already has, use the test
  buttons in **Settings**, but read the warning below first.
- Tap a manual switch after you threw it by hand, so the page knows.
- Each train has a speed slider and a **Stop** button.
- **Grid** shows the lines of the grid, with the column numbers above the drawing
  and the row numbers to its left.
- **Edit plan for** a train opens its plan in **Settings**. A train without one has
  **New plan for** instead.

> **Warning: a motor that pushes a switch to where it already is, pushes against the end
> stop. A LEGO gear has already broken from that.** So look at the switch and record the
> position it really has. The test buttons in **Settings** always run the motor. A
> **plan** waits until you have recorded the position of every motor switch on its route.
>
> Keep the power and run time as low as still throws the switch.

### Placing a train

The server does not know where your trains are. You tell it. Do this again
after every restart.

1. Put the train on the track at a stop point, with its front facing the way the
   arrow points. A positive speed must drive it that way. Check with the slider.
2. Press **Place** on the train, then tap the stop point in the drawing.

**Remove** takes the train off the drawing.

A placed train keeps the switch under it from being thrown.

### Measuring times

A plan needs measured times for each train. You do this once per train, on the
real layout. In test mode you can estimate them instead (section 3).

Before you start:

- Set all switches the way you want the train to go. The train follows them.
- Keep other trains out of the way.
- In test mode, set the speed-up to **1×**. At 10× your times come out ten times
  too long.

Then:

1. **Place** the train at a stop point.
2. Press **Calibrate**. The train starts to drive.
3. Press **Passing** at the moment the front of the train enters the next block.
   Do this at every block border.
4. Press **At stop point** at the moment the train passes a stop point in its
   direction. It keeps driving. This does not work in the block you started in,
   until you have left it and come back.
   On a keyboard, press **1** for **Passing** and **2** for **At stop point**. The
   mouse can be anywhere. The keys are off while two trains calibrate at once.
5. Drive more than one full round, so the starting block gets measured too.
6. Press **Stop**. The times are saved and the train is taken off the drawing.

The **Emergency stop** also ends the run, but saves nothing.

For a good result:

- Measure every way a plan will drive: both sides of each switch, and both
  directions if you use both.
- Calibrate once from every stop point where you will place a train before
  starting a plan. The time to drive out of that block is only measured then.

The run also ends by itself at the end of the track, or when the next block
belongs to another train.

If you change the class speeds, the train shows **Recalibrate**. The old times
still work, but are less exact.

### Adjusting times by hand

If a train stops just before or after the right place, open **Adjust times** on
its card on the Drive page. The grid with its numbers shows while the times are
open. A time names its squares by column and row: `2, 1` is column 2, row 1.
Tap a time to light up the squares it is about; the page scrolls to the drawing if
they are out of view. Tap it again to turn them off.

The list has the train's times, by block:

- **Up to the stop point**: longer makes the train stop further on, shorter makes
  it stop earlier. This is usually the only one you need.
- **From the stop point out** and **whole block**: these also move where the train
  stops, and when the server thinks it enters the next block.

Each press on **+** or **−** changes a time by 0.05 seconds. You can do this while
a plan runs; it counts from the next departure. A train that stops a little earlier
on every round needs a slightly longer time. Measuring again replaces your changes.

Timings drift as batteries run down. Calibrate again if trains stop in the wrong
place.

## 8. Plans

A plan is a list of steps for one train.

### Making a plan

1. In **Settings** > **Trains**, choose your train. Under it, press **New plan
   for** and the train's name.
2. Press **Add step** and choose the **Action**:
   - **Drive to**: choose a **Block**. The train drives to a stop point there.
   - **Wait**: give the **Seconds** (1 to 3600).
   - **Reverse**: the train turns its direction of travel while standing still.
3. Use **Move up**, **Move down** and **Remove** to order the steps.
4. Tick **Repeat** to start again after the last step.
5. Press **Save**.

A plan needs at least one **Drive to** or **Wait** step.

A train never turns around by itself. Use **Reverse** for that.

### Safety margin

Under **System** > **Safety margin** you set how long a block stays taken after a train has
left it: 0 to 10 seconds, default 2. Raise it if your trains are long or your
times are rough.

The server works out where trains are from the measured times.
[Sensors](#9-sensors) can correct this, but only at the places where they are. A
block can be freed too early. Watch your trains.

### Running a plan

Go to **Drive**. Place the train, then press **Start**. The page shows the
current step, such as "Step 1: drive to Station". Open **Plan** on the train's card
to see all steps, with the current one in bold.

| Button | What happens |
|---|---|
| **Pause** | The current step finishes, then the plan holds. |
| **Resume** | The plan goes on with the next step. |
| **Stop** | The train brakes and the plan ends. A train that was moving is taken off the drawing, so place it again. |

While a plan runs, the speed slider is locked.

The drawing shows the train moving along the track. This is an estimate from the
block times; a sensor corrects it, so the train can jump a little there. When you
drive with the slider, the train in the drawing stays where you placed it.

Before a train leaves, the server takes all blocks of its route and sets the
switches. While it holds them, you cannot throw those switches.

If a route goes over a manual switch in the wrong or unknown position, the page
says **Throw the marked switch to straight by hand** (or turn). Throw the marked
switch, then press **Done**.

### Emergency stop

Press the red **Emergency stop** button, or the space bar. All trains stop and
all plans end. It works from every browser, also before you type the PIN.

- Trains that were moving must be placed again.
- Manual signals show **Stop**. Auto signals follow their rules.
- Lights stay as they are.

If the page says **Not connected: the emergency stop cannot be sent**, take the
train off the track or cut its power.

Closing the browser does **not** stop the trains.

### Waiting texts

A waiting train shows why.

| Text | Meaning | What to do |
|---|---|---|
| waiting for Station (Blue) | Another train holds a block on the route. | Wait. It goes on by itself. |
| waiting for Points 1 (Blue) | Another train holds a switch on the route. | Wait. |
| waiting for the position of Points 1 | The server does not know how this switch is, such as after a restart. | Look at the switch and record its position: tap it in the drawing. The train then goes on by itself. |
| Red and Blue are waiting for each other | The trains block each other. Nobody can go. | See below. |

**When trains are waiting for each other**

The server will not solve this. You have to move one train out of the way.

1. Press **Stop** on one of the trains. It stays where it is, and still holds its
   block.
2. Press **Remove** on that train. Its block is now free, and the other train
   can leave.
3. Move the removed train by hand to a free block, or wait until the other train
   has gone. **Place** it again and press **Start**. The plan starts at step 1.

To prevent it, give trains a place to pass, and add **Wait** steps.

## 9. Sensors

A sensor tells the server that a train passes a certain point. This can be a
hall sensor (with a magnet under the train) or a light gate, on an MQTT board.
Sensors are optional. They do not tell which train passed: the server knows that
from its plans.

Sensors correct the times, they do not replace them. A train still needs its
measured (or estimated) times, and it still brakes and stops on time, not on a
sensor.

For hall sensors on an ESP32, the parts, wiring and firmware are in
[`sensor-board/`](../../sensor-board/README.md).

### Adding and drawing sensors

1. Choose **Settings** > **Layout** > **Sensors** > **New sensor**. Type a name,
   choose the **Device**, fill in the fields and press **Add**.
2. Go to **Settings** > **Layout** > **Drawing**, choose **Trackside** and then
   **Sensor**.
3. Tap a square with straight or curved track that is in a block. Then choose
   the sensor. Press **Save**.

| Device | Field | Meaning |
|---|---|---|
| all | **Ignore repeats within** | Hits closer together than this count as one. Default 2000 ms. |
| MQTT board | **Sensor number** | 0 to 31, as your board numbers it |
| Simulated | **Broken** | The sensor sends nothing, to try out a lost train |

One square can have one sensor, and a sensor can be on one square only. A sensor
cannot be on a switch, crossing or buffer. To remove one from the drawing, tap
its square and then tap it again.

A sensor shows as a small orange dot in the corner of its square. On the
**Drive** page it flashes when the sensor reports a hit.

### What happens while a train drives

While a train runs a plan, the server knows when it should pass each sensor on
its way. When the sensor reports it a bit earlier or later, the server moves the
rest of the drive by that difference. So the train brakes and stops more
exactly. A sensor at or beyond the stop point is not waited for.

A train that reaches its stop while a sensor just before it has not seen it yet
waits there, holding its blocks. When any sensor in that block (for example one
on the stop point) then sees it, the train counts as arrived; the sensor that
missed it is let go.

You may save the track while trains drive. Each driving train then works out its
sensors again: a sensor you removed or moved is no longer waited for, and a
sensor you drew ahead of the train is expected as usual.

The train may be early or late by 1.5 seconds, or by a quarter of the time since
the last sensor (or since it left) when that is more.

Hits are ignored while a train calibrates or while you drive a train with the
speed slider. So are hits in a block where a train stands.

### Lost trains

When a train should have passed a sensor and the sensor saw nothing, the server
stops that train. Its card shows **Red did not pass sensor Bridge**, with your
own names. The server no longer knows where the train is. So it keeps every
block the train held, and the drawing shows the train in each of them, marked
**(lost)**. Its plan pauses. Other trains go on, but wait for those blocks.

Find the train and see why it was not seen. Did it stop or derail? Is the magnet
still there? Is the sensor working? Then choose one:

- **Place**: put the train on a stop point in one of the blocks it still holds,
  press **Place** and tap that stop point. The other blocks are released. Press
  **Resume** and the plan does the current step again from there. If you placed
  it in the block it was driving to, that step is done and the plan goes on with
  the next one.
- **Remove**: take the train off the track first. The page asks **Release the
  blocks of Red? Make sure it is off the track.** The blocks are released and
  the plan ends.
- **Stop**: ends the plan only. The blocks stay held until you use **Place** or
  **Remove**.

### A hit that nobody expects

When a sensor sees a train and no plan explains it, **every train is stopped**,
just as with the emergency stop. The page shows **Sensor Bridge saw a train no
plan expects. Every train is stopped.** This happens for example when you push
a train by hand over a sensor in a block where no train is placed, or when a
train is far too early. It also happens when no plan is running.

### Suggested times

When a train passes two sensors in a row during one drive, the server compares
the time between them with your times. When they differ by more than 15%, the
train's card shows, for example, **Red ran 20% slower than its times between
Bridge and Station**.

- **Adjust times** changes the times of the blocks from the first sensor to the
  second to match what was measured, and saves them.
- **Dismiss** leaves your times as they are.

The suggestion is also dropped when you save the track, calibrate the train or
estimate its times.

### Trying sensors in test mode

In [test mode](#3-test-mode-first) the sensors are pretend ones. Add them with a
**Simulated** device, draw them, estimate the times and start a plan.

- **Speed error.** Under **Settings** > **Trains**, each train has
  **Speed error in test mode (%)**, from -50 to 50 in steps of 5. Positive means
  slower. Press **Apply**. From its next departure the train's sensor hits come
  late or early, as if it really ran that much slower or faster. At 20 you
  should see the drive being corrected and a suggestion after two sensors.
  The speed error is the train's true speed: after **Adjust times** the train
  runs closer to its new times, and the heading shows what is left, for example
  **Runs on its times**. Pressing **Apply** sets the error afresh.
- **Broken sensor.** Tick **Broken** on a sensor and press **Save**. The next
  train that should pass it gets lost, and you can try **Place** and
  **Remove**.

The speed error is forgotten when the server restarts.

## 10. Home Assistant

Other programs on your network can throw switches and stop everything over HTTP. This
chapter shows how to do that from [Home Assistant](https://www.home-assistant.io/).

### The API

| Request | What it does |
|---|---|
| `GET /api/switches` | Lists the motor switches: `id`, `name`, `position` (`straight`, `turn` or `null` when unknown), `busy` and `ready` |
| `GET /api/switches/<id>` | The same for one switch |
| `POST /api/switches/<id>` with `{"position": "turn"}` or `{"position": "straight"}` | Throws the switch and answers once that is done |
| `POST /api/stop` | The emergency stop |

With a PIN set, send it along as the header `Authorization: Bearer 1234`. The emergency
stop needs no PIN. After 10 wrong PINs the API refuses every PIN for a minute; the page
still works.

When something is refused, the answer has the reason, such as
`{"error": "Yard is on the route of Red"}`:

| Status | Meaning |
|---|---|
| 400 | The position is not `straight` or `turn` |
| 401, 429 | The PIN is missing or wrong, or there were too many wrong ones |
| 403 | The address is not the IP address or the `.local` name of the server |
| 404 | There is no such switch |
| 409 | The switch cannot be thrown now: a train is on it or has reserved it, its box is not ready, it is already being thrown, or its position is unknown |

**After a restart** the server does not know how the switches are, and the API refuses to
throw them: pushing a switch to where it already is can break a gear. First tell the
server on the **Drive** page. A switch that is already in the asked position
is left alone, and the answer is a success.

### Setting up Home Assistant

1. Find the ids of your switches. Use the IP address of your server; leave out the `-H`
   part if you have no PIN:

   ```sh
   curl -H 'Authorization: Bearer 1234' http://192.168.1.20:8080/api/switches
   ```

2. Add this to `configuration.yaml`, with your own address, and one `platform: rest`
   part per switch. Merge it with any `switch:`, `rest_command:` or `template:` you
   already have. Leave out `Authorization` if you have no PIN.

   ```yaml
   switch:
     - platform: rest
       name: Yard switch
       unique_id: seinhuis_yard
       resource: http://192.168.1.20:8080/api/switches/PUT-THE-ID-HERE
       body_on: '{"position": "turn"}'
       body_off: '{"position": "straight"}'
       is_on_template: "{{ {'turn': true, 'straight': false}.get(value_json.position) }}"
       headers:
         Content-Type: application/json
         Authorization: !secret seinhuis_pin
       scan_interval: 10

   rest_command:
     seinhuis_stop:
       url: http://192.168.1.20:8080/api/stop
       method: post

   template:
     - button:
         - name: Trains emergency stop
           unique_id: seinhuis_stop
           icon: mdi:alert-octagon
           press:
             - action: rest_command.seinhuis_stop
   ```

3. With a PIN, add it to `secrets.yaml`: `seinhuis_pin: "Bearer 1234"`.
4. Restart Home Assistant.

On is turn and off is straight. Home Assistant asks for the position every 10 seconds,
so a switch thrown on the page shows a little later there. An unknown position shows
as unknown. If a switch does not appear at all, check the address, the id and the PIN:
Home Assistant leaves out a switch whose first request is refused.

Do not rely on Home Assistant alone for the emergency stop: keep the page open when
trains run.

## 11. Troubleshooting

Errors appear as red bars under the **Emergency stop**, over the page, so you see
them wherever you have scrolled to. A lost connection shows there too, until it is
back. Press **Dismiss** to close an error. Some start with "Error:".

Positions like `4, 2` in messages name a square: cells are counted from 1, left to
right and top to bottom, as in the editor. `1, 1` is the top left square.

### The page

| Message or problem | What to do |
|---|---|
| The page does not open | Is the server running? Is your phone on the same network? Did you run `npm run build:web`? |
| **Connection lost. Reconnecting…** right from the start | Open the page with `.local` or the IP address, not another name. |
| **Connection lost. Reconnecting…** later | Check that the server still runs. |
| **The server has stopped.** | Someone stopped the server, or it ran into an error. Start it again; the page connects by itself. |
| wrong PIN | Try again. |
| too many wrong PINs, try again later | Wait a minute. |
| PIN required | Type the PIN. |

### Devices

| Message | What to do |
|---|---|
| *name* is not ready | Connect the hub, pair the box, or check that the board is online. |
| hub disconnected: *name* | All trains were stopped. Check the hub's battery and switch it on. A Powered Up hub connects by itself if you scanned before; otherwise scan and connect again. |
| could not connect hub *name*: … | The scan found the hub, but connecting failed. It is tried again when the scan finds the hub again. If not, switch the hub off and on. |
| *device*: outputs A and B share one speed, so… | Move one of them to another pair, to E or F, or to another device. |
| box not paired | Press **Pair** on the box. |
| stop the A Series (or Xinlijie) trains first | Stop them, then pair. |
| *switch* or *light* did not answer | The MQTT board did not confirm in time. For a light, check that its number is in the board's `config.h`. Check the board, or raise **Answer time**. |
| A Series output A is used by a train and a switch (or similar) | Give one of them another output, or use another kind of device. |
| device still has trains, switches, lights or sensors | Delete or move those first. |

### Plans and calibration

| Message | What to do |
|---|---|
| *train*: calibrate *block* | A time is missing for this block, in this direction. Calibrate (or estimate in test mode). |
| *train*: no route to *block* | Check the drawing: gaps, links, and the direction of the train. |
| *train*: *block* has no stop point in this direction | Add a stop point there, or use a **Reverse** step. |
| *train*: track at 4, 2 is in no block | Add that square to a block. |
| *train*: switch at 4, 2 has no motor linked | Link it under **Links**, or draw a manual switch. |
| *train*: switch at 4, 2 has no known position | Record its position in the drawing before calibrating. |
| *train*: track ends at 4, 2 | The track stops there. Fix the drawing if that is wrong. |
| *train*: route needs switch at 4, 2 both ways | The route passes this switch twice. Split the drive into two **Drive to** steps, with a block in between. |
| cannot turn round at 4, 2 | **Reverse** is not possible on this square, for example on a buffer. Change where the train stops. |
| *block* is reserved by *train* | Another train holds that block. Move or remove it. |
| 4, 2 is on the route of *train* | That train needs the switch at 4, 2. Wait, or stop its plan. |
| *switch* is on the route of *train* | The same, shown with the switch name. |
| 4, 2 is under *train* | The train stands on that switch. Move or remove the train. |
| *train* runs a plan | Stop the plan before using the slider. |
| stop the plan first | Stop the plan before you change it. |
| *train* is not placed | Place it. |
| *train*: removed from the drawing by a layout change | Place it again. |
| *train*: plan stopped by a layout change | Start the plan again. |
| *train* did not pass sensor *name* | See [Lost trains](#lost-trains). |
| *block* is not held by *train* | Place a lost train in one of the blocks it still holds. |
| Sensor *name* saw a train no plan expects. Every train is stopped. | See [A hit that nobody expects](#a-hit-that-nobody-expects). Place the trains that were moving again. |
| Sensor *name* is not on the track drawing | Draw it under **Trackside** > **Sensor**, or delete it. |

### Saving

| Message | What to do |
|---|---|
| block Station is used by plan Red, signal S1 | A plan or signal still uses a block you deleted. Change or delete those first. Then save the track again. |
| the layout was changed elsewhere | Someone else saved the track. Press **Load the saved layout**. Your unsaved changes are lost. |
| switch is used in the track layout | Remove the link under **Links** and save the track first. |
| light is used in the track layout / signal is used in the track layout | Remove it from the drawing and save first. |
| light *name* follows this | Change that light's **Follow** first. |
| signal *name* uses this | Change or delete that signal first. |
| Unlink or relink the missing switches first | A linked switch was deleted. Fix it under **Links**. |
| Remove or replace the missing lamps, signals and sensors first | Fix them under **Trackside**. |
| sensor is used in the track layout | Remove it from the drawing and save first. |
| sensor *name* at 4, 2 is not on plain track in a block | Move it to straight or curved track in a block. |
| board b1 sensor 3 is used twice | Give one sensor another **Sensor number**. |
| Unusable layout, moved to ... (or a similar message about the config) | The file was damaged. The server kept a copy with `.bak` in the name. Restore your backup. |

### Other

| Message | What to do |
|---|---|
| only in test mode | Speed-up, estimating and the speed error work only with `npm run simulate`. Reload the page. |

## Trademarks

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse this project. Mould King and Power Box are named only to describe
compatibility; this project is not affiliated with them.
