import SwiftUI

/// All theme colors in one place.
enum Theme {
    static let background = Color(red: 0.07, green: 0.12, blue: 0.20)
    static let panel = Color(red: 0.12, green: 0.19, blue: 0.30)
    static let track = Color(red: 0.36, green: 0.45, blue: 0.57)
    static let accent = Color(red: 1.00, green: 0.79, blue: 0.16)
    static let safe = Color(red: 0.25, green: 0.80, blue: 0.47)
    static let stop = Color(red: 0.86, green: 0.20, blue: 0.20)
}

extension Position {
    /// Button text for this position.
    var title: LocalizedStringKey {
        switch self {
        case .straight: return "Straight"
        case .diverging: return "Diverging"
        }
    }

    /// Button text while the position is unknown: a tap records it.
    var nowTitle: LocalizedStringKey {
        switch self {
        case .straight: return "Now straight"
        case .diverging: return "Now diverging"
        }
    }
}
