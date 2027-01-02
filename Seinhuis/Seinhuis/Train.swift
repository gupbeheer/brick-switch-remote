import Foundation

/// A train on one output of a motor box.
struct Train: Codable, Identifiable {
    /// 0 = output A, 1 = B and so on
    var id: Int
    /// The user's own name; empty = the default name, shown in the current language.
    var name = ""
    var reversed = false

    var displayName: String {
        name.trimmingCharacters(in: .whitespaces).isEmpty ? defaultName : name
    }

    var defaultName: String { String(localized: "Train \(id + 1)") }

    static func defaults(_ count: Int = 4) -> [Train] { (0..<count).map { Train(id: $0) } }

    init(id: Int) { self.id = id }

    /// Missing fields get their defaults, so a setting added later keeps the others.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        reversed = try c.decodeIfPresent(Bool.self, forKey: .reversed) ?? false
    }

    private enum CodingKeys: String, CodingKey { case id, name, reversed }
}
