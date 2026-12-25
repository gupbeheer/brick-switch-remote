import Foundation

enum Stand: String, Codable {
    case rechtdoor, afbuigen
}

struct Wissel: Codable, Identifiable {
    /// 0 = uitgang A, 1 = B, 2 = C, 3 = D
    var id: Int
    var naam: String
    var inGebruik: Bool
    /// Snelheid in procenten
    var kracht: Double = 60
    /// Duur van de puls in seconden
    var duur: Double = 0.1
    var omgekeerd = false
    /// Laatst gekozen stand. De kast meldt de echte stand niet terug.
    var stand: Stand?

    var uitgang: String { ["A", "B", "C", "D"][id] }

    static let standaard = (0..<4).map {
        Wissel(id: $0, naam: "Wissel \($0 + 1)", inGebruik: $0 == 0)
    }
}
