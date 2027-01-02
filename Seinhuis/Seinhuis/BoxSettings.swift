import Foundation

/// The kind of motor box, chosen when it is added.
enum BoxKind: String, Codable, CaseIterable {
    /// "A Serial" in the Power Box app: no connection, driven by Bluetooth advertisements.
    case aSeries
    /// The box of the "新立捷" (Xinlijie) app: also driven by advertisements.
    case xinlijie
    /// A "powerbox" box that accepts a Bluetooth connection.
    case powerbox
    /// A Powered Up hub: two outputs, for trains only.
    case poweredUp
    /// A JG_JMC hub of the XP Block app, such as the XC-5.
    case xpBlock

    /// Driven by advertisements, without a connection.
    var broadcasts: Bool { self == .aSeries || self == .xinlijie }

    /// A hub keeps its motors running when the connection is lost. So the app connects again by
    /// itself, and begins every connection with stops.
    var isHub: Bool { self == .poweredUp || self == .xpBlock }

    /// The most outputs this kind has.
    var outputs: Int {
        switch self {
        case .aSeries, .xinlijie, .powerbox: return 4
        case .poweredUp: return 2
        case .xpBlock: return 6
        }
    }

    /// The output that runs at the same speed as this one.
    func partner(of output: Int) -> Int? {
        self == .xpBlock && output < 4 ? output ^ 1 : nil
    }

    /// The product name, the same in every language.
    var name: String {
        switch self {
        case .aSeries: return "A Series"
        case .xinlijie: return "Xinlijie"
        case .powerbox: return "Powerbox"
        case .poweredUp: return "Powered Up"
        case .xpBlock: return "XP Block"
        }
    }
}

/// What an output of a box drives.
enum OutputUse: String, Codable, CaseIterable {
    case off, trackSwitch, train
}

/// 0 = output A, 1 = B and so on.
func outputLetter(_ output: Int) -> String { ["A", "B", "C", "D", "E", "F"][output] }

/// What is saved of one box. Each output keeps its settings as a switch and as a train.
struct BoxSettings: Codable, Identifiable {
    var id = UUID()
    /// The user's own name; empty = the name of the kind.
    var name = ""
    var kind: BoxKind
    /// How many outputs it has; only for an XP Block hub is that a choice, 6 or 4.
    var outputs: Int
    /// These three have an entry for every output the kind can have.
    var uses: [OutputUse]
    var switches: [TrackSwitch]
    var trains: [Train]
    /// The Bluetooth device it was connected to last time.
    var device: UUID?

    init(kind: BoxKind) {
        self.kind = kind
        outputs = kind.outputs
        uses = Array(repeating: .off, count: kind.outputs)
        switches = TrackSwitch.defaults(kind.outputs)
        trains = Train.defaults(kind.outputs)
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, kind, outputs, uses, switches, trains, device
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(kind: try c.decode(BoxKind.self, forKey: .kind))
        id = try c.decode(UUID.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        if kind == .xpBlock, try c.decodeIfPresent(Int.self, forKey: .outputs) == 4 { outputs = 4 }
        device = try c.decodeIfPresent(UUID.self, forKey: .device)
        if let saved = try c.decodeIfPresent([OutputUse].self, forKey: .uses), saved.count == kind.outputs { uses = saved }
        if let saved = try c.decodeIfPresent([TrackSwitch].self, forKey: .switches),
           saved.map(\.id) == Array(0..<kind.outputs) { switches = saved }
        if let saved = try c.decodeIfPresent([Train].self, forKey: .trains),
           saved.map(\.id) == Array(0..<kind.outputs) { trains = saved }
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
