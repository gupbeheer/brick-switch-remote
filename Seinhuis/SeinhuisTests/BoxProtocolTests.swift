import Foundation
import Testing
@testable import Seinhuis

/// The connect-mode message: 16 bytes, FC 0F 01, four speeds, 8 zeros, checksum.
struct BoxProtocolTests {
    private func hex(_ speeds: [Int]) -> String {
        BoxProtocol.message(speeds).map { String(format: "%02X", $0) }.joined()
    }

    @Test func stopMessageMatchesDocumentation() {
        #expect(hex([0, 0, 0, 0]) == "FC0F010000000000000000000000000C")
    }

    @Test(arguments: [
        ([100, 0, 0, 0], "FC0F017F00000000000000000000008B"),
        ([-100, 0, 0, 0], "FC0F01FF00000000000000000000000B"),
        ([60, 0, 0, 0], "FC0F014C000000000000000000000058"),
        ([0, -60, 0, 0], "FC0F0100CC00000000000000000000D8"),
        ([100, 100, -100, -100], "FC0F017F7FFFFF000000000000000008"),
    ])
    func speedDirectionAndChecksum(speeds: [Int], expected: String) {
        #expect(hex(speeds) == expected)
    }

    @Test func speedAboveHundredIsClamped() {
        #expect(hex([150, 0, 0, 0]) == hex([100, 0, 0, 0]))
        #expect(hex([0, 0, 0, -250]) == hex([0, 0, 0, -100]))
    }

    @Test func smallestReverseKeepsDirectionBit() {
        // -1% becomes speed 1 with the direction bit: 0x81.
        #expect(BoxProtocol.message([-1, 0, 0, 0])[3] == 0x81)
    }

    @Test func alwaysSixteenBytes() {
        #expect(BoxProtocol.message([]).count == 16)
        #expect(BoxProtocol.message([10, 20, 30, 40, 50]).count == 16)
    }

    @Test func fifthSpeedIsIgnored() {
        #expect(hex([0, 0, 0, 0, 100]) == hex([0, 0, 0, 0]))
    }
}
