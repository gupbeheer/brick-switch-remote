import Foundation
import CoreBluetooth

// Logs Bluetooth advertisements, only when their content changes.
// Usage: scanner [minimum RSSI, default -65]
setvbuf(stdout, nil, _IOLBF, 0)
let minRSSI = Int(CommandLine.arguments.dropFirst().first ?? "") ?? -65
let clock = DateFormatter(); clock.dateFormat = "HH:mm:ss.SSS"

func hex(_ d: Data) -> String { d.map { String(format: "%02X", $0) }.joined() }

final class Scanner: NSObject, CBCentralManagerDelegate {
    var central: CBCentralManager!
    var last: [UUID: String] = [:]
    override init() { super.init(); central = CBCentralManager(delegate: self, queue: .main) }

    func centralManagerDidUpdateState(_ c: CBCentralManager) {
        print("\(clock.string(from: Date())) Bluetooth state \(c.state.rawValue) (5 = on)")
        if c.state == .poweredOn {
            c.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])
            print("Scanning, only signals stronger than \(minRSSI) dBm.")
        }
    }

    func centralManager(_ c: CBCentralManager, didDiscover p: CBPeripheral,
                        advertisementData a: [String: Any], rssi: NSNumber) {
        guard rssi.intValue > minRSSI, rssi.intValue != 127 else { return }
        var parts: [String] = []
        if let n = a[CBAdvertisementDataLocalNameKey] as? String { parts.append("name=\(n)") }
        if let u = a[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID], !u.isEmpty {
            parts.append("services=[\(u.map(\.uuidString).joined(separator: ", "))]")
        }
        if let u = a[CBAdvertisementDataOverflowServiceUUIDsKey] as? [CBUUID], !u.isEmpty {
            parts.append("overflow=[\(u.map(\.uuidString).joined(separator: ", "))]")
        }
        if let u = a[CBAdvertisementDataSolicitedServiceUUIDsKey] as? [CBUUID], !u.isEmpty {
            parts.append("solicited=[\(u.map(\.uuidString).joined(separator: ", "))]")
        }
        if let m = a[CBAdvertisementDataManufacturerDataKey] as? Data { parts.append("manufacturer=\(hex(m))") }
        if let s = a[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data], !s.isEmpty {
            parts.append("servicedata=[\(s.map { "\($0.key.uuidString):\(hex($0.value))" }.sorted().joined(separator: ", "))]")
        }
        if let t = a[CBAdvertisementDataTxPowerLevelKey] as? NSNumber { parts.append("tx=\(t)") }
        if let v = a[CBAdvertisementDataIsConnectable] as? Bool { parts.append("connectable=\(v)") }
        let content = parts.joined(separator: " ")
        guard last[p.identifier] != content else { return }
        last[p.identifier] = content
        print("\(clock.string(from: Date())) \(p.identifier.uuidString.prefix(8)) rssi=\(rssi) \(content.isEmpty ? "(empty)" : content)")
    }
}

let scanner = Scanner()
RunLoop.main.run()
