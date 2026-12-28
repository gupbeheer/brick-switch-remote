import CoreBluetooth
import Testing
@testable import Seinhuis

/// A Series broadcast packets, checked against advertisements captured from the Power Box app.
struct ASeriesTests {
    private func hex(_ uuids: [CBUUID]) -> [String] { uuids.map(\.uuidString) }

    private let stop = ["19C8", "B401", "4230", "FA27", "21C7", "94D2", "0ABE", "86ED", "E3F9"]

    @Test func stopPacket() {
        #expect(hex(BoxProtocol.ASeries.packet(speeds: [0, 0, 0, 0])) == stop)
    }

    @Test func pairingPacketMatchesCapture() {
        #expect(hex(BoxProtocol.ASeries.pairingPacket)
                == ["19C8", "B401", "4230", "FA27", "2123", "14D2", "8A3E", "62ED", "E739"])
    }

    /// Speeds → captured UUID 6 (command) and UUID 9 (checksum).
    @Test(arguments: [
        ([100, 0], "64D2", "7C5F"),
        ([-72, 0], "C4D2", "969B"),
        ([-100, 0], "E4D2", "F60A"),
        ([0, 100], "9BD2", "8905"),
        ([0, -100], "93D2", "D325"),
        ([29, 0], "34D2", "093D"),
        ([43, 0], "24D2", "BD7D"),
        ([57, 0], "54D2", "A88E"),
        ([86, 0], "74D2", "C81F"),
    ])
    func capturedCommands(speeds: [Int], command: String, checksum: String) {
        let packet = hex(BoxProtocol.ASeries.packet(speeds: speeds))
        #expect(packet[5] == command)
        #expect(packet[8] == checksum)
        #expect(Array(packet[0..<5]) == Array(stop[0..<5]))
        #expect(Array(packet[6..<8]) == Array(stop[6..<8]))
    }

    @Test(arguments: [(0, 0), (1, 1), (-1, 1), (60, 4), (100, 7), (150, 7), (-72, 5)])
    func steps(percent: Int, step: Int) {
        #expect(BoxProtocol.ASeries.step(percent: percent) == step)
    }

    /// C and D were not captured but worked out from the stop packet; they work on the real box.
    @Test func outputsCAndD() {
        #expect(hex(BoxProtocol.ASeries.packet(speeds: [0, 0, -60, 0]))[6] == "0AFE")
        #expect(hex(BoxProtocol.ASeries.packet(speeds: [0, 0, 0, 100]))[6] == "0AB1")
        let both = hex(BoxProtocol.ASeries.packet(speeds: [60, 0, 0, -60]))
        #expect(Array(both[0..<8]) == ["19C8", "B401", "4230", "FA27", "21C7", "54D2", "0ABA", "86ED"])
    }

    /// C alone at full speed forward would repeat a UUID, so it goes at step 6.
    @Test func fullSpeedOnCGoesOneStepSlower() {
        #expect(BoxProtocol.ASeries.packet(speeds: [0, 0, 100, 0]) == BoxProtocol.ASeries.packet(speeds: [0, 0, 86, 0]))
    }

    /// iOS drops repeated service UUIDs, so a packet with two equal ones would arrive broken.
    @Test func noDuplicateUUIDs() {
        // One percentage for each of the 15 speeds.
        let speeds = (-7...7).map { Int((Double($0) * 100 / 7).rounded()) }
        var repeated: [[Int]] = []
        for a in speeds { for b in speeds { for c in speeds { for d in speeds {
            let packet = BoxProtocol.ASeries.packet(speeds: [a, b, c, d])
            if Set(packet).count != 9 { repeated.append([a, b, c, d]) }
        } } } }
        #expect(repeated.isEmpty)
    }
}
