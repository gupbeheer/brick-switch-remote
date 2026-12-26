import Foundation
import CoreBluetooth

// Sends the same advertisements as the app, from a Mac: no name, only the service UUIDs.
// Built together with ../../Seinhuis/BoxProtocol.swift, so the packets are the app's own.
//
// Usage (run in Terminal; it asks for Bluetooth access the first time):
//   advertiser box [aseries|xinlijie] [A-D] [percent] [ms]   pair 3.5 s, one pulse, stop
//                                                            (default aseries A 60 50; negative percent = backward)
//   advertiser stop [aseries|xinlijie] [seconds]             advertise the stop packet (default 60 s)
setvbuf(stdout, nil, _IOLBF, 0)
let clock = DateFormatter(); clock.dateFormat = "HH:mm:ss.SSS"
func log(_ s: String) { print("\(clock.string(from: Date())) \(s)") }
func fail(_ s: String) -> Never { print(s); exit(1) }

var args = Array(CommandLine.arguments.dropFirst())
let mode = args.isEmpty ? "box" : args.removeFirst()
let kind = args.isEmpty ? "aseries" : args.removeFirst().lowercased()

let outputs: Int
let pairing: [CBUUID]
let packet: ([Int]) -> [CBUUID]
switch kind {
case "aseries":
    outputs = BoxProtocol.ASeries.outputs
    pairing = BoxProtocol.ASeries.pairingPacket
    packet = { BoxProtocol.ASeries.packet(speeds: $0) }
case "xinlijie":
    outputs = BoxProtocol.Xinlijie.outputs
    pairing = BoxProtocol.Xinlijie.pairingPacket
    packet = { BoxProtocol.Xinlijie.packet(speeds: $0) }
default: fail("unknown box \(kind); use aseries or xinlijie")
}
let stop = packet(Array(repeating: 0, count: outputs))

/// One step: advertise these UUIDs (nil = advertising off), then wait this long.
struct Step { let label: String; let uuids: [CBUUID]?; let wait: TimeInterval }

var steps: [Step]
switch mode {
case "box":
    let letter = (args.first ?? "A").uppercased()
    guard let output = "ABCD".firstIndex(of: Character(letter)).map({ "ABCD".distance(from: "ABCD".startIndex, to: $0) }),
          output < outputs else { fail("output must be one of \("ABCD".prefix(outputs))") }
    let percent = args.count > 1 ? Int(args[1]) ?? 60 : 60
    let ms = args.count > 2 ? Double(args[2]) ?? 50 : 50
    var speeds = Array(repeating: 0, count: outputs); speeds[output] = percent
    steps = [Step(label: "pairing", uuids: pairing, wait: 3.5),
             Step(label: "stop", uuids: stop, wait: 1),
             Step(label: "pulse \(letter)", uuids: packet(speeds), wait: ms / 1000),
             Step(label: "stop", uuids: stop, wait: 0.5),
             Step(label: "off", uuids: nil, wait: 0)]
    print("The box must be on already; it pairs with whatever sends the pairing packet first.")
case "stop":
    let seconds = Double(args.first ?? "") ?? 60
    steps = [Step(label: "stop", uuids: stop, wait: seconds), Step(label: "off", uuids: nil, wait: 0)]
    print("Advertising the stop packet for \(Int(seconds)) s; check it with a scanner on another device.")
default: fail("unknown mode \(mode); use box or stop")
}

final class Runner: NSObject, CBPeripheralManagerDelegate {
    var manager: CBPeripheralManager!
    var startedAt = Date()
    override init() { super.init(); manager = CBPeripheralManager(delegate: self, queue: .main) }

    func peripheralManagerDidUpdateState(_ p: CBPeripheralManager) {
        log("Bluetooth state \(p.state.rawValue) (5 = on)")
        if p.state == .poweredOn { next() }
        else if p.state == .unauthorized { fail("No Bluetooth access: allow this terminal in System Settings > Privacy & Security > Bluetooth.") }
    }

    func next() {
        guard !steps.isEmpty else { exit(0) }
        let step = steps[0]
        manager.stopAdvertising()
        guard let uuids = step.uuids else {
            log("advertising off")
            if mode == "box" { print("Did the output move?") }
            exit(0)
        }
        startedAt = Date()
        // Exactly what the app does: only the service UUIDs, no local name.
        manager.startAdvertising([CBAdvertisementDataServiceUUIDsKey: uuids])
    }

    func peripheralManagerDidStartAdvertising(_ p: CBPeripheralManager, error: Error?) {
        if let error { fail("advertising failed: \(error.localizedDescription)") }
        let step = steps.removeFirst()
        let ms = Int(Date().timeIntervalSince(startedAt) * 1000)
        log("\(step.label.padding(toLength: 8, withPad: " ", startingAt: 0)) \(step.uuids!.map(\.uuidString).joined(separator: " "))  (start took \(ms) ms)")
        DispatchQueue.main.asyncAfter(deadline: .now() + step.wait) { self.next() }
    }
}

signal(SIGINT) { _ in exit(0) }
let runner = Runner()
RunLoop.main.run()
