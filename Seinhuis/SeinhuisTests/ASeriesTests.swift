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

    @Test func outputsCAndDAreIgnored() {
        #expect(hex(BoxProtocol.ASeries.packet(speeds: [0, 0, 100, -100])) == stop)
    }

    /// iOS drops repeated service UUIDs, so a packet with two equal ones would arrive broken.
    @Test func noDuplicateUUIDs() {
        for a in stride(from: -100, through: 100, by: 1) {
            for b in [-100, -72, -43, -1, 0, 1, 43, 72, 100] {
                let packet = hex(BoxProtocol.ASeries.packet(speeds: [a, b]))
                #expect(Set(packet).count == 9, "duplicate in \(packet) for \(a), \(b)")
            }
        }
    }
}
