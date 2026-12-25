import Foundation
import CoreBluetooth

/// Bluetooth-protocol van de "powerbox".
/// Bron: github.com/julienrat/Powerbox_Block (docs/protocole.md)
enum KastProtocol {
    // Let op: afwijkende UUID's (0002 in de derde groep), dus altijd voluit schrijven.
    static let commando = CBUUID(string: "0000FFA1-0002-1000-8000-00805F9B34FB")

    /// Maakt het bericht van 16 bytes. Snelheden zijn -100...100 procent voor A, B, C en D.
    static func bericht(_ snelheden: [Int]) -> Data {
        var b = [UInt8](repeating: 0, count: 16)
        b[0] = 0xFC
        b[1] = 0x0F
        b[2] = 0x01
        for (i, procent) in snelheden.prefix(4).enumerated() {
            let grootte = UInt8(min(100, abs(procent)) * 127 / 100)
            b[3 + i] = procent < 0 && grootte > 0 ? grootte | 0x80 : grootte
        }
        let som = b[0..<15].reduce(0) { $0 + Int($1) }
        b[15] = UInt8(som & 0xFF)
        return Data(b)
    }
}
