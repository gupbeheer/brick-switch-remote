import SwiftUI

struct MainScreen: View {
    @EnvironmentObject private var box: MotorBox
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var showSettings = false

    /// iPad at (nearly) full screen: switches side by side and everything larger.
    private var large: Bool { widthClass == .regular }

    private var columns: [GridItem] {
        // One switch fills the width; with more switches, two sit side by side.
        let count = box.availableSwitches.filter { $0.inUse }.count
        return Array(repeating: GridItem(.flexible(), spacing: 20), count: large && count > 1 ? 2 : 1)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    ConnectionPanel()
                    LazyVGrid(columns: columns, spacing: large ? 20 : 16) {
                        ForEach(box.availableSwitches.filter { $0.inUse }) { trackSwitch in
                            SwitchPanel(trackSwitch: trackSwitch, large: large)
                        }
                    }
                    if !box.availableSwitches.contains(where: { $0.inUse }) {
                        Text("Turn on a switch in the settings.")
                            .foregroundStyle(.secondary)
                    }
                }
                .padding()
            }
            .background(Theme.background)
            .navigationTitle("Seinhuis")
            .toolbar {
                Button {
                    showSettings = true
                } label: {
                    Label("Settings", systemImage: "slider.horizontal.3")
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    box.stopAll()
                } label: {
                    Text("STOP")
                        .font(.title2.bold())
                        .frame(maxWidth: .infinity, minHeight: large ? 72 : 52)
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.stop)
                .padding()
                .background(Theme.background)
            }
            .sheet(isPresented: $showSettings) {
                SettingsScreen()
            }
        }
    }
}

struct ConnectionPanel: View {
    @EnvironmentObject private var box: MotorBox

    private var text: String {
        switch box.status {
        case .off(let reason): return reason
        case .disconnected:
            return box.boxKind.broadcasts ? String(localized: "Not started") : String(localized: "Not connected")
        case .searching: return String(localized: "Searching for the box…")
        case .connecting: return String(localized: "Connecting…")
        case .connected:
            return box.boxKind.broadcasts ? String(localized: "Ready") : String(localized: "Connected")
        case .pairing: return String(localized: "Pairing…")
        case .demo: return String(localized: "Demo, without a box")
        }
    }

    private var visible: [FoundBox] {
        box.found
            .filter { FoundBox.shouldShow(name: $0.name, connectable: $0.connectable, showAll: box.showAll) }
            .sorted { $0.displayName < $1.displayName }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Circle()
                    .fill(box.canSend ? Theme.safe : Theme.stop)
                    .frame(width: 14, height: 14)
                Text(text).font(.headline)
                Spacer()
                switch (box.status, box.boxKind) {
                case (.demo, _): Button("End demo") { box.disconnect() }
                case (.off, _): EmptyView()
                case (.disconnected, .aSeries), (.disconnected, .xinlijie): Button("Start") { box.startBroadcast() }
                case (_, .aSeries), (_, .xinlijie): Button("Stop") { box.disconnect() }
                case (.disconnected, .powerbox): Button("Search") { box.search() }
                case (.searching, .powerbox): Button("Stop") { box.stopSearching() }
                case (_, .powerbox): Button("Disconnect") { box.disconnect() }
                }
            }
            if box.boxKind.broadcasts && box.status == .pairing {
                Text("Keep the phone close to the box.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if box.boxKind.broadcasts && box.status == .connected {
                Button("Pair again") { box.startBroadcast() }
                    .font(.subheadline)
            }
            if let message = box.message {
                Text(message).font(.footnote).foregroundStyle(Theme.accent)
            }
            if box.status == .searching {
                ForEach(visible) { found in
                    Button {
                        box.connect(found)
                    } label: {
                        HStack {
                            Text(found.displayName)
                            Spacer()
                            Text("\(found.signal) dBm")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 8)
                    }
                }
                Toggle("Show all Bluetooth devices", isOn: $box.showAll)
                    .font(.subheadline)
            }
            if !box.canSend && box.status != .connecting {
                Button("View without a box") { box.startDemo() }
                    .font(.subheadline)
            }
        }
        .padding()
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct SwitchPanel: View {
    @EnvironmentObject private var box: MotorBox
    let trackSwitch: TrackSwitch
    var large = false

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text(trackSwitch.displayName).font(large ? .title.bold() : .title3.bold())
                Spacer()
                Group {
                    if box.speeds[trackSwitch.id] == 0 {
                        Text("Output \(trackSwitch.output)")
                    } else {
                        Text("Running…")
                    }
                }
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
            TrackDrawing(position: trackSwitch.position)
                .frame(height: large ? 170 : 90)
                .accessibilityHidden(true)
            HStack(spacing: 12) {
                button(.straight)
                button(.diverging)
            }
            // Below the buttons, so that they stay in place when it goes.
            if box.asksPosition(trackSwitch.id) {
                Text("How is the switch now? The motor does not run.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding()
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 12))
    }

    private func button(_ position: Position) -> some View {
        let selected = trackSwitch.position == position
        let asking = box.asksPosition(trackSwitch.id)
        // Recording how it is now needs no box.
        let enabled = asking || (box.canSend && trackSwitch.position != nil)
        return Button {
            box.tap(trackSwitch.id, position)
        } label: {
            Text(asking ? position.nowTitle : position.title)
                .font(large ? .title3.bold() : .headline)
                .frame(maxWidth: .infinity, minHeight: large ? 76 : 52)
                .foregroundStyle(selected ? Theme.background : Color.white)
                .background(selected ? Theme.accent : Theme.track.opacity(0.4),
                            in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        // The test buttons in the settings throw it either way.
        .disabled(!enabled || !trackSwitch.canChange(to: position))
        .opacity(enabled ? 1 : 0.5)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// A switch as on a control panel: the chosen route lights up.
struct TrackDrawing: View {
    let position: Position?

    var body: some View {
        Canvas { context, size in
            let low = size.height * 0.8
            let high = size.height * 0.2
            var straight = Path()
            straight.move(to: CGPoint(x: 0, y: low))
            straight.addLine(to: CGPoint(x: size.width, y: low))
            var curve = Path()
            curve.move(to: CGPoint(x: 0, y: low))
            curve.addLine(to: CGPoint(x: size.width * 0.3, y: low))
            curve.addCurve(to: CGPoint(x: size.width, y: high),
                           control1: CGPoint(x: size.width * 0.55, y: low),
                           control2: CGPoint(x: size.width * 0.6, y: high))
            let style = StrokeStyle(lineWidth: max(10, size.height / 10), lineCap: .round)
            context.stroke(straight, with: .color(Theme.track), style: style)
            context.stroke(curve, with: .color(Theme.track), style: style)
            if position == .straight {
                context.stroke(straight, with: .color(Theme.accent), style: style)
            } else if position == .diverging {
                context.stroke(curve, with: .color(Theme.accent), style: style)
            }
        }
    }
}
