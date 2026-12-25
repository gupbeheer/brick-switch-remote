import CoreBluetooth
import Foundation
import Testing
@testable import Seinhuis

/// Records what MotorBox advertises. With `autoStart` it reports "started" at once,
/// as the real advertiser does once Bluetooth has begun sending.
final class FakeAdvertiser: Advertiser {
    weak var delegate: AdvertiserDelegate?
    var isReady = true
    var autoStart = true
    private(set) var advertised: [[CBUUID]] = []
    private(set) var stopCount = 0
    private(set) var isAdvertising = false

    func advertise(_ uuids: [CBUUID]) {
        advertised.append(uuids)
        isAdvertising = true
        if autoStart { delegate?.advertiserDidStart(self) }
    }

    func stopAdvertising() {
        stopCount += 1
        isAdvertising = false
    }

    func reportStarted() { delegate?.advertiserDidStart(self) }

    func setState(_ state: CBManagerState) {
        isReady = state == .poweredOn
        delegate?.advertiserStateChanged(self, state: state)
    }
}

@MainActor
@Suite(.serialized)
struct MotorBoxASeriesTests {
    private let stop = BoxProtocol.ASeries.packet(speeds: [0, 0, 0, 0])

    private func emptyStore() -> UserDefaults {
        let name = "nl.gupbeheer.seinhuis.tests"
        let store = UserDefaults(suiteName: name)!
        store.removePersistentDomain(forName: name)
        return store
    }

    private func newBox() -> (MotorBox, FakeAdvertiser) {
        let fake = FakeAdvertiser()
        let box = MotorBox(store: emptyStore(), advertiser: fake, pairingTime: 0.05)
        return (box, fake)
    }

    private func readyBox() async throws -> (MotorBox, FakeAdvertiser) {
        let (box, fake) = newBox()
        box.startBroadcast()
        try await wait(0.2)
        try #require(box.status == .connected)
        return (box, fake)
    }

    private func wait(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    @Test func defaultKindIsASeries() {
        let (box, _) = newBox()
        #expect(box.boxKind == .aSeries)
    }

    @Test func kindIsSaved() {
        let store = emptyStore()
        let box = MotorBox(store: store, advertiser: FakeAdvertiser(), pairingTime: 0.05)
        box.boxKind = .powerbox
        let again = MotorBox(store: store, advertiser: FakeAdvertiser(), pairingTime: 0.05)
        #expect(again.boxKind == .powerbox)
    }

    @Test func startPairsThenReady() async throws {
        let (box, fake) = newBox()
        box.startBroadcast()
        #expect(fake.advertised.last == BoxProtocol.ASeries.pairingPacket)
        #expect(box.status == .pairing)
        #expect(!box.canSend)
        try await wait(0.2)
        #expect(fake.advertised.last == stop)
        #expect(box.status == .connected)
        #expect(box.canSend)
    }

    @Test func pairingWaitsUntilAdvertisingStarted() async throws {
        let (box, fake) = newBox()
        fake.autoStart = false
        box.startBroadcast()
        try await wait(0.2)
        #expect(box.status == .pairing)
        fake.autoStart = true
        fake.reportStarted()
        try await wait(0.2)
        #expect(box.status == .connected)
    }

    @Test func noSendingWhilePairing() {
        let (box, fake) = newBox()
        box.startBroadcast()
        let count = fake.advertised.count
        box.set(0, to: .straight)
        #expect(fake.advertised.count == count)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func pulseSendsPacketAndStops() async throws {
        let (box, fake) = try await readyBox()
        box.set(0, to: .straight)
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [60, 0, 0, 0]))
        try await wait(0.4)
        #expect(fake.advertised.last == stop)
        #expect(box.speeds == [0, 0, 0, 0])
        #expect(box.switches[0].position == .straight)
    }

    @Test func pulseWaitsForStarted() async throws {
        let (box, fake) = try await readyBox()
        fake.autoStart = false
        box.set(0, to: .diverging)
        try await wait(0.4)
        // Not started yet, so the pulse has not begun counting.
        #expect(box.speeds[0] == -60)
        #expect(box.switches[0].position == nil)
        try await wait(0.9)
        #expect(box.speeds[0] == 0)
        #expect(box.message != nil)
    }

    @Test func twoOutputsShareOnePacket() async throws {
        let (box, fake) = try await readyBox()
        box.switches[1].inUse = true
        box.switches[1].duration = 1.0
        box.set(0, to: .straight)
        box.set(1, to: .diverging)
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [60, -60, 0, 0]))
        try await wait(0.4)
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [0, -60, 0, 0]))
    }

    @Test func stopAllSendsStop() async throws {
        let (box, fake) = try await readyBox()
        box.switches[0].duration = 1.0
        box.set(0, to: .straight)
        box.stopAll()
        #expect(fake.advertised.last == stop)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func leaveForegroundStopsThenStopsAdvertising() async throws {
        let (box, fake) = try await readyBox()
        box.switches[0].duration = 1.0
        box.set(0, to: .straight)
        box.leaveForeground()
        #expect(fake.advertised.last == stop)
        #expect(fake.isAdvertising)
        try await wait(0.8)
        #expect(!fake.isAdvertising)
        #expect(box.status == .disconnected)
    }

    @Test func disconnectStopsAdvertising() async throws {
        let (box, fake) = try await readyBox()
        box.disconnect()
        #expect(fake.advertised.last == stop)
        try await wait(0.8)
        #expect(!fake.isAdvertising)
        #expect(box.status == .disconnected)
    }

    @Test func switchingKindStops() async throws {
        let (box, fake) = try await readyBox()
        box.boxKind = .powerbox
        #expect(!fake.isAdvertising)
        #expect(!box.canSend)
        #expect(box.status != .pairing)
    }

    @Test func bluetoothOffWhileReady() async throws {
        let (box, fake) = try await readyBox()
        box.switches[0].duration = 1.0
        box.set(0, to: .straight)
        fake.setState(.poweredOff)
        #expect(box.status == .off(String(localized: "Bluetooth is off")))
        #expect(box.speeds == [0, 0, 0, 0])
        fake.setState(.poweredOn)
        #expect(box.status == .disconnected)
    }

    @Test func onlyAAndBInASeries() async throws {
        let (box, fake) = try await readyBox()
        box.switches[2].inUse = true
        #expect(box.availableSwitches.map(\.id) == [0, 1])
        let count = fake.advertised.count
        box.set(2, to: .straight)
        #expect(fake.advertised.count == count)
        box.boxKind = .powerbox
        #expect(box.availableSwitches.map(\.id) == [0, 1, 2, 3])
    }

    @Test func pairAgainWhileReady() async throws {
        let (box, fake) = try await readyBox()
        box.startBroadcast()
        #expect(box.status == .pairing)
        #expect(fake.advertised.last == BoxProtocol.ASeries.pairingPacket)
        try await wait(0.2)
        #expect(box.status == .connected)
    }

    /// The box switches itself off when it hears nothing, and iOS can't advertise with the
    /// screen locked, so the screen stays on while pairing or ready.
    @Test func screenStaysOnWhilePairingAndReady() async throws {
        let (box, _) = newBox()
        #expect(!box.keepsScreenOn)
        box.startBroadcast()
        #expect(box.keepsScreenOn)
        try await wait(0.2)
        #expect(box.status == .connected)
        #expect(box.keepsScreenOn)
        box.disconnect()
        #expect(!box.keepsScreenOn)
    }

    @Test func screenMayLockInDemoAndWithPowerbox() {
        let (box, _) = newBox()
        box.startDemo()
        #expect(!box.keepsScreenOn)
        box.boxKind = .powerbox
        #expect(!box.keepsScreenOn)
    }

    @Test func screenMayLockWhenBluetoothGoesOff() async throws {
        let (box, fake) = try await readyBox()
        fake.setState(.poweredOff)
        #expect(!box.keepsScreenOn)
    }

    @Test func advertisingFailureEndsPairing() {
        let (box, fake) = newBox()
        fake.autoStart = false
        box.startBroadcast()
        fake.delegate?.advertiser(fake, failedWith: "nope")
        #expect(box.status == .disconnected)
        #expect(box.message != nil)
    }
}
