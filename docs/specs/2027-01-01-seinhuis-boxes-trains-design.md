# Seinhuis: several boxes, and trains

Approved 1 January 2027. Built in three steps; each is tried on the real hardware before the next.

1. Several boxes (A Series, Xinlijie, Powerbox) and trains. **This document describes it in detail.**
2. Powered Up hubs, trains only.
3. XP Block (JG_JMC) hubs, trains and switches. Outputs A and B share one speed there, as do C and D;
   the app refuses combinations that cannot work. Such a hub keeps running when the connection is lost,
   so the app has to reconnect to stop it.

## What the user gets
- Settings hold a list of boxes. Each has a name and, per output, a use: not in use, switch or train.
- One A Series and one Xinlijie at most: two boxes of one broadcast kind hear the same packets. Several
  Powerboxes are possible; the app marks the one a box was connected to last time.
- The main screen has the boxes with their status, then the trains, then the switches, and one STOP for everything.
- A train has a slider from -100 to 100% in steps of 5, a stop button and its own reverse setting.
- Switches work as before, including the question how a switch is now.

## How it works
- `MotorBox` is one box: its settings, connection, speeds and pulses. `Boxes` holds the list, saves it
  and does what concerns all of them (STOP, demo, background, screen on).
- `SharedAdvertiser` lets boxes take turns on the one advertisement iOS sends, as `sharedRadio.ts` does
  in Seinhuis TMS: a change goes out at once, unless a change for the other box has had less than
  100 ms; with no changes the boxes alternate every 100 ms.
- A speed is sent again every 0.2 s while anything runs, as with pulses.
- Settings of earlier versions (`boxKind`, `switches`) become the first box. The old keys stay.

## Safety
- Trains stop when the app leaves the foreground, when their box is stopped or removed, when the output
  gets another use and when the train is reversed.
- After Bluetooth was off nothing is sent until the user starts the box again.
- A box with a running train cannot be paired again: it would hear no Stop.
- The screen stays on while a train runs, on a Powerbox too.

## Limits
- With trains on A Series and Xinlijie at once a motor may stutter.
- The box reports nothing, so the app cannot tell that it is off.
