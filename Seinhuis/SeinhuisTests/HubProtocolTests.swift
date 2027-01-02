import Foundation
import Testing
@testable import Seinhuis

private func hex(_ data: Data) -> String { data.map { String(format: "%02X", $0) }.joined(separator: " ") }

/// The same bytes as in `jmc.test.ts` of Seinhuis TMS, which drives a real XC-5 with them.
struct XPBlockProtocolTests {
    // The first two were captured from the original app.
    @Test(arguments: [
        ([0, 0, 0, 0], "5A 6B 02 00 05 00 00 00 00 01 CD"),
        ([0, 0, 100, 0], "5A 6B 02 00 05 00 00 01 FF 01 CD"),
        ([100, 0, 0, 0], "5A 6B 02 00 05 01 FF 00 00 01 CD"),
        ([-100, 0, 0, 0], "5A 6B 02 00 05 02 FF 00 00 01 CE"),
        ([0, 100, 0, 0], "5A 6B 02 00 05 04 FF 00 00 01 D0"),
        ([0, 0, 0, -100], "5A 6B 02 00 05 00 00 08 FF 01 D4"),
        ([20, -60, 0, 0], "5A 6B 02 00 05 09 99 00 00 01 6F"),
        ([250, 0, 0, 0], "5A 6B 02 00 05 01 FF 00 00 01 CD"),
        ([0, 0, 0, 0, 100, -20], "5A 6B 02 00 08 00 00 00 00 01 09 FF 33 0B"),
        ([100, 0, 0, 0, 0, 0], "5A 6B 02 00 08 01 FF 00 00 01 00 00 00 D0"),
    ])
    func message(speeds: [Int], expected: String) {
        #expect(hex(BoxProtocol.XPBlock.message(speeds)) == expected)
    }
}

struct PoweredUpProtocolTests {
    @Test func oneMessagePerOutput() {
        #expect(BoxProtocol.PoweredUp.messages([60, -60]).map(hex) ==
                ["08 00 81 00 10 51 00 3C", "08 00 81 01 10 51 00 C4"])
        #expect(BoxProtocol.PoweredUp.messages([0, 200]).map(hex) ==
                ["08 00 81 00 10 51 00 00", "08 00 81 01 10 51 00 64"])
    }

    @Test func remoteControlsAreNotHubs() {
        func drives(_ type: UInt8) -> Bool {
            BoxProtocol.PoweredUp.drivesMotors(manufacturerData: Data([0x97, 0x03, 0x00, type, 0x00]))
        }
        #expect(drives(0x41))
        #expect(!drives(0x42))
        #expect(!drives(0x43))
        #expect(BoxProtocol.PoweredUp.drivesMotors(manufacturerData: nil))
    }
}
