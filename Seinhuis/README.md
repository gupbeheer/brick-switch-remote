# Seinhuis

iPhone and iPad app that drives trains and throws their switches with Bluetooth
motor boxes. A train has a speed slider. A tap on a switch sends a short motor
pulse; that motor stops by itself. *Seinhuis* is Dutch for *signal box*. The app is in English and Dutch and follows the language of
the device.

<p>
  <img src="images/main-en.png" alt="Main screen with a train and a switch on two boxes" width="230">
  <img src="images/settings-en.png" alt="Settings of a box" width="230">
  <img src="images/main-nl.png" alt="Main screen in Dutch" width="230">
</p>

## Installing

You need a Mac with Xcode 16 or newer, and an iPhone or iPad with iOS 17 or
newer.

1. Open `Seinhuis.xcodeproj`.
2. Under *Signing & Capabilities*, choose your own team, and change the bundle
   identifier if Xcode asks for a unique one.
3. Connect your iPhone or iPad and press Run.

The iOS Simulator has no Bluetooth. Use **View without a box** there to try
the app in demo mode.

## Motor boxes

The app supports five kinds of box. Add yours in the settings. You can use several at once:
one A Series, one Xinlijie and any number of the others. A second A Series or Xinlijie
box would hear the same signals as the first, so it would only do the same.

| Box | In its original app | How the app talks to it | Outputs |
|---|---|---|---|
| **A Series** (default) | "A Serial" | Bluetooth advertising, no connection | A to D |
| **Xinlijie** | the box of the *新立捷* app | Bluetooth advertising, no connection | A to D |
| **Powerbox** | a box named `powerbox` | Bluetooth connection | A to D |
| **Powered Up** | a Powered Up hub | Bluetooth connection | A and B, trains only |
| **XP Block** | a hub of the *XP Block* app named `JG_JMC-…`, such as the XC-5 | Bluetooth connection | A to F, or A to D |

### A Series

Switch the box on, close the Power Box app, and tap **Start** in Seinhuis. The
app pairs for a few seconds and then shows **Ready**.

- **The screen stays on** while Seinhuis is pairing or ready. iOS can only
  send these Bluetooth signals while the app is on screen, and the box switches
  itself off after a while when it hears nothing. Tap **Stop** to let the
  screen lock again.
- **When Seinhuis goes to the background** (another app, or the side button),
  it stops the motors and stops sending. Tap **Start** again when you return.
- **The app can't tell whether the box is on.** The box only listens and sends
  nothing back, so if it has switched itself off or is out of range, Seinhuis
  still shows **Ready**. If nothing moves, switch the box on and tap
  **Pair again**.

The protocol was worked out by recording the Power Box app's advertisements
with the Mac scanner in [`tools/scanner/`](tools/scanner/). The packets
Seinhuis sends match those recordings, and they work with a real box. Details:
[`../docs/specs/2026-12-25-english-i18n-a-series-design.md`](../docs/specs/2026-12-25-english-i18n-a-series-design.md).

### Xinlijie

Works like the A Series: close the original app, switch the box on and tap
**Start**. The same notes about the screen and the background apply. The
packets match recordings of the original app, and they work with a real box.
The motor in that test needed a longer *Run time* than the default 50 ms.

### A Series and Xinlijie together

An iPhone sends one signal at a time, so the app sends to the two boxes in turns.
With trains on both, a motor may stutter now and then.

### Powerbox

Close the Power Box app, tap **Search** and pick the box. Seinhuis keeps a
connection, notices when it is lost and says so. With several Powerboxes, the list marks the one
this box was last connected to. The screen locks as usual, unless a train is running.
This mode has not yet been tried on a real box.

### Searching

A search ends by itself after a minute, and pauses while a switch is thrown. It takes radio time,
and an A Series or Xinlijie box that hears a short pulse late gives the switch less of a push.

### Powered Up and XP Block hubs

Close the hub's own app, switch the hub on, tap **Search** and pick the hub.

> **The motors of a hub can keep running when the connection drops.** Seinhuis then looks for
> the hub for two minutes, and the first thing it sends is a stop. Trains do not start again by
> themselves. If the hub is not found, or if the app was closed, switch the hub off by hand.

On an XP Block hub, outputs A and B run at one speed, and so do C and D. E and F have their
own. So put trains on E and F first: a train on A to D needs both outputs of its pair. Two
switches can share a pair; the app throws them one after the other.

Set the **Number of outputs** of an XP Block hub before you connect. It is 6 for the XC-5. With
the wrong number, the wrong motor can start.

The messages are those of Seinhuis TMS. Both kinds work with a real hub.

## Settings

Open the settings (sliders icon, top right), add your boxes and tap one. Choose per output
what it drives: nothing, a switch or a train.

### Trains

Give the train a name. Turn on **Reverse direction** if it runs the wrong way. On the main
screen, drag the slider to the right to go forward and to the left to go backward.
**Stop train** stops that train.

> **All trains stop when you leave the app**, when you open Control Center and when the screen locks.
> For an A Series or Xinlijie box, tap **Start** again afterwards.

### Switches

Set a name, the pulse length (*Run time*, in steps of 10 ms) and the power. Use **Test straight** and **Test diverging** to try it, and
**Reverse direction** if a switch goes the wrong way; the app then asks again how
the switch is now.

An A Series box has eight speed steps per direction, so the power is rounded to
a step; the settings show it, for example "60% (step 4)".

Start with the default, 50 ms and 60%: that works with the left drive on an A
Series box. If the switch does not snap over, raise the power in steps of 10%
first, then the time in steps of 20 ms. Keep pulses short: for the rest of the
pulse the motor stalls against the end stop and gets warm.

> **Warning: a motor that pushes a switch to where it already is, pushes against the end
> stop. A LEGO gear has already broken from that.** While the app does not know the
> position, such as on first use, it asks how the switch is **now**. Look at the switch and tap
> **Now straight** or **Now diverging**: this only records the position, the motor does not
> run. The test buttons in the settings always run the motor. Keep the power and run time
> as low as still throws the switch.

**STOP** at the bottom of the main screen stops all trains and switches, on every box.

## Development

- Tests: `xcodebuild test -project Seinhuis.xcodeproj -scheme Seinhuis -destination 'platform=iOS Simulator,name=iPhone 17 Pro'`
- Translations are in `Seinhuis/Localizable.xcstrings`. After changing a text
  in the app, run `tools/check-strings.sh` to find texts without a
  translation.
- `tools/scanner/`: a Mac command-line tool that logs nearby Bluetooth
  advertisements when they change. Build it with `tools/scanner/build.sh` and
  run `tools/scanner/scanner` in Terminal.

License: [MIT](../LICENSE).
