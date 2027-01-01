import CoreBluetooth
import Foundation
import Testing
@testable import Seinhuis

/// A separate store, emptied for each test, so the app's own settings don't change.
func emptyStore() -> UserDefaults {
    let name = "nl.gupbeheer.seinhuis.tests"
    let store = UserDefaults(suiteName: name)!
    store.removePersistentDomain(forName: name)
    return store
}

@MainActor
@Suite(.serialized)
struct BoxesTests {
    private func wait(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    private func newBoxes(_ store: UserDefaults = emptyStore()) -> (Boxes, FakeAdvertiser) {
        let radio = FakeAdvertiser()
        return (Boxes(store: store, advertiser: radio, pairingTime: 0.05), radio)
    }

    // MARK: Saving

    @Test func firstUseGivesAnASeriesWithOneSwitch() {
        let (boxes, _) = newBoxes()
        #expect(boxes.all.map(\.kind) == [.aSeries])
        #expect(boxes.all[0].uses == [.trackSwitch, .off, .off, .off])
    }

    @Test func settingsOfTheVersionWithOneBoxAreKept() {
        let store = emptyStore()
        store.set("xinlijie", forKey: "boxKind")
        store.set(Data("""
            [{"id":0,"name":"Yard","inUse":false},{"id":1,"name":"","inUse":false},
             {"id":2,"name":"Harbour","inUse":true,"power":80,"duration":0.2,"reversed":true,"position":"diverging"},
             {"id":3,"name":"","inUse":false}]
            """.utf8), forKey: "switches")
        let (boxes, _) = newBoxes(store)
        #expect(boxes.all.map(\.kind) == [.xinlijie])
        #expect(boxes.all[0].uses == [.off, .off, .trackSwitch, .off])
        let harbour = boxes.all[0].switches[2]
        #expect(harbour.name == "Harbour")
        #expect(harbour.power == 80)
        #expect(harbour.duration == 0.2)
        #expect(harbour.reversed)
        #expect(harbour.position == .diverging)
    }

    @Test func everythingIsSaved() {
        let store = emptyStore()
        let (boxes, _) = newBoxes(store)
        boxes.add(.xinlijie)
        boxes.all[1].name = "Station"
        boxes.all[1].setUse(.train, of: 3)
        boxes.all[1].trains[3].name = "Blue"
        boxes.all[1].trains[3].reversed = true
        boxes.all[0].switches[0].position = .straight
        let (again, _) = newBoxes(store)
        #expect(again.all.map(\.id) == boxes.all.map(\.id))
        #expect(again.all[1].name == "Station")
        #expect(again.all[1].uses == [.off, .off, .off, .train])
        #expect(again.all[1].trains[3].name == "Blue")
        #expect(again.all[1].trains[3].reversed)
        #expect(again.all[0].switches[0].position == .straight)
    }

    @Test(arguments: ["boxes", "switches"])
    func unreadableSettingsGiveTheDefaults(key: String) {
        let store = emptyStore()
        store.set(Data("not json".utf8), forKey: key)
        let (boxes, _) = newBoxes(store)
        #expect(boxes.all.map(\.kind) == [.aSeries])
        #expect(boxes.all[0].uses[0] == .trackSwitch)
    }

    @Test func aBoxWithTheWrongNumberOfOutputsGetsTheDefaults() throws {
        let json = #"{"id":"7A3F8A50-0000-4000-8000-000000000001","kind":"powerbox","switches":[{"id":0}]}"#
        let settings = try JSONDecoder().decode(BoxSettings.self, from: Data(json.utf8))
        #expect(settings.kind == .powerbox)
        #expect(settings.switches.count == 4)
        #expect(settings.trains.map(\.id) == [0, 1, 2, 3])
        #expect(settings.uses == [.off, .off, .off, .off])
    }

    // MARK: Adding and removing

    /// Two boxes of one broadcast kind hear the same packets.
    @Test func onlyOneOfEachBroadcastKind() {
        let (boxes, _) = newBoxes()
        #expect(!boxes.canAdd(.aSeries))
        boxes.add(.aSeries)
        #expect(boxes.all.count == 1)
        boxes.add(.xinlijie)
        #expect(!boxes.canAdd(.xinlijie))
        #expect(boxes.all.map(\.kind) == [.aSeries, .xinlijie])
    }

    @Test func severalPowerboxesWithDifferentNames() {
        let (boxes, _) = newBoxes()
        boxes.add(.powerbox)
        boxes.add(.powerbox)
        #expect(boxes.canAdd(.powerbox))
        #expect(Set(boxes.all.map(\.displayName)).count == 3)
    }

    @Test func removingABoxStopsItFirst() async throws {
        let (boxes, radio) = newBoxes()
        let box = boxes.all[0]
        box.setUse(.train, of: 0)
        box.startBroadcast()
        try await wait(0.2)
        box.drive(0, at: 60)
        boxes.remove(box)
        #expect(boxes.all.isEmpty)
        #expect(radio.advertised.last == BoxProtocol.ASeries.packet(speeds: [0, 0, 0, 0]))
        #expect(radio.isAdvertising)
        try await wait(0.8)
        #expect(!radio.isAdvertising)
    }

    // MARK: Together

    private func twoReady() async throws -> (Boxes, FakeAdvertiser) {
        let (boxes, radio) = newBoxes()
        boxes.add(.xinlijie)
        for box in boxes.all {
            box.setUse(.train, of: 1)
            box.startBroadcast()
        }
        try await wait(0.7)
        try #require(boxes.all.allSatisfy { $0.status == .connected })
        return (boxes, radio)
    }

    @Test func trainsOnTwoBoxesAreSentInTurns() async throws {
        let (boxes, radio) = try await twoReady()
        boxes.all[0].drive(1, at: 60)
        boxes.all[1].drive(1, at: -40)
        try await wait(0.3)
        let count = radio.advertised.count
        try await wait(0.5)
        let later = radio.advertised.dropFirst(count)
        #expect(Set(later) == [BoxProtocol.ASeries.packet(speeds: [0, 60, 0, 0]),
                               BoxProtocol.Xinlijie.packet(speeds: [0, -40, 0, 0])])
    }

    @Test func stopAllStopsEveryBox() async throws {
        let (boxes, radio) = try await twoReady()
        boxes.all.forEach { $0.drive(1, at: 60) }
        try await wait(0.3)
        boxes.stopAll()
        #expect(boxes.all.allSatisfy { $0.speeds == [0, 0, 0, 0] })
        try await wait(0.3)
        let count = radio.advertised.count
        try await wait(0.4)
        #expect(Set(radio.advertised.dropFirst(count)) == [BoxProtocol.ASeries.packet(speeds: [0, 0, 0, 0]),
                                                          BoxProtocol.Xinlijie.packet(speeds: [0, 0, 0, 0])])
    }

    @Test func leavingTheForegroundStopsBothAndThenSendsNothing() async throws {
        let (boxes, radio) = try await twoReady()
        boxes.all.forEach { $0.drive(1, at: 60) }
        try await wait(0.3)
        let count = radio.advertised.count
        boxes.leaveForeground()
        try await wait(0.8)
        let sent = radio.advertised.dropFirst(count)
        #expect(sent.contains(BoxProtocol.ASeries.packet(speeds: [0, 0, 0, 0])))
        #expect(sent.contains(BoxProtocol.Xinlijie.packet(speeds: [0, 0, 0, 0])))
        #expect(!radio.isAdvertising)
        #expect(!boxes.keepsScreenOn)
    }

    @Test func screenStaysOnWhileAnyBoxNeedsIt() {
        let (boxes, _) = newBoxes()
        boxes.add(.xinlijie)
        #expect(!boxes.keepsScreenOn)
        boxes.all[1].startBroadcast()
        #expect(boxes.keepsScreenOn)
    }

    // MARK: Demo

    @Test func demoIsForAllBoxesAlsoOneAddedLater() {
        let (boxes, _) = newBoxes()
        boxes.startDemo()
        boxes.add(.xinlijie)
        #expect(boxes.all.map(\.status) == [.demo, .demo])
        boxes.endDemo()
        #expect(boxes.all.map(\.status) == [.disconnected, .disconnected])
    }
}
