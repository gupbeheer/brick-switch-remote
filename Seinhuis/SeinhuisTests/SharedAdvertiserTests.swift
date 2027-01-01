import CoreBluetooth
import Foundation
import Testing
@testable import Seinhuis

/// Counts what one box hears back.
private final class Listener: AdvertiserDelegate {
    var started = 0
    var failures: [String] = []
    var states: [CBManagerState] = []
    func advertiserDidStart(_ advertiser: Advertiser) { started += 1 }
    func advertiser(_ advertiser: Advertiser, failedWith message: String) { failures.append(message) }
    func advertiserStateChanged(_ advertiser: Advertiser, state: CBManagerState) { states.append(state) }
}

@MainActor
@Suite(.serialized)
struct SharedAdvertiserTests {
    private let radio = FakeAdvertiser()
    private let shared: SharedAdvertiser
    private let a: Advertiser
    private let b: Advertiser
    private let hearsA = Listener()
    private let hearsB = Listener()

    private let run = [CBUUID(string: "AA01")]
    private let stop = [CBUUID(string: "AA00")]
    private let other = [CBUUID(string: "BB01")]
    private let otherStop = [CBUUID(string: "BB00")]

    init() {
        shared = SharedAdvertiser(radio: radio, slot: 0.1)
        a = shared.port()
        b = shared.port()
        a.delegate = hearsA
        b.delegate = hearsB
    }

    private func wait(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    @Test func aloneItSendsEveryChangeAtOnce() {
        a.advertise(run)
        a.advertise(stop)
        #expect(radio.advertised == [run, stop])
        #expect(hearsA.started == 2)
        #expect(hearsB.started == 0)
    }

    @Test func twoBoxesTakeTurns() async throws {
        a.advertise(run)
        b.advertise(other)
        try await wait(0.75)
        let count = radio.advertised.count
        #expect((5...9).contains(count))
        for (one, next) in zip(radio.advertised, radio.advertised.dropFirst()) { #expect(one != next) }
        // A turn is not a start: a pulse must not begin again.
        #expect(hearsA.started == 1)
        #expect(hearsB.started == 1)
    }

    @Test func aChangeWaitsUntilTheOtherOneWasHeard() async throws {
        a.advertise(stop)
        b.advertise(other)
        #expect(radio.advertised == [stop])
        #expect(hearsB.started == 0)
        try await wait(0.15)
        #expect(Array(radio.advertised.prefix(2)) == [stop, other])
        #expect(hearsB.started == 1)
    }

    /// The end of a pulse must not wait.
    @Test func aChangeForTheBoxOnTheAirGoesAtOnce() {
        a.advertise(run)
        b.advertise(other)
        a.advertise(stop)
        #expect(radio.advertised == [run, stop])
    }

    @Test func manyChangesForOneBoxDoNotHoldUpTheOther() async throws {
        a.advertise(run)
        b.advertise(other)
        for i in 0..<12 {
            try await wait(0.03)
            a.advertise(i % 2 == 0 ? stop : run)
        }
        #expect(hearsB.started == 1)
    }

    @Test func onlyTheLatestWaitingPacketIsSent() async throws {
        a.advertise(run)
        b.advertise(other)
        b.advertise(otherStop)
        try await wait(0.15)
        #expect(!radio.advertised.contains(other))
        #expect(radio.advertised.contains(otherStop))
    }

    @Test func theSamePacketAgainIsReportedStarted() {
        a.advertise(run)
        b.advertise(other)
        a.advertise(run)
        #expect(hearsA.started == 2)
    }

    @Test func aBoxThatStopsLeavesTheAirToTheOther() async throws {
        a.advertise(run)
        b.advertise(other)
        try await wait(0.15)
        a.stopAdvertising()
        let count = radio.advertised.count
        try await wait(0.35)
        #expect(!radio.advertised.dropFirst(count).contains(run))
        #expect(radio.isAdvertising)
        b.stopAdvertising()
        #expect(!radio.isAdvertising)
    }

    /// The radio reports late, as Bluetooth does.
    @Test func aChangeDuringAStartFollowsIt() {
        radio.autoStart = false
        a.advertise(run)
        a.advertise(stop)
        #expect(radio.advertised == [run])
        radio.reportStarted()
        #expect(radio.advertised == [run, stop])
        #expect(hearsA.started == 0)
        radio.reportStarted()
        #expect(hearsA.started == 1)
    }

    /// Else a motor would start by itself once Bluetooth is back.
    @Test func afterBluetoothWasOffNothingIsSent() async throws {
        a.advertise(run)
        b.advertise(other)
        radio.setState(.poweredOff)
        #expect(!radio.isAdvertising)
        let count = radio.advertised.count
        radio.setState(.poweredOn)
        try await wait(0.3)
        #expect(radio.advertised.count == count)
        // Nor when another box starts again.
        b.advertise(otherStop)
        try await wait(0.3)
        #expect(!radio.advertised.dropFirst(count).contains(run))
        #expect(hearsA.states == [.poweredOff, .poweredOn])
        #expect(hearsB.states == [.poweredOff, .poweredOn])
    }

    @Test func aFailureGoesToTheBoxThatAsked() async throws {
        radio.autoStart = false
        b.advertise(other)
        radio.delegate?.advertiser(radio, failedWith: "nope")
        #expect(hearsB.failures == ["nope"])
        #expect(hearsA.failures.isEmpty)
        // It was reported as failed, so it must not come on later.
        radio.autoStart = true
        a.advertise(run)
        try await wait(0.3)
        #expect(radio.advertised.filter { $0 == other }.count == 1)
    }
}
