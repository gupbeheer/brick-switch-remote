# Seinhuis TMS user guide

Seinhuis TMS drives your trains and throws your track switches from a web page.
A small computer runs the server. Any phone, tablet or computer on your home
network can open the page.

**Note:** Seinhuis TMS is still in development. It has not yet been tried on
real hardware. Keep your hand near the trains the first time.

The page is in English, or in Dutch when your browser is set to Dutch. This
guide uses the English names.

## 1. What you need

**A computer for the server**

- A Mac, or
- a Raspberry Pi. A Pi 5 is best, a Pi 4 is fine. Use a network cable.

Both need Node 24 or newer. Check with `node --version`.

**Something that moves your trains and switches**

| Box or board | Trains | Switches | Lights |
|---|---|---|---|
| Powered Up hub (88009) | yes | no | no |
| "A Series" box (outputs A and B) | yes | yes | yes |
| MQTT board, such as an ESP32 (optional) | no | yes | no |

About the A Series boxes: at the moment, every paired box obeys the same
command. Output A on one box does the same as output A on all other boxes. So
you have two A Series outputs in total, A and B, however many boxes you own.

About the MQTT board: this project does not include firmware for it. You have
to write or find that yourself. See [MQTT boards](#mqtt-boards).

For the printed switch drive, see the
[switch drive instructions](../../switch-drive/README.md).

You can also try everything without any hardware. See
[Test mode first](#3-test-mode-first).

## 2. Installing and starting

### On a Mac

Open Terminal and type:

```sh
git clone https://github.com/gupbeheer/brick-switch-remote.git
cd brick-switch-remote/controller
npm install
npm run build:web
npm start
```

The server uses Bluetooth. If macOS asks whether Terminal may use Bluetooth,
say yes.

To stop the server, press Ctrl-C. It stops the trains first.

Next time, you only need:

```sh
cd brick-switch-remote/controller
npm start
```

### On a Raspberry Pi

The Pi service file expects the user `pi` and the folder
`/home/pi/seinhuis-tms`. Edit the file if yours are different.

1. Install Node 24 so that it is at `/usr/bin/node`. The NodeSource package does
   this. `nvm` does not.
2. Download the project:
   ```sh
   git clone https://github.com/gupbeheer/brick-switch-remote.git /home/pi/seinhuis-tms
   ```
3. Install and build:
   ```sh
   cd /home/pi/seinhuis-tms/controller && npm install && npm run build:web
   ```
4. Install the service:
   ```sh
   sudo cp server/deploy/seinhuis-tms.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now seinhuis-tms
   ```

The server now starts when the Pi starts. To read its messages:

```sh
journalctl -u seinhuis-tms -f
```

To restart it: `sudo systemctl restart seinhuis-tms`.

Bluetooth on the Pi has not been tested yet. If it does not work, see
[Bluetooth on Linux](../CLAUDE.md#bluetooth-on-linux) for two other ways.

### Settings for the server

You can change these with environment variables. Most people need none.

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `8080` | Port of the web page |
| `DATA_DIR` | `controller/server/data` | Where your settings and track are kept |
| `MQTT_PORT` | `1883` | Port for MQTT boards |
| `MQTT_URL` | not set | Use your own MQTT broker instead of the built-in one |
| `MQTT_USERNAME`, `MQTT_PASSWORD` | not set | Login for your own broker |

Example on a Mac: `PORT=9000 npm start`. On a Pi, add an `Environment=` line to
the service file.

Your settings are in two files in the data folder: `config.json` and
`layout.json`. Copy them to make a backup.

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

The top of the page shows **Connected** when all is well. It has two pages,
**Drive** and **Settings**, and a red **Emergency stop** button.

### The PIN

By default anyone on your network can use the page. To add a PIN:

1. Go to **Settings** > **General** and scroll to **PIN**.
2. Type 4 to 8 digits and press **Save**.

Other browsers now have to type the PIN once and press **Unlock**. **Remove
PIN** takes it away again. The emergency stop works without the PIN.

Forgot the PIN? Stop the server. Open `config.json` in the data folder. Change
the `"pin"` line to `"pin": null` and start the server again.

## 3. Test mode first

Test mode runs the server with pretend hardware. No Bluetooth is used and no
MQTT broker is started. You can draw a track, add switches, signals and plans,
and watch the trains drive, before you build anything.

```sh
cd brick-switch-remote/controller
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

1. **Settings** > **General** > **Add device**. Choose driver **Simulated**,
   type a name and press **Add**.
2. Add your switches, trains, lights and signals (section 4 and 6).
3. **Settings** > **Track**: draw the track (section 5) and press **Save**.
4. Estimate the times (below).
5. Place a train, make a plan and press **Start** (sections 7 and 8).

### Speed-up

The yellow bar has the buttons **1×**, **2×**, **5×** and **10×**. They make
time run faster, so you do not have to wait for a slow train.

### Estimating times

A plan needs to know how long a train takes through each block. In test mode you
can work this out from the drawing.

1. In **Settings** > **General**, find your train under **Trains**. Under it is
   a box called **Estimate for** and the train's name.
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

Everything is on **Settings** > **General**.

A **device** is a real box, hub or board. A **train**, **switch** or **light**
is something connected to a device. So add the device first.

### Powered Up hub (for a train)

1. Switch the hub on.
2. Under **Devices** > **Powered Up**, press **Scan for hubs**. The names of
   the hubs it finds are shown after **Found:**.
3. Under **Add device**, choose driver **Powered Up**. Type a name, choose the
   **Hub** and press **Add**.
4. Press **Connect** on the new device. It shows **Connected** and the battery
   level.

After a restart of the server, scan and connect again.

### A Series box

1. Under **Add device**, choose driver **A Series box**, type a name and press
   **Add**.
2. Switch the box on. Close the Power Box app on your phone.
3. Press **Pair** on the device. It takes a few seconds and then shows
   **Paired**.

Pair again after every restart of the server. The box only listens, so the
server cannot tell if it is off. If nothing moves, switch the box on and press
**Pair again**. Stop A Series trains before pairing.

### MQTT boards

1. Under **Driver settings** > **MQTT board**, type a **Board password** of 8 to
   64 characters and press **Save**.
2. Under **Add device**, choose driver **MQTT board**. Fill in:

| Field | Meaning |
|---|---|
| **Board name** | The name your board logs in with. Small letters, digits and `-`, up to 32. |
| **Answer time** | How long to wait for the board to confirm a switch. Default 2000 ms. |

The board connects to the server on port 1883. Its user name is the board name
and its password is the board password. It shows **Online** when connected.

For firmware writers, with `<board>` the board name and `<n>` the switch number:

| Topic | Payload | Sent by | Retained |
|---|---|---|---|
| `seinhuis/<board>/switch/<n>/set` | `straight` or `turn` | server | no |
| `seinhuis/<board>/switch/<n>/state` | `straight`, `turn` or `unknown` | board | yes |
| `seinhuis/<board>/status` | `online`, or `offline` as last will | board | yes |

### Switches

Scroll to **Switches**. In **New switch**, type a name, choose the **Device**,
fill in the fields and press **Add**.

| Device | Field | Meaning |
|---|---|---|
| A Series | **Output** | A or B |
| A Series | **Power** | Motor power, default 60% |
| A Series | **Run time** | Length of the pulse, default 50 ms |
| A Series | **Straight is forward** | Untick if the switch goes the wrong way |
| MQTT | **Switch number** | 0 to 31, as your board numbers it |

If an A Series switch does not snap over, raise the power in steps of 10%
first. Then raise the run time in steps of 20 ms.

### Trains

In **New train**, type a name, choose the **Device** and fill in the fields.

| Device | Field | Meaning |
|---|---|---|
| Powered Up | **Port** | A or B, where the motor is plugged in |
| A Series | **Output** | A or B |
| A Series | **Reverse** | Tick if the train drives the wrong way |

Each train also has **Class speeds (%)**: **Fast** 80, **Normal** 60, **Slow**
40 and **Crawl** 25. Plans use these speeds. Each block of your track has one of
these four classes.

An output can do only one job. An A Series output cannot serve two trains, a
train and a switch, or a light and anything else. The server refuses to save it.
Two switches on the same output are allowed, but they will move together.

To change something, edit it and press **Save**. **Delete** removes it.

## 5. Drawing the track

Go to **Settings** > **Track**. The drawing is a schematic, not to scale. It
only has to show how the track is connected.

Nothing is saved until you press **Save**. **Undo**, **Redo** and **Discard**
work on your changes.

There are five modes: **Track**, **Blocks**, **Stop points**, **Links** and
**Lights**.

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

Lights use an A Series output (or Simulated in test mode). Under **Lights** >
**New light**, choose a name and a **Device**. For an A Series box, also choose
**Output** and **Power** (default 100%).

**Follow** decides who switches the light:

- **Manual**: you do, with a button.
- **Switch**: the light is on when that switch is **Straight**, or **Turn**.
- **Train**: the light is on when that train is **Moving**, or **Stopped**.

### Signals

A signal is one or more lights that show **Stop**, **Go** or **Caution**.

1. Under **Signals** > **New signal**, type a name.
2. Choose a light for one or more of **Stop**, **Go** and **Caution**. Only
   lights with **Follow** set to **Manual** that are not in another signal are
   listed. A signal with only a red light is fine.
3. Choose **Manual** or **Auto** and press **Add**.

A manual signal shows what you tap. An auto signal uses rules.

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

### Putting them in the drawing

In **Settings** > **Track**, choose **Lights**.

- **Lamp**: tap any square, then choose a light.
- **Signal**: tap a square with track, choose a signal, then choose the
  **Direction** of travel it is for.

Press **Save**. On the **Drive** page you can tap a manual lamp or a manual
signal in the drawing.

## 7. Placing trains and measuring times

### Using the Drive page

The drawing is at the top. Below it are the trains, lights and signals.

- Tap a switch in the drawing to throw it. If its position is unknown, choose
  **Straight** or **Turn**. After a restart, all motor switches are unknown.
- Tap a manual switch after you threw it by hand, so the page knows.
- Each train has a speed slider and a **Stop** button.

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

Timings drift as batteries run down. Calibrate again if trains stop in the wrong
place.

## 8. Plans

A plan is a list of steps for one train.

### Making a plan

1. In **Settings** > **General**, under **Plans**, press **New plan for** and the
   train's name.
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

Under **Safety margin** you set how long a block stays taken after a train has
left it: 0 to 10 seconds, default 2. Raise it if your trains are long or your
times are rough.

**There are no sensors.** The server guesses where trains are from the measured
times. A block can be freed too early. Watch your trains.

### Running a plan

Go to **Drive**. Place the train, then press **Start**. The page shows the
current step, such as "Step 1: drive to Station".

| Button | What happens |
|---|---|
| **Pause** | The current step finishes, then the plan holds. |
| **Resume** | The plan goes on with the next step. |
| **Stop** | The train brakes and the plan ends. A train that was moving is taken off the drawing, so place it again. |

While a plan runs, the speed slider is locked.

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

## 9. Troubleshooting

Errors appear as red bars at the top of the page. Press **Dismiss** to close
one. Some start with "Error:".

Positions like `4,2` in messages count from 0: the first number is squares from
the left, the second from the top. `0,0` is the top left square.

### The page

| Message or problem | What to do |
|---|---|
| The page does not open | Is the server running? Is your phone on the same network? Did you run `npm run build:web`? |
| **Connection lost. Reconnecting…** right from the start | Open the page with `.local` or the IP address, not another name. |
| **Connection lost. Reconnecting…** later | Check that the server still runs. |
| wrong PIN | Try again. |
| too many wrong PINs, try again later | Wait a minute. |
| PIN required | Type the PIN. |

### Devices

| Message | What to do |
|---|---|
| *name* is not ready | Connect the hub, pair the box, or check that the board is online. |
| hub disconnected: *name* | All trains were stopped. Check the hub's battery. Scan and connect again. |
| box not paired | Press **Pair** on the box. |
| stop the A Series trains first | Stop them, then pair. |
| *switch* did not answer | The MQTT board did not confirm in time. Check the board, or raise **Answer time**. |
| A Series output A is used by a train and a switch (or similar) | Give one of them another output, or use another kind of device. |
| device still has trains, switches or lights | Delete or move those first. |

### Plans and calibration

| Message | What to do |
|---|---|
| *train*: calibrate *block* | A time is missing for this block, in this direction. Calibrate (or estimate in test mode). |
| *train*: no route to *block* | Check the drawing: gaps, links, and the direction of the train. |
| *train*: *block* has no stop point in this direction | Add a stop point there, or use a **Reverse** step. |
| *train*: track at 4,2 is in no block | Add that square to a block. |
| *train*: switch at 4,2 has no motor linked | Link it under **Links**, or draw a manual switch. |
| *train*: switch at 4,2 has no known position | Throw it once from the drawing before calibrating. |
| *train*: track ends at 4,2 | The track stops there. Fix the drawing if that is wrong. |
| *train*: route needs switch at 4,2 both ways | The route passes this switch twice. Split the drive into two **Drive to** steps, with a block in between. |
| cannot turn round at 4,2 | **Reverse** is not possible on this square, for example on a buffer. Change where the train stops. |
| *block* is reserved by *train* | Another train holds that block. Move or remove it. |
| 4,2 is on the route of *train* | That train needs the switch at 4,2. Wait, or stop its plan. |
| *switch* is on the route of *train* | The same, shown with the switch name. |
| 4,2 is under *train* | The train stands on that switch. Move or remove the train. |
| *train* runs a plan | Stop the plan before using the slider. |
| stop the plan first | Stop the plan before you change it. |
| *train* is not placed | Place it. |
| *train*: removed from the drawing by a layout change | Place it again. |
| *train*: plan stopped by a layout change | Start the plan again. |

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
| Remove or replace the missing lamps and signals first | Fix them under **Lights**. |
| Unusable layout, moved to ... (or a similar message about the config) | The file was damaged. The server kept a copy with `.bak` in the name. Restore your backup. |

### Other

| Message | What to do |
|---|---|
| only in test mode | Speed-up and estimating work only with `npm run simulate`. Reload the page. |

## Trademarks

LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or
endorse this project. Mould King and Power Box are named only to describe
compatibility; this project is not affiliated with them.
