import CoreBluetooth
import Foundation

extension BoxProtocol {
    /// Powered Up hubs (the "LEGO Wireless Protocol"). Same messages as Seinhuis TMS sends.
    enum PoweredUp {
        static let service = CBUUID(string: "00001623-1212-EFDE-1623-785FEABCD123")
        static let command = CBUUID(string: "00001624-1212-EFDE-1623-785FEABCD123")

        /// One message per output: length, hub 0, "port output command", port, run at once (0x10),
        /// direct write (0x51) to mode 0, and the power as a signed byte.
        static func messages(_ speeds: [Int]) -> [Data] {
            speeds.prefix(2).enumerated().map { port, percent in
                let power = Int8(max(-100, min(100, percent)))
                return Data([8, 0, 0x81, UInt8(port), 0x10, 0x51, 0, UInt8(bitPattern: power)])
            }
        }

        /// Remote controls and figures use the same service, but drive no motors.
        static func drivesMotors(manufacturerData: Data?) -> Bool {
            guard let bytes = manufacturerData.map([UInt8].init), bytes.count > 3 else { return true }
            return bytes[3] != 0x42 && bytes[3] != 0x43
        }
    }

    /// JG_JMC hubs (XP Block app, such as the XC-5). Same messages as `jmc.ts` in Seinhuis TMS, which
    /// has the sources. A and B share one speed, as do C and D.
    enum XPBlock {
        static let namePrefix = "JG_JMC"
        static let command = CBUUID(string: "FFF2")

        /// Four or six speeds, as the hub has outputs. The hub does not tell which; the command for
        /// four, even a stop, can start E and F of a hub with six.
        static func message(_ speeds: [Int]) -> Data {
            let (dirAB, speedAB) = pair(speeds[0], speeds[1])
            let (dirCD, speedCD) = pair(speeds[2], speeds[3])
            let six = speeds.count > 4
            var bytes: [UInt8] = [0x5A, 0x6B, 0x02, 0x00, six ? 8 : 5, dirAB, speedAB, dirCD, speedCD, 0x01]
            if six { bytes += [pair(speeds[4], speeds[5]).0, size(speeds[4]), size(speeds[5])] }
            return Data(bytes + [bytes.reduce(0, &+)])
        }

        private static func size(_ percent: Int) -> UInt8 {
            UInt8((Double(min(100, abs(percent))) * 255 / 100).rounded())
        }

        /// Direction bits and the shared speed of two outputs; the higher speed wins.
        private static func pair(_ first: Int, _ second: Int) -> (UInt8, UInt8) {
            var direction: UInt8 = 0
            if first != 0 { direction |= first > 0 ? 1 : 2 }
            if second != 0 { direction |= second > 0 ? 4 : 8 }
            return (direction, max(size(first), size(second)))
        }
    }
}
