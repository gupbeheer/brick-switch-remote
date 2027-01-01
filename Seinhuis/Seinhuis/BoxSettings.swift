import Foundation

/// The kind of motor box, chosen when it is added.
enum BoxKind: String, Codable, CaseIterable {
    /// "A Serial" in the Power Box app: no connection, driven by Bluetooth advertisements.
    case aSeries
    /// The box of the "新立捷" (Xinlijie) app: also driven by advertisements.
    case xinlijie
    /// A "powerbox" box that accepts a Bluetooth connection.
    case powerbox

    /// Driven by advertisements, without a connection.
    var broadcasts: Bool { self != .powerbox }

    /// The product name, the same in every language.
    var name: String {
        switch self {
        case .aSeries: return "A Series"
        case .xinlijie: return "Xinlijie"
        case .powerbox: return "Powerbox"
        }
    }
}

/// What an output of a box drives.
enum OutputUse: String, Codable, CaseIterable {
    case off, trackSwitch, train
}

/// 0 = output A, 1 = B, 2 = C, 3 = D
func outputLetter(_ output: Int) -> String { ["A", "B", "C", "D"][output] }

/// What is saved of one box. Each output keeps its settings as a switch and as a train.
struct BoxSettings: Codable, Identifiable {
    var id = UUID()
    /// The user's own name; empty = the name of the kind.
    var name = ""
    var kind: BoxKind
    var uses: [OutputUse] = [.off, .off, .off, .off]
    var switches = TrackSwitch.defaults
    var trains = Train.defaults
    /// The Bluetooth device it was connected to last time.
    var device: UUID?

    init(kind: BoxKind) { self.kind = kind }

    private enum CodingKeys: String, CodingKey {
        case id, name, kind, uses, switches, trains, device
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        kind = try c.decode(BoxKind.self, forKey: .kind)
        device = try c.decodeIfPresent(UUID.self, forKey: .device)
        if let saved = try c.decodeIfPresent([OutputUse].self, forKey: .uses), saved.count == 4 { uses = saved }
        if let saved = try c.decodeIfPresent([TrackSwitch].self, forKey: .switches),
           saved.map(\.id) == [0, 1, 2, 3] { switches = saved }
        if let saved = try c.decodeIfPresent([Train].self, forKey: .trains),
           saved.map(\.id) == [0, 1, 2, 3] { trains = saved }
    }
}

extension BoxSettings {
    private struct OldUse: Decodable { var inUse: Bool? }

    /// The one box of earlier versions, or for a first use an A Series with a switch on output A.
    static func beforeBoxes(in store: UserDefaults) -> BoxSettings {
        var settings = BoxSettings(kind: store.string(forKey: "boxKind").flatMap(BoxKind.init(rawValue:)) ?? .aSeries)
        settings.uses[0] = .trackSwitch
        if let data = store.data(forKey: "switches"),
           let switches = try? JSONDecoder().decode([TrackSwitch].self, from: data),
           let old = try? JSONDecoder().decode([OldUse].self, from: data),
           switches.map(\.id) == [0, 1, 2, 3] {
            settings.switches = switches
            settings.uses = old.map { $0.inUse == true ? .trackSwitch : .off }
        }
        return settings
    }
}
