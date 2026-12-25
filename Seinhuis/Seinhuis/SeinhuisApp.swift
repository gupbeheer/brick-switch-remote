import SwiftUI

@main
struct SeinhuisApp: App {
    @StateObject private var box = MotorBox()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            MainScreen()
                .environmentObject(box)
                .preferredColorScheme(.dark)
                .tint(Theme.accent)
                .onChange(of: phase) { _, newPhase in
                    if newPhase != .active { box.leaveForeground() }
                }
                .onChange(of: box.keepsScreenOn, initial: true) { _, on in
                    UIApplication.shared.isIdleTimerDisabled = on
                }
        }
    }
}
