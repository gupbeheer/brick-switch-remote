import CoreBluetooth
import Foundation
import Testing
@testable import Seinhuis

/// A connection that records what is sent. Confirms at once, unless `autoConfirm` is off.
final class FakeLink: BoxLink {
    weak var delegate: BoxLinkDelegate?
    var isOn = true
    var confirms = true
    var canWrite = true
    var autoConfirm = true
    private(set) var sent: [Data] = []
    private(set) var connects: [UUID] = []
    private(set) var confirmed = false
    private(set) var disconnects = 0
    private(set) var service: CBUUID?

    private(set) var isSearching = false

    func search(for service: CBUUID?) {
        self.service = service
        isSearching = true
    }
    func stopSearching() { isSearching = false }
    func connect(_ device: UUID, command: CBUUID, confirmed: Bool) {
        connects.append(device)
        self.confirmed = confirmed
    }
    func disconnect() { disconnects += 1 }
    func write(_ data: Data) {
        sent.append(data)
        // Like iOS: never from within the write itself.
        if confirms && autoConfirm { DispatchQueue.main.async { self.delegate?.linkWrote(error: nil) } }
    }
    func forget() { sent = [] }
}

@MainActor
@Suite(.serialized)
struct HubTests {
    private let device = UUID()
    private struct Failure: Error {}

    private func wait(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    private func found(_ name: String = "JG_JMC-B034") -> FoundBox {
        FoundBox(id: device, name: name, signal: -50, connectable: true)
    }

    private func newHub(_ kind: BoxKind = .xpBlock, _ uses: [OutputUse], outputs: Int = 6,
                        reconnectTime: TimeInterval = 120) -> (MotorBox, FakeLink) {
        var settings = BoxSettings(kind: kind)
        settings.uses = uses
        if kind == .xpBlock { settings.outputs = outputs }
        let link = FakeLink()
        return (MotorBox(settings: settings, advertiser: FakeAdvertiser(), link: link, reconnectTime: reconnectTime), link)
    }

    private func connected(_ kind: BoxKind = .xpBlock, _ uses: [OutputUse], outputs: Int = 6,
                           reconnectTime: TimeInterval = 120) async throws -> (MotorBox, FakeLink) {
        let (box, link) = newHub(kind, uses, outputs: outputs, reconnectTime: reconnectTime)
        box.connect(found())
        link.delegate?.linkOpened(device)
        try await wait(0.3)
        try #require(box.status == .connected)
        link.forget()
        return (box, link)
    }

    private let six = BoxProtocol.XPBlock.message
    private let trainOnE: [OutputUse] = [.off, .off, .off, .off, .train, .off]

    // MARK: Connecting

    @Test(arguments: [(6, 6), (4, 4)])
    func threeStopsBeforeTheHubIsReady(outputs: Int, count: Int) async throws {
        let (box, link) = newHub(.xpBlock, Array(repeating: .off, count: 6), outputs: outputs)
        link.autoConfirm = false
        box.connect(found())
        #expect(link.confirmed)
        link.delegate?.linkOpened(device)
        // The message for the number of outputs: the short one starts motor F of a hub with six.
        #expect(link.sent == Array(repeating: six(Array(repeating: 0, count: count)), count: 3))
        link.delegate?.linkWrote(error: nil)
        link.delegate?.linkWrote(error: nil)
        #expect(box.status == .connecting)
        link.delegate?.linkWrote(error: nil)
        #expect(box.status == .connected)
        #expect(box.lastDevice == device)
    }

    @Test func aHubThatRefusesTheStopIsNotConnected() {
        let (box, link) = newHub(.xpBlock, trainOnE)
        link.autoConfirm = false
        box.connect(found())
        link.delegate?.linkOpened(device)
        link.delegate?.linkWrote(error: Failure())
        #expect(box.status == .disconnected)
        #expect(link.disconnects == 1)
    }

    @Test func theStateIsRepeatedAlsoAtAStandstill() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        try await wait(0.7)
        #expect(box.canSend)
        #expect(link.sent.count >= 2)
        #expect(Set(link.sent) == [six([0, 0, 0, 0, 0, 0])])
    }

    @Test func poweredUpIsSearchedByItsService() {
        let (box, link) = newHub(.poweredUp, [.train, .off])
        box.search()
        #expect(link.service == BoxProtocol.PoweredUp.service)
    }

    @Test func onlyHubsOfTheOwnKindAreListed() {
        #expect(found().isShown(for: .xpBlock, showAll: false))
        #expect(!found("powerbox").isShown(for: .xpBlock, showAll: true))
        #expect(!found().isShown(for: .powerbox, showAll: false))
        #expect(found("Any name").isShown(for: .poweredUp, showAll: false))
    }

    @Test func searchingEndsByItself() async throws {
        let link = FakeLink()
        let box = MotorBox(settings: BoxSettings(kind: .powerbox), advertiser: FakeAdvertiser(), link: link, searchTime: 0.2)
        box.search()
        #expect(link.isSearching)
        try await wait(0.5)
        #expect(!link.isSearching)
        #expect(box.status == .disconnected)
    }

    @Test func connectingEndsTheSearchTime() async throws {
        let link = FakeLink()
        let box = MotorBox(settings: BoxSettings(kind: .powerbox), advertiser: FakeAdvertiser(), link: link, searchTime: 0.2)
        box.search()
        box.connect(found("powerbox"))
        try await wait(0.5)
        #expect(box.status == .connecting)
    }

    /// Searching takes radio time, which made a throw on an A Series box too weak.
    @Test func noBoxSearchesWhileASwitchIsThrown() async throws {
        let radio = FakeAdvertiser()
        let link = FakeLink()
        let boxes = Boxes(store: emptyStore(), advertiser: radio, pairingTime: 0.05, newLink: { link })
        boxes.add(.powerbox)
        boxes.all[1].search()
        let box = boxes.all[0]
        box.switches[0].duration = 0.3
        box.startBroadcast()
        try await wait(0.3)
        #expect(link.isSearching)
        box.set(0, to: .straight)
        #expect(!link.isSearching)
        #expect(boxes.all[1].status == .searching)
        // Just after the pulse its stop is still being repeated.
        try await wait(0.45)
        #expect(!box.isPulsing)
        #expect(!link.isSearching)
        try await wait(0.8)
        #expect(link.isSearching)
    }

    // MARK: Trains

    @Test func trainOnAnXPBlockHub() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        box.drive(4, at: 40)
        try await wait(0.1)
        #expect(link.sent.contains(six([0, 0, 0, 0, 40, 0])))
        box.stopAll()
        try await wait(0.3)
        #expect(link.sent.last == six([0, 0, 0, 0, 0, 0]))
    }

    @Test func trainsOnAPoweredUpHub() async throws {
        let (box, link) = try await connected(.poweredUp, [.train, .train])
        box.drive(1, at: -30)
        try await wait(0.1)
        #expect(Array(link.sent.prefix(2)) == BoxProtocol.PoweredUp.messages([0, -30]))
        box.drive(1, at: 0)
        try await wait(0.3)
        #expect(Array(link.sent.suffix(2)) == BoxProtocol.PoweredUp.messages([0, 0]))
    }

    /// Without this a second message could overtake the first.
    @Test func theNextStateWaitsForTheConfirmation() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        try await wait(0.05)
        link.autoConfirm = false
        link.forget()
        box.drive(4, at: 40)
        box.drive(4, at: 60)
        box.stopAll()
        #expect(link.sent == [six([0, 0, 0, 0, 40, 0])])
        link.delegate?.linkWrote(error: nil)
        #expect(link.sent == [six([0, 0, 0, 0, 40, 0]), six([0, 0, 0, 0, 0, 0])])
    }

    // MARK: Losing the connection

    @Test(arguments: [BoxKind.xpBlock, .poweredUp])
    func aLostHubIsFoundAgainAndStopped(kind: BoxKind) async throws {
        let uses: [OutputUse] = kind == .poweredUp ? [.train, .off] : [.train, .off, .off, .off, .off, .off]
        let (box, link) = try await connected(kind, uses)
        box.drive(0, at: 50)
        try await wait(0.1)
        link.delegate?.linkClosed(device)
        #expect(box.status == .reconnecting)
        #expect(!box.canSend)
        #expect(box.keepsScreenOn)
        #expect(box.message != nil)
        #expect(link.connects == [device, device])
        link.forget()
        link.delegate?.linkOpened(device)
        try await wait(0.5)
        #expect(box.status == .connected)
        #expect(box.speeds.allSatisfy { $0 == 0 })
        let zero = Array(repeating: 0, count: kind.outputs)
        #expect(Set(link.sent) == Set(kind == .poweredUp ? BoxProtocol.PoweredUp.messages(zero) : [six(zero)]))
    }

    @Test func aFailedAttemptIsTriedAgain() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        link.delegate?.linkClosed(device)
        link.delegate?.linkClosed(device)
        #expect(link.connects.count == 2)
        try await wait(1.2)
        #expect(link.connects.count == 3)
        #expect(box.status == .reconnecting)
    }

    @Test func lookingForALostHubEnds() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE, reconnectTime: 0.2)
        link.delegate?.linkClosed(device)
        try await wait(0.5)
        #expect(box.status == .disconnected)
        #expect(link.disconnects == 1)
        #expect(box.message != nil)
    }

    @Test func aPowerboxIsNotConnectedAgain() {
        let (box, link) = newHub(.powerbox, [.train, .off, .off, .off])
        box.connect(found())
        link.delegate?.linkOpened(device)
        #expect(box.status == .connected)
        link.delegate?.linkClosed(device)
        #expect(box.status == .disconnected)
        #expect(link.connects.count == 1)
    }

    @Test func afterBluetoothWasOffTheHubIsStopped() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        box.drive(4, at: 50)
        link.delegate?.linkStateChanged(.poweredOff)
        #expect(!box.canSend)
        link.delegate?.linkStateChanged(.poweredOn)
        #expect(box.status == .reconnecting)
        #expect(link.connects == [device, device])
    }

    @Test func demoDoesNotGiveUpALostHub() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        link.delegate?.linkClosed(device)
        box.startDemo()
        #expect(box.status == .reconnecting)
    }

    // MARK: Disconnecting

    @Test func disconnectingWaitsForTheConfirmedStop() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        box.drive(4, at: 50)
        try await wait(0.1)
        link.autoConfirm = false
        link.forget()
        box.disconnect()
        #expect(!box.canSend)
        box.drive(4, at: 50)
        try await wait(0.6)
        #expect(link.disconnects == 0)
        link.autoConfirm = true
        link.delegate?.linkWrote(error: nil)
        try await wait(0.4)
        #expect(link.disconnects == 1)
        #expect(box.status == .disconnected)
        #expect(link.sent.last == six([0, 0, 0, 0, 0, 0]))
    }

    @Test func disconnectingWarnsWhenTheStopIsNotConfirmed() async throws {
        let (box, link) = try await connected(.xpBlock, trainOnE)
        link.autoConfirm = false
        box.drive(4, at: 50)
        box.disconnect()
        try await wait(2.5)
        #expect(box.status == .disconnected)
        #expect(box.message != nil)
    }

    // MARK: Switches

    private let switchesAB: [OutputUse] = [.trackSwitch, .trackSwitch, .off, .off, .off, .off]

    @Test func aPulseCountsFromTheConfirmation() async throws {
        let (box, link) = try await connected(.xpBlock, switchesAB)
        try await wait(0.05)
        link.autoConfirm = false
        box.set(0, to: .straight)
        try await wait(0.3)
        #expect(box.speeds[0] == 60)
        #expect(box.switches[0].position == nil)
        link.autoConfirm = true
        link.delegate?.linkWrote(error: nil)
        #expect(box.switches[0].position == .straight)
        try await wait(0.3)
        #expect(box.speeds[0] == 0)
        #expect(link.sent.last == six([0, 0, 0, 0, 0, 0]))
    }

    @Test func switchesThatShareASpeedTakeTurns() async throws {
        let (box, link) = try await connected(.xpBlock, switchesAB)
        box.switches[0].duration = 0.3
        box.switches[1].power = 90
        box.set(0, to: .straight)
        box.set(1, to: .diverging)
        #expect(box.speeds == [60, 0, 0, 0, 0, 0])
        try await wait(0.8)
        #expect(box.speeds.allSatisfy { $0 == 0 })
        #expect(box.switches[0].position == .straight)
        #expect(box.switches[1].position == .diverging)
        #expect(Set(link.sent) == [six([0, 0, 0, 0, 0, 0]), six([60, 0, 0, 0, 0, 0]), six([0, -90, 0, 0, 0, 0])])
    }

    @Test func stopAlsoCancelsAWaitingSwitch() async throws {
        let (box, _) = try await connected(.xpBlock, switchesAB)
        box.switches[0].duration = 0.3
        box.set(0, to: .straight)
        box.set(1, to: .diverging)
        box.stopAll()
        try await wait(0.5)
        #expect(box.speeds.allSatisfy { $0 == 0 })
        #expect(box.switches[1].position == nil)
    }

    /// The motor runs on until the hub is found again.
    @Test func losingTheConnectionDuringAPulseForgetsThePosition() async throws {
        let (box, link) = try await connected(.xpBlock, switchesAB)
        box.switches[0].duration = 1
        box.set(0, to: .straight)
        try await wait(0.3)
        #expect(box.switches[0].position == .straight)
        link.delegate?.linkClosed(device)
        #expect(box.switches[0].position == nil)
    }

    @Test func aFailedMessageStopsThePulseAndForgetsThePosition() async throws {
        let (box, link) = try await connected(.xpBlock, switchesAB)
        box.switches[0].position = .diverging
        try await wait(0.05)
        link.autoConfirm = false
        box.set(0, to: .straight)
        link.delegate?.linkWrote(error: Failure())
        #expect(box.speeds[0] == 0)
        #expect(box.switches[0].position == nil)
        #expect(link.sent.last == six([0, 0, 0, 0, 0, 0]))
    }

    // MARK: What an output can drive

    @Test func aTrainNeedsBothOutputsOfAPair() {
        let (box, _) = newHub(.xpBlock, Array(repeating: .off, count: 6))
        box.setUse(.train, of: 0)
        #expect(box.possibleUses(of: 1) == [.off])
        box.setUse(.train, of: 1)
        box.setUse(.trackSwitch, of: 1)
        #expect(box.uses[1] == .off)
        box.setUse(.trackSwitch, of: 2)
        #expect(box.possibleUses(of: 3) == [.off, .trackSwitch])
        #expect(box.possibleUses(of: 2) == [.off, .trackSwitch, .train])
        // E and F have a speed of their own.
        box.setUse(.train, of: 4)
        box.setUse(.trackSwitch, of: 5)
        #expect(box.uses == [.train, .off, .trackSwitch, .off, .train, .trackSwitch])
    }

    @Test func poweredUpHasTwoOutputsForTrains() {
        let (box, _) = newHub(.poweredUp, [.off, .off])
        #expect(box.speeds.count == 2)
        box.setUse(.trackSwitch, of: 0)
        #expect(box.uses == [.off, .off])
        box.setUse(.train, of: 0)
        box.setUse(.train, of: 1)
        #expect(box.uses == [.train, .train])
    }

    @Test func fourOutputsIsOnlyAChoiceWhileNotConnected() async throws {
        let (box, _) = newHub(.xpBlock, trainOnE)
        box.setOutputs(4)
        #expect(box.outputs == 4)
        #expect(box.uses[4] == .off)
        #expect(box.possibleUses(of: 4) == [.off])
        let (other, _) = try await connected(.xpBlock, trainOnE)
        other.setOutputs(4)
        #expect(other.outputs == 6)
    }

    @Test func hubSettingsAreSaved() {
        let store = emptyStore()
        func open() -> Boxes { Boxes(store: store, advertiser: FakeAdvertiser(), newLink: { FakeLink() }) }
        let boxes = open()
        boxes.add(.xpBlock)
        boxes.add(.poweredUp)
        boxes.add(.poweredUp)
        boxes.all[1].setOutputs(4)
        boxes.all[1].setUse(.trackSwitch, of: 3)
        boxes.all[2].setUse(.train, of: 1)
        let again = open()
        #expect(again.all.map(\.kind) == [.aSeries, .xpBlock, .poweredUp, .poweredUp])
        #expect(again.all[1].outputs == 4)
        #expect(again.all[1].uses == [.off, .off, .off, .trackSwitch, .off, .off])
        #expect(again.all[2].uses == [.off, .train])
    }
}
