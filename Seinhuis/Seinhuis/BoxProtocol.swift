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
        static let outputs = 4

        /// The eight data UUIDs of the stop packet. The high byte of UUID 6 carries A and B, the
        /// low byte of UUID 7 C and D (C and D were worked out from the packet, not captured; they work on the real box).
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

        /// Speeds in percent for A, B, C and D.
        static func packet(speeds: [Int]) -> [CBUUID] {
            var steps = (0..<outputs).map { i in
                let percent = i < speeds.count ? speeds[i] : 0
                return percent.signum() * step(percent: percent)
            }
            var packet = build(steps)
            // iOS drops repeated UUIDs, which would break the packet. A few combinations of
            // speeds with C or D give one; then the last running output goes one step slower.
            while Set(packet).count < packet.count, let last = steps.lastIndex(where: { $0 != 0 }) {
                steps[last] -= steps[last].signum()
                packet = build(steps)
            }
            return packet
        }

        /// Per output a signed step; on the air it is the forward bit 8 plus the step.
        private static func build(_ steps: [Int]) -> [CBUUID] {
            let nibble = steps.map { UInt16($0 > 0 ? $0 | 0x8 : -$0) }
            var data = stopData
            data[5] ^= (nibble[0] << 4 | nibble[1]) << 8
            data[6] ^= nibble[2] << 4 | nibble[3]
            return finish(data)
        }

        private static func finish(_ data: [UInt16]) -> [CBUUID] {
            BoxProtocol.uuids(data + [BoxProtocol.checksum(data) ^ 0x919C])
        }
    }

    /// The box of the "新立捷" (Xinlijie) app. Like the A Series it only listens to
    /// advertisements, but with thirteen UUIDs and a full byte of speed per output.
    /// Reverse-engineered from captures of that app.
    enum Xinlijie {
        /// A, B, C and D are channels 1 to 4 of the six in the packet.
        static let outputs = 4

        /// Sent for a few seconds after "Start" so the box binds to this phone.
        static let pairingPacket = BoxProtocol.uuids([
            0x08F9, 0xE249, 0x5AC7, 0x7C44, 0x9BCB, 0x8AEC, 0xB96D, 0xDFB5, 0x3125,
            0x1312, 0x1514, 0x1716, 0x1918,
        ])

        /// Speeds in percent for A, B, C and D.
        static func packet(speeds: [Int]) -> [CBUUID] {
            var steps = (0..<outputs).map { speed(percent: $0 < speeds.count ? speeds[$0] : 0) }
            var packet = build(steps)
            // iOS drops repeated UUIDs, which would break the packet. A few combinations of
            // speeds give one; then the last running output goes one step (of 127) slower.
            while Set(packet).count < packet.count, let last = steps.lastIndex(where: { $0 != 0 }) {
                steps[last] -= steps[last].signum()
                packet = build(steps)
            }
            return BoxProtocol.uuids(packet)
        }

        /// Percent to -127...127.
        static func speed(percent: Int) -> Int { max(-100, min(100, percent)) * 127 / 100 }

        /// On the air a speed is 0x80 + speed, scrambled by XOR with a fixed byte per output.
        private static func build(_ steps: [Int]) -> [UInt16] {
            let mask: [UInt16] = [0x0A, 0xED, 0x39, 0x35]
            let byte = zip(steps, mask).map { UInt16(0x80 + $0) ^ $1 }
            let data: [UInt16] = [
                0x08F9, 0xE249, 0x5AC7, 0x7C44, 0x9B53,
                byte[0] << 8 | 0xEC, byte[2] << 8 | byte[1], 0x0300 | byte[3], 0xA92D,
            ]
            return data + [BoxProtocol.checksum(data) ^ 0xDA20, 0x1514, 0x1716, 0x1918]
        }
    }

    /// CRC-16 (poly 0x1021, reflected, init 0) over the bytes as sent (little-endian).
    /// Each box kind XORs it with its own constant.
    private static func checksum(_ data: [UInt16]) -> UInt16 {
        var crc: UInt16 = 0
        for value in data {
            for byte in [UInt8(value & 0xFF), UInt8(value >> 8)] {
                crc ^= UInt16(byte)
                for _ in 0..<8 { crc = crc & 1 != 0 ? (crc >> 1) ^ 0x8408 : crc >> 1 }
            }
        }
        return crc
    }

    private static func uuids(_ values: [UInt16]) -> [CBUUID] {
        values.map { CBUUID(string: String(format: "%04X", $0)) }
    }
}
