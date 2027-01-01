import Foundation

enum Position: String, Codable {
    case straight, diverging
}

/// The kind of motor box, chosen in settings.
enum BoxKind: String, Codable, CaseIterable {
    /// "A Serial" in the Power Box app: no connection, driven by Bluetooth advertisements.
    case aSeries
    /// The box of the "新立捷" (Xinlijie) app: also driven by advertisements.
    case xinlijie
    /// A "powerbox" box that accepts a Bluetooth connection.
    case powerbox

    /// Driven by advertisements, without a connection.
    var broadcasts: Bool { self != .powerbox }

    /// How many outputs the box has, counted from A.
    var outputs: Int {
        switch self {
        case .aSeries: return BoxProtocol.ASeries.outputs
        case .xinlijie: return BoxProtocol.Xinlijie.outputs
        case .powerbox: return 4
        }
    }
}

/// Settings of one motor box output.
struct TrackSwitch: Codable, Identifiable {
    /// 0 = output A, 1 = B, 2 = C, 3 = D
    var id: Int
    /// The user's own name; empty = the default name, shown in the current language.
    var name: String
    var inUse: Bool
    /// Speed in percent
    var power: Double = 60
    /// Pulse length in seconds
    var duration: Double = 0.05
    /// Changing it forgets the position: the last throw went the other way than the app thought.
    var reversed = false {
        didSet { if reversed != oldValue { position = nil } }
    }
    /// Last chosen position. The box does not report the real one.
    var position: Position?

    var output: String { ["A", "B", "C", "D"][id] }

    var defaultName: String { String(localized: "Switch \(id + 1)") }

    var displayName: String {
        name.trimmingCharacters(in: .whitespaces).isEmpty ? defaultName : name
    }

    /// Whether the main screen may throw the switch this way: not when it is already there.
    func canChange(to target: Position) -> Bool { position != target }

    init(id: Int, name: String, inUse: Bool) {
        self.id = id
        self.name = name
        self.inUse = inUse
    }

    static let defaults = (0..<4).map { TrackSwitch(id: $0, name: "", inUse: $0 == 0) }

    private enum CodingKeys: String, CodingKey {
        case id, name, inUse, power, duration, reversed, position
    }

    /// Missing fields get their defaults, so a setting added later keeps the others.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        let saved = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        // Earlier versions saved the default name itself, in English or Dutch.
        name = ["Switch \(id + 1)", "Wissel \(id + 1)"].contains(saved) ? "" : saved
        inUse = try c.decodeIfPresent(Bool.self, forKey: .inUse) ?? false
        power = try c.decodeIfPresent(Double.self, forKey: .power) ?? 60
        duration = try c.decodeIfPresent(Double.self, forKey: .duration) ?? 0.05
        reversed = try c.decodeIfPresent(Bool.self, forKey: .reversed) ?? false
        position = try c.decodeIfPresent(Position.self, forKey: .position)
    }
}
