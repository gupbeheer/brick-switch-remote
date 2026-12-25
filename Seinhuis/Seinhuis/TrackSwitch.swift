import Foundation

enum Position: String, Codable {
    case straight, diverging
}

/// The kind of motor box, chosen in settings.
enum BoxKind: String, Codable, CaseIterable {
    /// "A Serial" in the Power Box app: no connection, driven by Bluetooth advertisements.
    case aSeries
    /// A "powerbox" box that accepts a Bluetooth connection.
    case powerbox
}

/// Settings of one motor box output.
struct TrackSwitch: Codable, Identifiable {
    /// 0 = output A, 1 = B, 2 = C, 3 = D
    var id: Int
    var name: String
    var inUse: Bool
    /// Speed in percent
    var power: Double = 60
    /// Pulse length in seconds
    var duration: Double = 0.05
    var reversed = false
    /// Last chosen position. The box does not report the real one.
    var position: Position?

    var output: String { ["A", "B", "C", "D"][id] }

    init(id: Int, name: String, inUse: Bool) {
        self.id = id
        self.name = name
        self.inUse = inUse
    }

    static let defaults = (0..<4).map {
        TrackSwitch(id: $0, name: String(localized: "Switch \($0 + 1)"), inUse: $0 == 0)
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, inUse, power, duration, reversed, position
    }

    /// Missing fields get their defaults, so a setting added later keeps the others.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? String(localized: "Switch \(id + 1)")
        inUse = try c.decodeIfPresent(Bool.self, forKey: .inUse) ?? false
        power = try c.decodeIfPresent(Double.self, forKey: .power) ?? 60
        duration = try c.decodeIfPresent(Double.self, forKey: .duration) ?? 0.05
        reversed = try c.decodeIfPresent(Bool.self, forKey: .reversed) ?? false
        position = try c.decodeIfPresent(Position.self, forKey: .position)
    }
}
