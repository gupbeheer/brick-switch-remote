import Foundation
import CoreBluetooth
import UIKit

/// A Bluetooth device found while searching.
struct FoundBox: Identifiable {
    let id: UUID
    /// Empty when the device sends no name; some boxes don't.
    var name: String
    var signal: Int
    var connectable: Bool
    var manufacturerData: Data?

    var displayName: String { Self.displayName(name: name, id: id) }

    /// A box with "power" in its name is always listed; anything else, nameless devices
    /// included, only with "Show all". Devices that refuse connections never.
    static func shouldShow(name: String, connectable: Bool, showAll: Bool) -> Bool {
        guard connectable else { return false }
        return showAll || name.lowercased().contains("power")
    }

    /// The name without padding: a JG_JMC hub fills its name up with spaces.
    static func cleanName(advertised: String?, known: String?) -> String {
        let padding = CharacterSet.whitespacesAndNewlines.union(.controlCharacters)
        return [advertised, known]
            .compactMap { $0?.trimmingCharacters(in: padding) }
            .first { !$0.isEmpty } ?? ""
    }

    /// Whether the list of a box of this kind shows it.
    func isShown(for kind: BoxKind, showAll: Bool) -> Bool {
        switch kind {
        case .poweredUp: return connectable && BoxProtocol.PoweredUp.drivesMotors(manufacturerData: manufacturerData)
        case .xpBlock: return connectable && name.hasPrefix(BoxProtocol.XPBlock.namePrefix)
        default: return Self.shouldShow(name: name, connectable: connectable, showAll: showAll)
        }
    }

    static func displayName(name: String, id: UUID) -> String {
        name.isEmpty ? String(localized: "Nameless (\(String(id.uuidString.prefix(4))))") : name
    }
}

/// One motor box: its settings, its connection, and its trains and switches.
final class MotorBox: NSObject, ObservableObject, Identifiable {
    enum Status: Equatable {
        case off(String)
        case disconnected, searching, connecting, connected, pairing, demo
        /// The connection to a hub was lost; its motors may still run.
        case reconnecting
    }

    @Published private(set) var status: Status = .disconnected
    @Published private(set) var found: [FoundBox] = []
    @Published private(set) var speeds: [Int]
    @Published var message: String?
    @Published var showAll = false
    let id: UUID
    let kind: BoxKind
    /// The user's own name; empty = the name of the kind.
    @Published var name: String { didSet { settingsChanged?() } }
    /// How many outputs the box has.
    @Published private(set) var outputs: Int { didSet { settingsChanged?() } }
    @Published private(set) var uses: [OutputUse] { didSet { settingsChanged?() } }
    @Published var switches: [TrackSwitch] { didSet { settingsChanged?() } }
    @Published var trains: [Train] {
        didSet {
            // It would go the other way all of a sudden.
            for train in trains where uses[train.id] == .train && train.reversed != oldValue[train.id].reversed {
                stop(train.id)
            }
            settingsChanged?()
        }
    }
    /// The device it was connected to last time.
    private(set) var lastDevice: UUID? { didSet { settingsChanged?() } }
    /// Called after every change of `settings`.
    var settingsChanged: (() -> Void)?

    var settings: BoxSettings {
        var settings = BoxSettings(kind: kind)
        settings.id = id
        settings.name = name
        settings.outputs = outputs
        settings.uses = uses
        settings.switches = switches
        settings.trains = trains
        settings.device = lastDevice
        return settings
    }

    var displayName: String { name.trimmingCharacters(in: .whitespaces).isEmpty ? kind.name : name }

    var canSend: Bool { (status == .connected && !closing) || status == .demo }

    /// The Bluetooth device it is connected or connecting to.
    private(set) var connectedDevice: UUID?

    /// A broadcast box switches itself off when it hears nothing for a while, and iOS stops
    /// advertising when the screen locks. So keep the screen on while pairing or ready. Any box
    /// stops its trains when the screen locks, so also while one runs.
    var keepsScreenOn: Bool {
        if kind.broadcasts { return status == .pairing || status == .connected }
        if status == .reconnecting { return true }
        return status == .connected && uses.indices.contains { uses[$0] == .train && speeds[$0] != 0 }
    }

    /// Not while something runs: during pairing the box would hear no Stop.
    var canPair: Bool { kind.broadcasts && speeds.allSatisfy { $0 == 0 } }

    /// Only for a box that accepts a connection.
    private let link: BoxLink?
    /// A hub still has to confirm this many messages of the stops that begin a connection.
    private var openingStops = 0
    /// A hub to connect to again once Bluetooth is back on.
    private var resume: UUID?
    private var reconnectTimer: Timer?
    private let reconnectTime: TimeInterval
    /// Disconnecting: only the stop still goes out.
    @Published private var closing = false
    private var pulses: [Int: Timer] = [:] {
        didSet { if pulses.isEmpty != oldValue.isEmpty { pulsingChanged?() } }
    }
    /// A switch is being thrown.
    var isPulsing: Bool { !pulses.isEmpty }
    /// Called before the first message of a pulse goes out, and after the last pulse has ended.
    var pulsingChanged: (() -> Void)?
    /// Searching takes radio time from a pulse, which is short and cannot be sent again.
    var pausesSearch = false {
        didSet {
            guard pausesSearch != oldValue, status == .searching else { return }
            if pausesSearch { link?.stopSearching() } else { scan() }
        }
    }
    private var searchTimer: Timer?
    private let searchTime: TimeInterval
    /// Outputs whose start message has not been sent yet.
    private var pending: Set<Int> = []
    /// Outputs whose start message waits for the confirmation of the box.
    private var inFlight: Set<Int> = []
    /// Throws that wait for the output that shares its speed with theirs.
    private var waiting: [Int: Position] = [:]
    private var chosen: [Int: Position] = [:]
    private var repeating: Timer?
    private var busySince: Date?
    /// Messages the box has not confirmed yet.
    private var unconfirmed = 0
    private var sendAgain = false
    private let advertiser: Advertiser
    private let pairingTime: TimeInterval
    private var pairingTimer: Timer?
    /// Changes with every Start and stop, so a delayed step of an old one does nothing.
    private var broadcastRun = 0

    /// `link`: only for a box that accepts a connection. `pairingTime`: how long the pairing packet
    /// is sent after Start. `reconnectTime`: how long a lost hub is looked for.
    /// `searchTime`: how long a search lasts.
    init(settings: BoxSettings, advertiser: Advertiser, link: BoxLink? = nil,
         pairingTime: TimeInterval = 3.5, reconnectTime: TimeInterval = 120,
         searchTime: TimeInterval = 60) {
        id = settings.id
        kind = settings.kind
        name = settings.name
        outputs = settings.outputs
        speeds = Array(repeating: 0, count: settings.kind.outputs)
        uses = settings.uses
        switches = settings.switches
        trains = settings.trains
        lastDevice = settings.device
        self.advertiser = advertiser
        self.link = link
        self.pairingTime = pairingTime
        self.reconnectTime = reconnectTime
        self.searchTime = searchTime
        super.init()
        if kind.broadcasts { advertiser.delegate = self }
        link?.delegate = self
    }

    private var standstill: [Int] { Array(repeating: 0, count: kind.outputs) }

    // MARK: Outputs

    /// What an output can drive. Two outputs that share a speed can't run a train next to anything else.
    func possibleUses(of output: Int) -> [OutputUse] {
        if output >= outputs { return [.off] }
        if kind == .poweredUp { return [.off, .train] }
        switch kind.partner(of: output).map({ uses[$0] }) {
        case .train: return [.off]
        case .trackSwitch: return [.off, .trackSwitch]
        case .off, nil: return [.off, .trackSwitch, .train]
        }
    }

    /// The number of outputs decides which messages a hub gets, so not while it is connected.
    var canChangeOutputs: Bool {
        kind == .xpBlock && connectedDevice == nil && status != .demo
    }

    func setOutputs(_ count: Int) {
        guard canChangeOutputs, count == 4 || count == 6 else { return }
        for output in count..<kind.outputs { setUse(.off, of: output) }
        outputs = count
    }

    /// An output that gets another use stops first.
    func setUse(_ use: OutputUse, of output: Int) {
        guard uses[output] != use, possibleUses(of: output).contains(use) else { return }
        waiting[output] = nil
        if speeds[output] != 0 { stop(output) }
        uses[output] = use
    }

    // MARK: Connecting

    func search() {
        guard let link, link.isOn else { return }
        message = nil
        found = []
        status = .searching
        if !pausesSearch { scan() }
        searchTimer?.invalidate()
        searchTimer = makeTimer(after: searchTime) { [weak self] in self?.stopSearching() }
    }

    private func scan() {
        link?.search(for: kind == .poweredUp ? BoxProtocol.PoweredUp.service : nil)
    }

    func stopSearching() {
        searchTimer?.invalidate()
        link?.stopSearching()
        if status == .searching { status = .disconnected }
    }

    func connect(_ box: FoundBox) {
        guard link != nil else { return }
        status = .connecting
        open(box.id)
        let target = box.id
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self, self.status == .connecting, self.connectedDevice == target else { return }
            self.message = String(localized: "Can't connect. Is the box on and the other app closed?")
            self.disconnect()
        }
    }

    private func open(_ device: UUID) {
        searchTimer?.invalidate()
        link?.stopSearching()
        connectedDevice = device
        openingStops = 0
        let command: CBUUID
        switch kind {
        case .poweredUp: command = BoxProtocol.PoweredUp.command
        case .xpBlock: command = BoxProtocol.XPBlock.command
        default: command = BoxProtocol.command
        }
        // An XP Block hub ignores messages without confirmation.
        link?.connect(device, command: command, confirmed: kind.isHub)
    }

    /// Its motors may still run, so the first thing it gets is a stop.
    private func reconnect(_ device: UUID) {
        status = .reconnecting
        open(device)
        reconnectTimer?.invalidate()
        reconnectTimer = makeTimer(after: reconnectTime) { [weak self] in
            guard let self, self.status == .reconnecting else { return }
            self.link?.disconnect()
            self.cleanUp()
            self.status = .disconnected
            self.message = String(localized: "The hub was not found again. If a motor is still running, switch the hub off.")
        }
    }

    private func ready(_ device: UUID) {
        reconnectTimer?.invalidate()
        reconnectTimer = nil
        message = nil
        status = .connected
        lastDevice = device
        stopAll()
        // A hub that hears nothing goes to sleep.
        if kind.isHub { startRepeating() }
    }

    private func connectionLost(_ device: UUID) {
        let ran = speeds.contains { $0 != 0 }
        let onPurpose = closing
        let unheard = unconfirmed > 0 || sendAgain
        // A motor that ran on or never ran: how its switch is now is anyone's guess.
        for output in pulses.keys where !pending.contains(output) { switches[output].position = nil }
        cleanUp()
        if kind.isHub && (ran || (onPurpose && unheard)) {
            message = String(localized: "The connection was lost. Motors may keep running until the app has found the hub again. Switch the hub off if that takes too long.")
        } else if !onPurpose {
            message = String(localized: "The connection to the box was lost")
        }
        if kind.isHub && (!onPurpose || unheard) {
            reconnect(device)
        } else {
            status = .disconnected
        }
    }

    func disconnect() {
        stopAll()
        if status == .demo {
            status = .disconnected
        } else if kind.broadcasts {
            endBroadcast()
        } else if status == .connected {
            guard !closing else { return }
            closing = true
            // Give the stop message a moment to arrive.
            finishDisconnect(after: 0.3, tries: 13)
        } else if connectedDevice != nil {
            link?.disconnect()
            cleanUp()
            status = .disconnected
        }
    }

    /// A hub runs on without a connection, so wait until it has confirmed the stop, but not forever.
    private func finishDisconnect(after delay: TimeInterval, tries: Int) {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, self.closing, self.status == .connected else { return }
            let unheard = self.unconfirmed > 0 || self.sendAgain
            if unheard && tries > 0 { return self.finishDisconnect(after: 0.1, tries: tries - 1) }
            self.link?.disconnect()
            self.cleanUp()
            self.status = .disconnected
            if unheard { self.message = Self.unconfirmedText }
        }
    }

    private static var unconfirmedText: String {
        String(localized: "The box doesn't confirm messages. If a motor is still running, switch the box off.")
    }

    func startDemo() {
        // A hub that may still run has to be stopped first.
        if status == .reconnecting { return }
        stopSearching()
        if kind.broadcasts { endBroadcast() } else if status == .connecting { disconnect() }
        message = nil
        status = .demo
    }

    // MARK: Broadcast boxes

    private func broadcastPacket(speeds: [Int]) -> [CBUUID] {
        kind == .xinlijie ? BoxProtocol.Xinlijie.packet(speeds: speeds)
            : BoxProtocol.ASeries.packet(speeds: speeds)
    }

    private var pairingPacket: [CBUUID] {
        kind == .xinlijie ? BoxProtocol.Xinlijie.pairingPacket : BoxProtocol.ASeries.pairingPacket
    }

    /// Start, or Pair again: sends the pairing packet, then the stop packet, then ready.
    func startBroadcast() {
        guard canPair else { return }
        broadcastRun += 1
        cleanUp()
        message = nil
        status = .pairing
        advertiser.advertise(pairingPacket)
    }

    /// Before the app goes to the background: iOS can't advertise there.
    func leaveForeground() {
        if kind.broadcasts, status == .connected || status == .pairing {
            disconnect()
        } else {
            stopAll()
        }
    }

    /// Advertises the stop packet briefly so the box surely hears it, then goes quiet.
    private func endBroadcast() {
        let wasSending = status == .connected || status == .pairing
        broadcastRun += 1
        cleanUp()
        if status != .demo { status = .disconnected }
        guard wasSending else {
            advertiser.stopAdvertising()
            return
        }
        advertiser.advertise(broadcastPacket(speeds: [0, 0, 0, 0]))
        let run = broadcastRun
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self, self.broadcastRun == run else { return }
            self.advertiser.stopAdvertising()
        }
    }

    private func cleanUp() {
        pairingTimer?.invalidate()
        pairingTimer = nil
        pulses.values.forEach { $0.invalidate() }
        pulses = [:]
        pending = []
        repeating?.invalidate()
        repeating = nil
        reconnectTimer?.invalidate()
        reconnectTimer = nil
        forgetInFlight()
        waiting = [:]
        speeds = standstill
        connectedDevice = nil
        openingStops = 0
        closing = false
        busySince = nil
        unconfirmed = 0
        sendAgain = false
    }

    // MARK: Trains

    /// The chosen speed of a train, -100...100 percent.
    func trainSpeed(_ output: Int) -> Int {
        trains[output].reversed ? -speeds[output] : speeds[output]
    }

    /// Runs the train until it gets another speed; 0 stops it.
    func drive(_ output: Int, at percent: Int) {
        guard canSend, uses[output] == .train else { return }
        let speed = max(-100, min(100, percent)) * (trains[output].reversed ? -1 : 1)
        guard speed != speeds[output] else { return }
        guard speed != 0 else { return stop(output) }
        speeds[output] = speed
        send()
        startRepeating()
    }

    // MARK: Switches

    /// Whether the main screen first asks how the switch is now, instead of throwing it.
    func asksPosition(_ output: Int) -> Bool {
        switches[output].position == nil && speeds[output] == 0
    }

    /// A tap on the main screen. While the position is unknown it only records how the switch is
    /// now: pushing a switch to where it already is can break a gear.
    func tap(_ output: Int, _ position: Position) {
        if asksPosition(output) {
            switches[output].position = position
        } else if switches[output].position != nil, switches[output].canChange(to: position) {
            set(output, to: position)
        }
    }

    /// Runs the motor briefly and then stops it by itself.
    /// The pulse only starts counting once the start message has really been sent.
    func set(_ output: Int, to position: Position) {
        guard canSend, uses[output] == .trackSwitch else { return }
        if let partner = kind.partner(of: output), speeds[partner] != 0 {
            waiting[output] = position
            return
        }
        let trackSwitch = switches[output]
        let forward = (position == .straight) != trackSwitch.reversed
        pulses[output]?.invalidate()
        speeds[output] = Int(trackSwitch.power) * (forward ? 1 : -1)
        chosen[output] = position
        pending.insert(output)
        inFlight.remove(output)
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        // If sending doesn't succeed within a second, the command lapses.
        pulses[output] = makeTimer(after: 1) { [weak self] in
            self?.lapse(output)
        }
        if status == .demo {
            startPulses(pending)
        } else {
            send()
        }
        startRepeating()
    }

    /// Called as soon as a message with the speeds of these outputs has been sent, and confirmed
    /// if the box does that.
    private func startPulses(_ sent: Set<Int>) {
        for output in sent.intersection(pending) {
            pulses[output]?.invalidate()
            switches[output].position = chosen[output]
            pulses[output] = makeTimer(after: switches[output].duration) { [weak self] in
                self?.stop(output)
            }
        }
        pending.subtract(sent)
    }

    /// The box may or may not have heard these, so how the switches are now is unknown.
    private func forgetInFlight() {
        for output in inFlight { switches[output].position = nil }
        inFlight = []
    }

    private func lapse(_ output: Int) {
        guard pending.contains(output) else { return }
        message = String(localized: "The box doesn't respond. \(switches[output].displayName) was not switched.")
        stop(output)
    }

    /// A timer that keeps running while someone scrolls; a plain timer waits then.
    private func makeTimer(after seconds: TimeInterval, repeats: Bool = false,
                           action: @escaping () -> Void) -> Timer {
        let timer = Timer(timeInterval: seconds, repeats: repeats) { _ in action() }
        RunLoop.main.add(timer, forMode: .common)
        return timer
    }

    private func stop(_ output: Int) {
        pulses[output]?.invalidate()
        pulses[output] = nil
        pending.remove(output)
        if inFlight.remove(output) != nil { switches[output].position = nil }
        speeds[output] = 0
        sendStop()
        if let partner = kind.partner(of: output), let position = waiting.removeValue(forKey: partner) {
            set(partner, to: position)
        }
    }

    func stopAll() {
        pulses.values.forEach { $0.invalidate() }
        pulses = [:]
        pending = []
        forgetInFlight()
        waiting = [:]
        speeds = standstill
        sendStop()
    }

    /// Sends the state three times, in case a message gets lost.
    private func sendStop() {
        send()
        for delay in [0.05, 0.15] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.send()
            }
        }
    }

    // The original app repeats commands too; with trains and longer pulses that is safer.
    private func startRepeating() {
        repeating?.invalidate()
        repeating = makeTimer(after: 0.2, repeats: true) { [weak self] in
            guard let self else { return }
            if self.speeds.contains(where: { $0 != 0 }) || (self.kind.isHub && self.status == .connected) {
                self.send()
            } else {
                self.repeating?.invalidate()
                self.repeating = nil
            }
        }
    }

    // MARK: Sending

    private func send() {
        if kind.broadcasts {
            guard status == .connected else { return }
            // Pulses start when the advertiser reports the packet is on the air.
            advertiser.advertise(broadcastPacket(speeds: speeds))
            return
        }
        guard status == .connected, let link else { return }
        guard link.confirms else {
            sendAgain = !link.canWrite
            if !sendAgain {
                messages(speeds).forEach(link.write)
                startPulses(pending)
            }
            return
        }
        // One state at a time, then always the latest.
        if let busySince {
            sendAgain = true
            if Date().timeIntervalSince(busySince) > 2 { message = Self.unconfirmedText }
            return
        }
        sendAgain = false
        busySince = Date()
        inFlight = pending
        let messages = messages(speeds)
        unconfirmed = messages.count
        messages.forEach(link.write)
    }

    private func messages(_ speeds: [Int]) -> [Data] {
        switch kind {
        case .poweredUp: return BoxProtocol.PoweredUp.messages(speeds)
        case .xpBlock: return [BoxProtocol.XPBlock.message(Array(speeds.prefix(outputs)))]
        default: return [BoxProtocol.message(speeds)]
        }
    }
}

// MARK: - Connection

extension MotorBox: BoxLinkDelegate {
    func linkStateChanged(_ state: CBManagerState) {
        if status == .demo { return }
        switch state {
        case .poweredOn:
            if let device = resume {
                resume = nil
                reconnect(device)
            } else {
                status = .disconnected
                search()
            }
        case .poweredOff:
            bluetoothGone(String(localized: "Bluetooth is off"))
        case .unauthorized:
            bluetoothGone(String(localized: "Allow Bluetooth access in Settings"))
        case .unsupported:
            status = .off(String(localized: "No Bluetooth on this device"))
        default:
            break
        }
    }

    private func bluetoothGone(_ reason: String) {
        if kind.isHub, status == .connected || status == .reconnecting { resume = connectedDevice }
        for output in pulses.keys where !pending.contains(output) { switches[output].position = nil }
        cleanUp()
        status = .off(reason)
    }

    func linkFound(_ box: FoundBox) {
        if let i = found.firstIndex(where: { $0.id == box.id }) {
            found[i].signal = box.signal
            found[i].connectable = box.connectable
            // These may arrive later, in the scan response.
            if !box.name.isEmpty { found[i].name = box.name }
            if let data = box.manufacturerData { found[i].manufacturerData = data }
        } else {
            found.append(box)
        }
    }

    func linkOpened(_ device: UUID) {
        guard device == connectedDevice, let link else { return }
        guard kind.isHub else { return ready(device) }
        // A hub that was just switched on ignores everything until it has had a stop.
        let stops = (0..<3).flatMap { _ in messages(standstill) }
        openingStops = stops.count
        stops.forEach(link.write)
    }

    func linkClosed(_ device: UUID) {
        guard device == connectedDevice else { return }
        switch status {
        case .connected:
            connectionLost(device)
        case .reconnecting:
            openingStops = 0
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                guard let self, self.status == .reconnecting, self.connectedDevice == device else { return }
                self.open(device)
            }
        default:
            cleanUp()
            message = String(localized: "Connecting failed")
            status = .disconnected
        }
    }

    func linkWrote(error: Error?) {
        if openingStops > 0 {
            if error != nil, let device = connectedDevice {
                link?.disconnect()
                return linkClosed(device)
            }
            openingStops -= 1
            if openingStops == 0, let device = connectedDevice { ready(device) }
            return
        }
        guard unconfirmed > 0 else { return }
        unconfirmed -= 1
        if let error {
            message = String(localized: "Sending failed: \(error.localizedDescription)")
            // The position of a running switch is now uncertain.
            for output in pulses.keys where !pending.contains(output) { switches[output].position = nil }
            inFlight.forEach(stop)
        }
        guard unconfirmed == 0 else { return }
        busySince = nil
        let confirmed = inFlight
        inFlight = []
        startPulses(confirmed)
        if sendAgain { send() }
    }

    func linkCanWrite() {
        if sendAgain { send() }
    }
}

// MARK: - Advertising

extension MotorBox: AdvertiserDelegate {
    func advertiserDidStart(_ advertiser: Advertiser) {
        switch status {
        case .pairing where pairingTimer == nil:
            let run = broadcastRun
            pairingTimer = makeTimer(after: pairingTime) { [weak self] in
                guard let self, self.broadcastRun == run, self.status == .pairing else { return }
                self.pairingTimer = nil
                self.status = .connected
                self.advertiser.advertise(broadcastPacket(speeds: [0, 0, 0, 0]))
            }
        case .connected:
            startPulses(pending)
        default:
            break
        }
    }

    func advertiser(_ advertiser: Advertiser, failedWith message: String) {
        self.message = String(localized: "Sending failed: \(message)")
        if status == .pairing {
            broadcastRun += 1
            cleanUp()
            advertiser.stopAdvertising()
            status = .disconnected
        }
        // When ready, a pulse that never started lapses by itself.
    }

    func advertiserStateChanged(_ advertiser: Advertiser, state: CBManagerState) {
        guard kind.broadcasts, status != .demo else { return }
        switch state {
        case .poweredOn:
            if case .off = status { status = .disconnected }
        case .poweredOff:
            broadcastRun += 1
            cleanUp()
            status = .off(String(localized: "Bluetooth is off"))
        case .unauthorized:
            broadcastRun += 1
            cleanUp()
            status = .off(String(localized: "Allow Bluetooth access in Settings"))
        case .unsupported:
            broadcastRun += 1
            cleanUp()
            status = .off(String(localized: "No Bluetooth on this device"))
        default:
            break
        }
    }
}
