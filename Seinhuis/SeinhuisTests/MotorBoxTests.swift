import Foundation
import Testing
@testable import Seinhuis

/// Pulses in demo mode. The simulator has no Bluetooth, so sending to a real box is out
/// of scope here; this tests the logic around it.
@MainActor
@Suite(.serialized)
struct MotorBoxTests {
    /// A separate store, emptied for each test, so the app's own settings don't change.
    private func emptyStore() -> UserDefaults {
        let name = "nl.gupbeheer.seinhuis.tests"
        let store = UserDefaults(suiteName: name)!
        store.removePersistentDomain(forName: name)
        return store
    }

    private func newBox(_ saved: [TrackSwitch]? = nil) -> (MotorBox, UserDefaults) {
        let store = emptyStore()
        if let saved {
            store.set(try! JSONEncoder().encode(saved), forKey: "switches")
        }
        return (MotorBox(store: store), store)
    }

    private func demoBox() -> MotorBox {
        let (box, _) = newBox()
        box.startDemo()
        return box
    }

    /// Well past the default pulse of 50 ms; timers run on the main thread.
    private func waitForPulse(_ seconds: Double = 0.4) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    // MARK: Saving

    @Test func withoutSavedSettingsTheDefaults() {
        let (box, _) = newBox()
        #expect(box.switches.map(\.name) == TrackSwitch.defaults.map(\.name))
    }

    @Test func savedSettingsAreLoaded() {
        var own = TrackSwitch.defaults
        own[2].name = "Siding"
        own[2].inUse = true
        own[2].duration = 0.25
        let (box, _) = newBox(own)
        #expect(box.switches[2].name == "Siding")
        #expect(box.switches[2].inUse)
        #expect(box.switches[2].duration == 0.25)
    }

    @Test func wrongNumberOfSavedSwitchesGivesTheDefaults() {
        let (box, _) = newBox(Array(TrackSwitch.defaults.prefix(3)))
        #expect(box.switches.count == 4)
        #expect(box.switches[3].name == TrackSwitch.defaults[3].name)
    }

    @Test func unreadableStoreGivesTheDefaults() {
        let store = emptyStore()
        store.set(Data("not json".utf8), forKey: "switches")
        let box = MotorBox(store: store)
        #expect(box.switches.map(\.name) == TrackSwitch.defaults.map(\.name))
    }

    @Test func changeIsSavedInItsOwnStore() throws {
        let (box, store) = newBox()
        box.switches[1].name = "Harbour"
        let data = try #require(store.data(forKey: "switches"))
        let back = try JSONDecoder().decode([TrackSwitch].self, from: data)
        #expect(back[1].name == "Harbour")
    }

    // MARK: Not connected

    @Test func nothingHappensWithoutAConnection() {
        let (box, _) = newBox()
        #expect(!box.canSend)
        box.set(0, to: .diverging)
        #expect(box.speeds == [0, 0, 0, 0])
        #expect(box.switches[0].position == nil)
    }

    // MARK: Tapping on the main screen

    @Test func firstTapOnlyRecordsThePosition() {
        let (box, _) = newBox()
        box.tap(0, .diverging)
        #expect(box.switches[0].position == .diverging)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func firstTapDoesNotRunTheMotorWhenReady() {
        let box = demoBox()
        box.tap(0, .straight)
        #expect(box.switches[0].position == .straight)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func tapThrowsAKnownSwitchTheOtherWayOnly() {
        let box = demoBox()
        box.switches[0].position = .straight
        box.tap(0, .straight)
        #expect(box.speeds == [0, 0, 0, 0])
        box.tap(0, .diverging)
        #expect(box.speeds == [-60, 0, 0, 0])
    }

    // MARK: Pulses

    @Test func straightRunsForwardAtTheSetPower() {
        let box = demoBox()
        box.set(0, to: .straight)
        #expect(box.speeds == [60, 0, 0, 0])
        #expect(box.switches[0].position == .straight)
    }

    @Test func divergingRunsBackward() {
        let box = demoBox()
        box.set(0, to: .diverging)
        #expect(box.speeds == [-60, 0, 0, 0])
        #expect(box.switches[0].position == .diverging)
    }

    @Test func reversedFlipsTheDirection() {
        let box = demoBox()
        box.switches[0].reversed = true
        box.set(0, to: .straight)
        #expect(box.speeds[0] == -60)
        box.set(0, to: .diverging)
        #expect(box.speeds[0] == 60)
    }

    @Test func powerPerOutput() {
        let box = demoBox()
        box.switches[1].power = 90
        box.set(1, to: .straight)
        #expect(box.speeds == [0, 90, 0, 0])
    }

    @Test(arguments: BoxKind.allCases)
    func everyKindHasOutputD(kind: BoxKind) {
        let box = demoBox()
        box.boxKind = kind
        box.startDemo()
        box.set(3, to: .straight)
        #expect(box.speeds == [0, 0, 0, 60])
    }

    @Test func pulseStopsByItself() async throws {
        let box = demoBox()
        box.set(0, to: .diverging)
        #expect(box.speeds[0] != 0)
        try await waitForPulse()
        #expect(box.speeds == [0, 0, 0, 0])
        #expect(box.switches[0].position == .diverging)
    }

    @Test func longerPulseLastsLonger() async throws {
        let box = demoBox()
        box.switches[0].duration = 1.0
        box.set(0, to: .straight)
        try await waitForPulse(0.3)
        #expect(box.speeds[0] == 60)
        try await waitForPulse(1.0)
        #expect(box.speeds[0] == 0)
    }

    @Test func twoOutputsAtOnce() async throws {
        let box = demoBox()
        box.switches[1].duration = 1.0
        box.set(0, to: .straight)
        box.set(1, to: .diverging)
        #expect(box.speeds == [60, -60, 0, 0])
        try await waitForPulse()
        // A is done, B is still running.
        #expect(box.speeds == [0, -60, 0, 0])
    }

    @Test func stopAllStopsEverythingAtOnce() {
        let box = demoBox()
        box.switches[0].duration = 1.0
        box.switches[2].duration = 1.0
        box.set(0, to: .straight)
        box.set(2, to: .diverging)
        box.stopAll()
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func afterStopAllTheTimerDoesNotRestart() async throws {
        let box = demoBox()
        box.switches[0].duration = 0.3
        box.set(0, to: .straight)
        box.stopAll()
        try await waitForPulse(0.5)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func pressingAgainRestartsThePulse() async throws {
        let box = demoBox()
        box.switches[0].duration = 0.5
        box.set(0, to: .straight)
        try await waitForPulse(0.3)
        box.set(0, to: .diverging)
        try await waitForPulse(0.3)
        // The first pulse would have ended after 0.5 s; the second is still running.
        #expect(box.speeds[0] == -60)
        #expect(box.switches[0].position == .diverging)
    }

    @Test func disconnectingInDemoStopsAndDisconnects() {
        let box = demoBox()
        box.switches[0].duration = 1.0
        box.set(0, to: .straight)
        box.disconnect()
        #expect(box.status == .disconnected)
        #expect(box.speeds == [0, 0, 0, 0])
        #expect(!box.canSend)
    }
}
