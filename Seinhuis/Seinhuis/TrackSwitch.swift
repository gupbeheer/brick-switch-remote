import Foundation

enum Position: String, Codable {
    case straight, diverging
}

/// A track switch on one output of a motor box.
struct TrackSwitch: Codable, Identifiable {
    /// 0 = output A, 1 = B and so on
    var id: Int
    /// The user's own name; empty = the default name, shown in the current language.
    var name: String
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

    var defaultName: String { String(localized: "Switch \(id + 1)") }

    var displayName: String {
        name.trimmingCharacters(in: .whitespaces).isEmpty ? defaultName : name
    }

    /// Whether the main screen may throw the switch this way: not when it is already there.
    func canChange(to target: Position) -> Bool { position != target }

    init(id: Int, name: String) {
        self.id = id
        self.name = name
    }

    static func defaults(_ count: Int = 4) -> [TrackSwitch] { (0..<count).map { TrackSwitch(id: $0, name: "") } }

    private enum CodingKeys: String, CodingKey {
        case id, name, power, duration, reversed, position
    }

    /// Missing fields get their defaults, so a setting added later keeps the others.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        let saved = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        // Earlier versions saved the default name itself, in English or Dutch.
        name = ["Switch \(id + 1)", "Wissel \(id + 1)"].contains(saved) ? "" : saved
        power = try c.decodeIfPresent(Double.self, forKey: .power) ?? 60
        duration = try c.decodeIfPresent(Double.self, forKey: .duration) ?? 0.05
        reversed = try c.decodeIfPresent(Bool.self, forKey: .reversed) ?? false
        position = try c.decodeIfPresent(Position.self, forKey: .position)
    }
}
