import SwiftUI

@main
struct SeinhuisApp: App {
    @StateObject private var kast = Motorkast()
    @Environment(\.scenePhase) private var fase

    var body: some Scene {
        WindowGroup {
            HoofdScherm()
                .environmentObject(kast)
                .preferredColorScheme(.dark)
                .tint(Thema.accent)
        }
        .onChange(of: fase) { nieuw in
            if nieuw != .active { kast.stopAlles() }
        }
    }
}
