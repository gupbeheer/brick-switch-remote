import SwiftUI

/// One output of one box, for the lists on the main screen.
private struct Output: Identifiable {
    let box: MotorBox
    let output: Int
    var id: String { "\(box.id) \(output)" }
}

struct MainScreen: View {
    @EnvironmentObject private var boxes: Boxes
    @Environment(\.horizontalSizeClass) private var widthClass
    @State private var showSettings = false

    /// iPad at (nearly) full screen: panels side by side and everything larger.
    private var large: Bool { widthClass == .regular }

    private func outputs(_ use: OutputUse) -> [Output] {
        boxes.all.flatMap { box in
            box.uses.indices.filter { box.uses[$0] == use }.map { Output(box: box, output: $0) }
        }
    }

    /// Where a train or switch is connected; with several boxes also to which one.
    private func place(_ item: Output) -> String {
        boxes.all.count == 1 ? String(localized: "Output \(outputLetter(item.output))")
            : "\(item.box.displayName) · \(outputLetter(item.output))"
    }

    private func grid(_ items: [Output], @ViewBuilder panel: @escaping (Output) -> some View) -> some View {
        // One panel fills the width; with more, two sit side by side.
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 20, alignment: .top), count: large && items.count > 1 ? 2 : 1),
                  spacing: large ? 20 : 16) {
            ForEach(items, content: panel)
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    ForEach(boxes.all) { ConnectionPanel(box: $0) }
                    if boxes.all.isEmpty {
                        Text("Add a box in the settings.")
                            .foregroundStyle(.secondary)
                    } else if !boxes.canSend {
                        Button("View without a box") { boxes.startDemo() }
                            .font(.subheadline)
                    }
                    let trains = outputs(.train)
                    let switches = outputs(.trackSwitch)
                    if !trains.isEmpty {
                        grid(trains) { TrainPanel(box: $0.box, output: $0.output, place: place($0), large: large) }
                    }
                    if !switches.isEmpty {
                        grid(switches) { SwitchPanel(box: $0.box, output: $0.output, place: place($0), large: large) }
                    }
                    if !boxes.all.isEmpty && trains.isEmpty && switches.isEmpty {
                        Text("Choose in the settings what the outputs drive.")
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
                    boxes.stopAll()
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
    @EnvironmentObject private var boxes: Boxes
    @ObservedObject var box: MotorBox

    private var text: String {
        switch box.status {
        case .off(let reason): return reason
        case .disconnected:
            return box.kind.broadcasts ? String(localized: "Not started") : String(localized: "Not connected")
        case .searching: return String(localized: "Searching for the box…")
        case .connecting: return String(localized: "Connecting…")
        case .connected:
            return box.kind.broadcasts ? String(localized: "Ready") : String(localized: "Connected")
        case .pairing: return String(localized: "Pairing…")
        case .reconnecting: return String(localized: "Connecting again…")
        case .demo: return String(localized: "Demo, without a box")
        }
    }

    private var visible: [FoundBox] {
        box.found
            .filter { !boxes.isTaken($0.id, by: box) }
            .filter { $0.isShown(for: box.kind, showAll: box.showAll) }
            .sorted { $0.displayName < $1.displayName }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if boxes.all.count > 1 {
                Text(box.displayName).font(.subheadline).foregroundStyle(.secondary)
            }
            HStack {
                Circle()
                    .fill(box.canSend ? Theme.safe : Theme.stop)
                    .frame(width: 14, height: 14)
                Text(text).font(.headline)
                Spacer()
                switch (box.status, box.kind.broadcasts) {
                case (.demo, _): Button("End demo") { boxes.endDemo() }
                case (.off, _): EmptyView()
                case (.disconnected, true): Button("Start") { box.startBroadcast() }
                case (_, true), (.reconnecting, _): Button("Stop") { box.disconnect() }
                case (.disconnected, false): Button("Search") { box.search() }
                case (.searching, false): Button("Stop") { box.stopSearching() }
                case (_, false): Button("Disconnect") { box.disconnect() }
                }
            }
            if box.kind.broadcasts && box.status == .pairing {
                Text("Keep the phone close to the box.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if box.kind.broadcasts && box.status == .connected {
                Button("Pair again") { box.startBroadcast() }
                    .font(.subheadline)
                    .disabled(!box.canPair)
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
                            VStack(alignment: .leading) {
                                Text(found.displayName)
                                if found.id == box.lastDevice {
                                    Text("Used last time").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            Text("\(found.signal) dBm")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 8)
                    }
                }
                if box.kind.isHub {
                    if visible.isEmpty {
                        Text("Switch the hub on and close its own app.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                } else {
                    Toggle("Show all Bluetooth devices", isOn: $box.showAll)
                        .font(.subheadline)
                }
            }
        }
        .padding()
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct TrainPanel: View {
    @ObservedObject var box: MotorBox
    let output: Int
    let place: String
    var large = false

    private var speedText: String {
        let speed = box.trainSpeed(output)
        if speed > 0 { return String(localized: "Forward \(speed)%") }
        if speed < 0 { return String(localized: "Backward \(-speed)%") }
        return String(localized: "Stopped")
    }

    var body: some View {
        let train = box.trains[output]
        VStack(spacing: 14) {
            HStack {
                Text(train.displayName).font(large ? .title.bold() : .title3.bold())
                Spacer()
                Text(place).font(.subheadline).foregroundStyle(.secondary)
            }
            Text(speedText)
                .font(large ? .title2 : .headline)
                .monospacedDigit()
                .accessibilityHidden(true)
            Slider(value: Binding { Double(box.trainSpeed(output)) } set: { box.drive(output, at: Int($0.rounded())) },
                   in: -100...100, step: 5) {
                Text("Speed of \(train.displayName)")
            } minimumValueLabel: {
                Image(systemName: "backward.fill").accessibilityHidden(true)
            } maximumValueLabel: {
                Image(systemName: "forward.fill").accessibilityHidden(true)
            }
            // The bar runs from the left end, not from the middle, so it must not stand out.
            .tint(Theme.track)
            .accessibilityValue(speedText)
            Button {
                box.drive(output, at: 0)
            } label: {
                Text("Stop train")
                    .font(large ? .title3.bold() : .headline)
                    .frame(maxWidth: .infinity, minHeight: large ? 76 : 52)
                    .foregroundStyle(Color.white)
                    .background(Theme.track.opacity(0.4), in: RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
        }
        .disabled(!box.canSend)
        .opacity(box.canSend ? 1 : 0.5)
        .padding()
        .background(Theme.panel, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct SwitchPanel: View {
    @ObservedObject var box: MotorBox
    let output: Int
    let place: String
    var large = false

    private var trackSwitch: TrackSwitch { box.switches[output] }

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text(trackSwitch.displayName).font(large ? .title.bold() : .title3.bold())
                Spacer()
                Group {
                    if box.speeds[trackSwitch.id] == 0 {
                        Text(place)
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
