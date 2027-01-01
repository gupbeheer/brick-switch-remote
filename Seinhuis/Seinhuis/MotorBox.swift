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
    let device: CBPeripheral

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

    static func displayName(name: String, id: UUID) -> String {
        name.isEmpty ? String(localized: "Nameless (\(String(id.uuidString.prefix(4))))") : name
    }
}

/// One motor box: its settings, its connection, and its trains and switches.
final class MotorBox: NSObject, ObservableObject, Identifiable {
    enum Status: Equatable {
        case off(String)
        case disconnected, searching, connecting, connected, pairing, demo
    }

    @Published private(set) var status: Status = .disconnected
    @Published private(set) var found: [FoundBox] = []
    @Published private(set) var speeds = [0, 0, 0, 0]
    @Published var message: String?
    @Published var showAll = false
    let id: UUID
    let kind: BoxKind
    /// The user's own name; empty = the name of the kind.
    @Published var name: String { didSet { settingsChanged?() } }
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
        settings.uses = uses
        settings.switches = switches
        settings.trains = trains
        settings.device = lastDevice
        return settings
    }

    var displayName: String { name.trimmingCharacters(in: .whitespaces).isEmpty ? kind.name : name }

    var canSend: Bool { status == .connected || status == .demo }

    /// The Bluetooth device it is connected or connecting to.
    var connectedDevice: UUID? { device?.identifier }

    /// A broadcast box switches itself off when it hears nothing for a while, and iOS stops
    /// advertising when the screen locks. So keep the screen on while pairing or ready. Any box
    /// stops its trains when the screen locks, so also while one runs.
    var keepsScreenOn: Bool {
        if kind.broadcasts { return status == .pairing || status == .connected }
        return status == .connected && uses.indices.contains { uses[$0] == .train && speeds[$0] != 0 }
    }

    /// Not while something runs: during pairing the box would hear no Stop.
    var canPair: Bool { kind.broadcasts && speeds.allSatisfy { $0 == 0 } }

    /// Only for a box that accepts a connection.
    private var central: CBCentralManager?
    private var device: CBPeripheral?
    private var channel: CBCharacteristic?
    private var pulses: [Int: Timer] = [:]
    /// Outputs whose start message has not been sent yet.
    private var pending: Set<Int> = []
    private var chosen: [Int: Position] = [:]
    private var repeating: Timer?
    private var busySince: Date?
    private var sendAgain = false
    private var disconnectedOnPurpose = false
    private let advertiser: Advertiser
    private let pairingTime: TimeInterval
    private var pairingTimer: Timer?
    /// Changes with every Start and stop, so a delayed step of an old one does nothing.
    private var broadcastRun = 0

    /// `pairingTime`: how long the pairing packet is sent after Start.
    init(settings: BoxSettings, advertiser: Advertiser, pairingTime: TimeInterval = 3.5) {
        id = settings.id
        kind = settings.kind
        name = settings.name
        uses = settings.uses
        switches = settings.switches
        trains = settings.trains
        lastDevice = settings.device
        self.advertiser = advertiser
        self.pairingTime = pairingTime
        super.init()
        if kind.broadcasts {
            advertiser.delegate = self
        } else {
            central = CBCentralManager(delegate: self, queue: .main)
        }
    }

    /// An output that gets another use stops first.
    func setUse(_ use: OutputUse, of output: Int) {
        guard uses[output] != use else { return }
        if speeds[output] != 0 { stop(output) }
        uses[output] = use
    }

    // MARK: Connecting

    func search() {
        guard let central, central.state == .poweredOn else { return }
        message = nil
        found = []
        status = .searching
        central.scanForPeripherals(withServices: nil)
    }

    func stopSearching() {
        central?.stopScan()
        if status == .searching { status = .disconnected }
    }

    func connect(_ box: FoundBox) {
        guard let central else { return }
        central.stopScan()
        disconnectedOnPurpose = false
        status = .connecting
        device = box.device
        box.device.delegate = self
        central.connect(box.device)
        let target = box.id
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self, self.status == .connecting, self.device?.identifier == target else { return }
            self.message = String(localized: "Can't connect. Is the box on and the other app closed?")
            self.disconnect()
        }
    }

    func disconnect() {
        stopAll()
        disconnectedOnPurpose = true
        if status == .demo {
            status = .disconnected
        } else if kind.broadcasts {
            endBroadcast()
        } else if let device {
            // Give the stop message a moment to arrive.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self else { return }
                self.central?.cancelPeripheralConnection(device)
                if self.device === device {
                    self.cleanUp()
                    if self.central?.state == .poweredOn { self.status = .disconnected }
                }
            }
        }
    }

    func startDemo() {
        stopSearching()
        if kind.broadcasts { endBroadcast() }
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
        speeds = [0, 0, 0, 0]
        channel = nil
        device = nil
        busySince = nil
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
        let trackSwitch = switches[output]
        let forward = (position == .straight) != trackSwitch.reversed
        pulses[output]?.invalidate()
        speeds[output] = Int(trackSwitch.power) * (forward ? 1 : -1)
        chosen[output] = position
        pending.insert(output)
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        // If sending doesn't succeed within a second, the command lapses.
        pulses[output] = makeTimer(after: 1) { [weak self] in
            self?.lapse(output)
        }
        if status == .demo {
            startPulses()
        } else {
            send()
        }
        startRepeating()
    }

    /// Called as soon as a message with the latest speeds has been sent.
    private func startPulses() {
        for output in pending {
            pulses[output]?.invalidate()
            switches[output].position = chosen[output]
            pulses[output] = makeTimer(after: switches[output].duration) { [weak self] in
                self?.stop(output)
            }
        }
        pending = []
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
        speeds[output] = 0
        sendStop()
    }

    func stopAll() {
        pulses.values.forEach { $0.invalidate() }
        pulses = [:]
        pending = []
        speeds = [0, 0, 0, 0]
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
            if self.speeds.contains(where: { $0 != 0 }) {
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
        guard status == .connected, let device, let channel else { return }
        let data = BoxProtocol.message(speeds)
        if channel.properties.contains(.writeWithoutResponse) {
            if device.canSendWriteWithoutResponse {
                sendAgain = false
                device.writeValue(data, for: channel, type: .withoutResponse)
                startPulses()
            } else {
                sendAgain = true
            }
            return
        }
        // With response: one message at a time, then always the latest state.
        if let busySince {
            sendAgain = true
            if Date().timeIntervalSince(busySince) > 2 {
                message = String(localized: "The box doesn't confirm messages. If a motor is still running, switch the box off.")
            }
            return
        }
        sendAgain = false
        busySince = Date()
        device.writeValue(data, for: channel, type: .withResponse)
        startPulses()
    }
}

// MARK: - Bluetooth

extension MotorBox: CBCentralManagerDelegate, CBPeripheralDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if status == .demo { return }
        switch central.state {
        case .poweredOn:
            status = .disconnected
            search()
        case .poweredOff:
            cleanUp()
            status = .off(String(localized: "Bluetooth is off"))
        case .unauthorized:
            cleanUp()
            status = .off(String(localized: "Allow Bluetooth access in Settings"))
        case .unsupported:
            status = .off(String(localized: "No Bluetooth on this device"))
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = FoundBox.cleanName(advertised: advertisementData[CBAdvertisementDataLocalNameKey] as? String,
                                      known: peripheral.name)
        // If the key is missing, iOS treats the device as connectable.
        let connectable = (advertisementData[CBAdvertisementDataIsConnectable] as? Bool) ?? true
        if let i = found.firstIndex(where: { $0.id == peripheral.identifier }) {
            found[i].signal = RSSI.intValue
            found[i].connectable = connectable
            // The name may arrive later, in the scan response.
            if !name.isEmpty { found[i].name = name }
        } else {
            found.append(FoundBox(id: peripheral.identifier, name: name, signal: RSSI.intValue,
                                  connectable: connectable, device: peripheral))
        }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral,
                        error: Error?) {
        #if DEBUG
        print("[Seinhuis] connecting to \(peripheral.identifier) failed: \(error.map { "\($0)" } ?? "-")")
        #endif
        cleanUp()
        message = String(localized: "Connecting failed")
        status = .disconnected
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                        error: Error?) {
        guard peripheral.identifier == device?.identifier else { return }
        cleanUp()
        if !disconnectedOnPurpose { message = String(localized: "The connection to the box was lost") }
        if central.state == .poweredOn { status = .disconnected }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for service in peripheral.services ?? [] {
            peripheral.discoverCharacteristics(nil, for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService,
                    error: Error?) {
        for characteristic in service.characteristics ?? [] where characteristic.uuid == BoxProtocol.command {
            channel = characteristic
            message = nil
            status = .connected
            lastDevice = peripheral.identifier
            stopAll()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic,
                    error: Error?) {
        busySince = nil
        if let error {
            message = String(localized: "Sending failed: \(error.localizedDescription)")
            // The position of a running switch is now uncertain.
            for output in pulses.keys where !pending.contains(output) {
                switches[output].position = nil
            }
        }
        if sendAgain { send() }
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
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
            startPulses()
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
