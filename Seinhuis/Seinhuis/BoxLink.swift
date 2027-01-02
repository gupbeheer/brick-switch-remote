import CoreBluetooth
import Foundation

/// The Bluetooth connection of one box. A fake one in tests.
protocol BoxLink: AnyObject {
    var delegate: BoxLinkDelegate? { get set }
    /// Bluetooth on and allowed.
    var isOn: Bool { get }
    /// nil = all devices.
    func search(for service: CBUUID?)
    func stopSearching()
    /// Keeps trying until it succeeds or `disconnect` is called. With `confirmed` the device has to
    /// confirm every message; otherwise only if it accepts no others.
    func connect(_ device: UUID, command: CBUUID, confirmed: Bool)
    func disconnect()
    /// Whether the box confirms each message (`linkWrote`).
    var confirms: Bool { get }
    /// Only without confirmation: false while the phone has too much waiting; `linkCanWrite` follows.
    var canWrite: Bool { get }
    func write(_ data: Data)
}

protocol BoxLinkDelegate: AnyObject {
    func linkStateChanged(_ state: CBManagerState)
    func linkFound(_ box: FoundBox)
    /// Connected, and ready for messages.
    func linkOpened(_ device: UUID)
    /// Connecting failed, or the connection was lost.
    func linkClosed(_ device: UUID)
    func linkWrote(error: Error?)
    func linkCanWrite()
}

final class BluetoothLink: NSObject, BoxLink {
    weak var delegate: BoxLinkDelegate?
    private var central: CBCentralManager!
    /// iOS forgets devices nobody holds on to.
    private var seen: [UUID: CBPeripheral] = [:]
    private var device: CBPeripheral?
    private var command: CBUUID?
    private var confirmed = false
    private var channel: CBCharacteristic?

    override init() {
        super.init()
        central = CBCentralManager(delegate: self, queue: .main)
    }

    var isOn: Bool { central.state == .poweredOn }

    func search(for service: CBUUID?) {
        // Duplicates are off, but a name that comes later is still reported.
        central.scanForPeripherals(withServices: service.map { [$0] })
    }

    func stopSearching() { central.stopScan() }

    func connect(_ id: UUID, command: CBUUID, confirmed: Bool) {
        guard let found = seen[id] ?? central.retrievePeripherals(withIdentifiers: [id]).first else {
            DispatchQueue.main.async { [weak self] in self?.delegate?.linkClosed(id) }
            return
        }
        seen[id] = found
        self.command = command
        self.confirmed = confirmed
        channel = nil
        device = found
        found.delegate = self
        central.connect(found)
    }

    func disconnect() {
        guard let device else { return }
        self.device = nil
        channel = nil
        if isOn { central.cancelPeripheralConnection(device) }
    }

    private var writeType: CBCharacteristicWriteType {
        guard let channel, !confirmed, channel.properties.contains(.writeWithoutResponse) else { return .withResponse }
        return .withoutResponse
    }
    var confirms: Bool { writeType == .withResponse }
    var canWrite: Bool { confirms || device?.canSendWriteWithoutResponse == true }

    func write(_ data: Data) {
        guard let device, let channel else { return }
        device.writeValue(data, for: channel, type: writeType)
    }
}

extension BluetoothLink: CBCentralManagerDelegate, CBPeripheralDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state != .poweredOn {
            // These objects no longer work when Bluetooth comes back.
            seen = [:]
            device = nil
            channel = nil
        }
        delegate?.linkStateChanged(central.state)
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        seen[peripheral.identifier] = peripheral
        let name = FoundBox.cleanName(advertised: advertisementData[CBAdvertisementDataLocalNameKey] as? String,
                                      known: peripheral.name)
        // If the key is missing, iOS treats the device as connectable.
        let connectable = (advertisementData[CBAdvertisementDataIsConnectable] as? Bool) ?? true
        delegate?.linkFound(FoundBox(id: peripheral.identifier, name: name, signal: RSSI.intValue,
                                     connectable: connectable,
                                     manufacturerData: advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data))
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        guard peripheral === device else { return central.cancelPeripheralConnection(peripheral) }
        peripheral.discoverServices(nil)
        // A box that connects but never shows its command channel.
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self, weak peripheral] in
            guard let self, let peripheral, peripheral === self.device, self.channel == nil,
                  peripheral.state == .connected else { return }
            central.cancelPeripheralConnection(peripheral)
        }
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral,
                        error: Error?) {
        #if DEBUG
        print("[Seinhuis] connecting to \(peripheral.identifier) failed: \(error.map { "\($0)" } ?? "-")")
        #endif
        closed(peripheral)
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                        error: Error?) {
        closed(peripheral)
    }

    private func closed(_ peripheral: CBPeripheral) {
        guard peripheral === device else { return }
        device = nil
        channel = nil
        delegate?.linkClosed(peripheral.identifier)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for service in peripheral.services ?? [] {
            peripheral.discoverCharacteristics(nil, for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService,
                    error: Error?) {
        guard peripheral === device, channel == nil,
              let found = service.characteristics?.first(where: { $0.uuid == command }) else { return }
        channel = found
        // Powered Up hubs report on the same channel, and the libraries that drive them listen to it.
        if found.properties.contains(.notify) { peripheral.setNotifyValue(true, for: found) }
        delegate?.linkOpened(peripheral.identifier)
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic,
                    error: Error?) {
        guard peripheral === device else { return }
        delegate?.linkWrote(error: error)
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        guard peripheral === device else { return }
        delegate?.linkCanWrite()
    }
}
