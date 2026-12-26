import CoreBluetooth
import Foundation
import Testing
@testable import Seinhuis

/// Xinlijie packets, checked against advertisements captured from the 新立捷 app.
@MainActor
@Suite(.serialized)
struct XinlijieTests {
    private func hex(_ uuids: [CBUUID]) -> [String] { uuids.map(\.uuidString) }

    /// Speeds → captured UUID 6 (A), 7 (C and B), 8 (D) and 10 (checksum).
    private static let captures: [([Int], [String])] = [
        ([0, 0, 0, 0], ["8AEC", "B96D", "03B5", "AAEE"]),
        ([100, 0, 0, 0], ["F5EC", "B96D", "03B5", "A256"]),
        ([-100, 0, 0, 0], ["0BEC", "B96D", "03B5", "B326"]),
        ([-60, 0, 0, 0], ["3EEC", "B96D", "03B5", "95CF"]),
        ([30, 0, 0, 0], ["ACEC", "B96D", "03B5", "91A0"]),
        ([0, 87, 0, 0], ["8AEC", "B903", "03B5", "14FD"]),
        ([0, 15, 0, 0], ["8AEC", "B97E", "03B5", "E423"]),
        ([0, 0, 100, 0], ["8AEC", "C66D", "03B5", "D5E1"]),
        ([0, 0, -95, 0], ["8AEC", "316D", "03B5", "7A9B"]),
        ([0, 0, 0, 100], ["8AEC", "B96D", "03CA", "4252"]),
        ([0, 0, 0, -77], ["8AEC", "B96D", "032A", "F6D8"]),
    ]

    @Test(arguments: captures)
    func capturedCommands(speeds: [Int], captured: [String]) {
        #expect(hex(BoxProtocol.Xinlijie.packet(speeds: speeds))
                == ["08F9", "E249", "5AC7", "7C44", "9B53", captured[0], captured[1], captured[2],
                    "A92D", captured[3], "1514", "1716", "1918"])
    }

    @Test func pairingPacketMatchesCapture() {
        #expect(hex(BoxProtocol.Xinlijie.pairingPacket)
                == ["08F9", "E249", "5AC7", "7C44", "9BCB", "8AEC", "B96D", "DFB5", "3125",
                    "1312", "1514", "1716", "1918"])
    }

    /// iOS drops repeated service UUIDs, so a packet with two equal ones would arrive broken.
    @Test func noDuplicateUUIDs() {
        let speeds = Array(stride(from: -100, through: 100, by: 20))
        for a in speeds { for b in speeds { for c in speeds { for d in speeds {
            #expect(Set(BoxProtocol.Xinlijie.packet(speeds: [a, b, c, d])).count == 13)
        } } } }
        // Speeds that would give a repeated UUID without the correction.
        #expect(Set(BoxProtocol.Xinlijie.packet(speeds: [77, 0, 0, -7])).count == 13)
    }

    @Test func pulseStartsAndStops() async throws {
        let name = "nl.gupbeheer.seinhuis.tests.xinlijie"
        let store = UserDefaults(suiteName: name)!
        store.removePersistentDomain(forName: name)
        let fake = FakeAdvertiser()
        let box = MotorBox(store: store, advertiser: fake, pairingTime: 0.05)
        let stop = BoxProtocol.Xinlijie.packet(speeds: [0, 0, 0, 0])
        box.boxKind = .xinlijie
        #expect(box.availableSwitches.map(\.id) == [0, 1, 2, 3])
        box.startBroadcast()
        #expect(box.status == .pairing)
        #expect(fake.advertised.last == BoxProtocol.Xinlijie.pairingPacket)
        try await Task.sleep(nanoseconds: 200_000_000)
        #expect(fake.advertised.last == stop)
        #expect(box.status == .connected)
        #expect(box.keepsScreenOn)
        box.set(0, to: .straight)
        #expect(fake.advertised.last == BoxProtocol.Xinlijie.packet(speeds: [60, 0, 0, 0]))
        try await Task.sleep(nanoseconds: 400_000_000)
        #expect(fake.advertised.last == stop)
        box.disconnect()
        try await Task.sleep(nanoseconds: 800_000_000)
        #expect(!fake.isAdvertising)
        let again = MotorBox(store: store, advertiser: FakeAdvertiser())
        #expect(again.boxKind == .xinlijie)
    }
}
