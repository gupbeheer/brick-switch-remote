import Foundation
import CoreBluetooth

/// Bluetooth protocol of the "powerbox" motor box (connect mode).
/// Source: github.com/julienrat/Powerbox_Block (docs/protocole.md)
enum BoxProtocol {
    // Note: non-standard UUIDs (0002 in the third group), so always write them in full.
    static let command = CBUUID(string: "0000FFA1-0002-1000-8000-00805F9B34FB")

    /// Builds the 16-byte message. Speeds are -100...100 percent for A, B, C and D.
    static func message(_ speeds: [Int]) -> Data {
        var b = [UInt8](repeating: 0, count: 16)
        b[0] = 0xFC
        b[1] = 0x0F
        b[2] = 0x01
        for (i, percent) in speeds.prefix(4).enumerated() {
            let size = UInt8(min(100, abs(percent)) * 127 / 100)
            b[3 + i] = percent < 0 && size > 0 ? size | 0x80 : size
        }
        let sum = b[0..<15].reduce(0) { $0 + Int($1) }
        b[15] = UInt8(sum & 0xFF)
        return Data(b)
    }

    /// The "A Serial" box (Power Box app: series A). It accepts no connection; it listens to
    /// Bluetooth advertisements carrying nine 16-bit service UUIDs. Reverse-engineered from
    /// captures of the Power Box app; see docs/specs/2026-12-25-english-i18n-a-series-design.md.
    enum ASeries {
        /// Outputs this box has: A and B.
        static let outputs = 2

        /// The eight data UUIDs of the stop packet. UUID 6 carries the command.
        private static let stopData: [UInt16] = [0x19C8, 0xB401, 0x4230, 0xFA27, 0x21C7, 0x94D2, 0x0ABE, 0x86ED]
        private static let pairingData: [UInt16] = [0x19C8, 0xB401, 0x4230, 0xFA27, 0x2123, 0x14D2, 0x8A3E, 0x62ED]

        /// Sent for a few seconds after "Start" so the box binds to this phone.
        static let pairingPacket = finish(pairingData)

        /// The box has eight speed steps per direction: 0 (stop) to 7.
        /// Any speed other than 0 gives at least step 1.
        static func step(percent: Int) -> Int {
            let size = min(100, abs(percent))
            guard size > 0 else { return 0 }
            return max(1, min(7, Int((Double(size) * 7 / 100).rounded())))
        }

        /// Speeds in percent for A and B; C and D are ignored.
        static func packet(speeds: [Int]) -> [CBUUID] {
            func nibble(_ i: Int) -> UInt8 {
                let percent = i < speeds.count ? speeds[i] : 0
                let s = UInt8(step(percent: percent))
                return s > 0 && percent > 0 ? s | 0x8 : s
            }
            let command = nibble(0) << 4 | nibble(1)
            var data = stopData
            data[5] = UInt16(0x94 ^ command) << 8 | (data[5] & 0x00FF)
            return finish(data)
        }

        /// Adds the checksum UUID: CRC-16 (poly 0x1021, reflected, init 0) over the 16 data
        /// bytes as sent (little-endian), XOR 0x919C.
        private static func finish(_ data: [UInt16]) -> [CBUUID] {
            var crc: UInt16 = 0
            for value in data {
                for byte in [UInt8(value & 0xFF), UInt8(value >> 8)] {
                    crc ^= UInt16(byte)
                    for _ in 0..<8 { crc = crc & 1 != 0 ? (crc >> 1) ^ 0x8408 : crc >> 1 }
                }
            }
            return (data + [crc ^ 0x919C]).map { CBUUID(string: String(format: "%04X", $0)) }
        }
    }
}
