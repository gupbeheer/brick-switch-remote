import SwiftUI

@main
struct SeinhuisApp: App {
    @StateObject private var boxes = Boxes()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            MainScreen()
                .environmentObject(boxes)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
                .onChange(of: phase) { _, newPhase in
                    if newPhase != .active { boxes.leaveForeground() }
                }
                .onChange(of: boxes.keepsScreenOn, initial: true) { _, on in
                    UIApplication.shared.isIdleTimerDisabled = on
                }
        }
    }
}
