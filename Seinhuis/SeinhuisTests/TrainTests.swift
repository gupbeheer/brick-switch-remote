import Foundation
import Testing
@testable import Seinhuis

@MainActor
@Suite(.serialized)
struct TrainTests {
    private func wait(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    private func settings(_ uses: [OutputUse]) -> BoxSettings {
        var settings = BoxSettings(kind: .aSeries)
        settings.uses = uses
        return settings
    }

    /// A train on A and B, a switch on C.
    private func readyBox() async throws -> (MotorBox, FakeAdvertiser) {
        let fake = FakeAdvertiser()
        let box = MotorBox(settings: settings([.train, .train, .trackSwitch, .off]), advertiser: fake, pairingTime: 0.05)
        box.startBroadcast()
        try await wait(0.2)
        try #require(box.status == .connected)
        return (box, fake)
    }

    @Test func drivesAndKeepsDriving() async throws {
        let (box, fake) = try await readyBox()
        box.drive(0, at: 60)
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [60, 0, 0, 0]))
        #expect(box.trainSpeed(0) == 60)
        try await wait(1.5)
        #expect(box.speeds == [60, 0, 0, 0])
        #expect(box.message == nil)
    }

    @Test func zeroStopsOnlyThatTrain() async throws {
        let (box, fake) = try await readyBox()
        box.drive(0, at: 60)
        box.drive(1, at: -40)
        box.drive(0, at: 0)
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [0, -40, 0, 0]))
    }

    @Test func speedStaysWithinItsLimits() async throws {
        let (box, _) = try await readyBox()
        box.drive(0, at: 250)
        #expect(box.trainSpeed(0) == 100)
        box.drive(0, at: -250)
        #expect(box.trainSpeed(0) == -100)
    }

    @Test func reversedRunsTheOtherWayAndShowsTheChosenSpeed() async throws {
        let (box, _) = try await readyBox()
        box.trains[0].reversed = true
        box.drive(0, at: 60)
        #expect(box.speeds[0] == -60)
        #expect(box.trainSpeed(0) == 60)
    }

    @Test func reversingARunningTrainStopsIt() async throws {
        let (box, fake) = try await readyBox()
        box.drive(0, at: 60)
        box.drive(1, at: 40)
        box.trains[0].reversed = true
        #expect(box.speeds == [0, 40, 0, 0])
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [0, 40, 0, 0]))
    }

    @Test func anotherUseStopsTheTrain() async throws {
        let (box, _) = try await readyBox()
        box.drive(0, at: 60)
        box.setUse(.trackSwitch, of: 0)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func throwingASwitchLeavesTheTrainRunning() async throws {
        let (box, fake) = try await readyBox()
        box.drive(0, at: 60)
        box.set(2, to: .straight)
        #expect(box.speeds == [60, 0, 60, 0])
        try await wait(0.4)
        #expect(box.speeds == [60, 0, 0, 0])
        #expect(fake.advertised.last == BoxProtocol.ASeries.packet(speeds: [60, 0, 0, 0]))
    }

    @Test func onlyAnOutputWithATrainDrives() async throws {
        let (box, _) = try await readyBox()
        box.drive(2, at: 60)
        box.drive(3, at: 60)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func onlyAnOutputWithASwitchThrows() async throws {
        let (box, _) = try await readyBox()
        box.set(0, to: .straight)
        box.set(3, to: .straight)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    @Test func nothingDrivesWithoutABox() {
        let box = MotorBox(settings: settings([.train, .off, .off, .off]), advertiser: FakeAdvertiser())
        box.drive(0, at: 60)
        #expect(box.speeds == [0, 0, 0, 0])
    }

    /// While pairing, the box would hear no Stop.
    @Test func noPairingWhileATrainRuns() async throws {
        let (box, _) = try await readyBox()
        box.drive(0, at: 60)
        #expect(!box.canPair)
        box.startBroadcast()
        #expect(box.status == .connected)
        #expect(box.speeds[0] == 60)
        box.stopAll()
        #expect(box.canPair)
    }

    @Test func missingFieldsGetDefaults() throws {
        let train = try JSONDecoder().decode(Train.self, from: Data(#"{"id":2}"#.utf8))
        #expect(train.name.isEmpty)
        #expect(!train.reversed)
        #expect(train.displayName == String(localized: "Train \(3)"))
    }
}
