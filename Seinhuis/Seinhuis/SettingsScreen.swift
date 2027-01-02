import SwiftUI

/// The list of boxes.
struct SettingsScreen: View {
    @EnvironmentObject private var boxes: Boxes
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Boxes") {
                    ForEach(boxes.all) { box in
                        NavigationLink {
                            BoxSettingsScreen(box: box)
                        } label: {
                            VStack(alignment: .leading) {
                                Text(box.displayName)
                                if box.displayName != box.kind.name {
                                    Text(box.kind.name).font(.footnote).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
                Section {
                    addButton(.aSeries, "Add A Series (no connection)")
                    addButton(.xinlijie, "Add Xinlijie (no connection)")
                    addButton(.powerbox, "Add Powerbox (connection)")
                    addButton(.poweredUp, "Add Powered Up hub (trains only)")
                    addButton(.xpBlock, "Add XP Block hub (JG_JMC)")
                } footer: {
                    Text("You can add one A Series and one Xinlijie: a second one would do the same as the first.")
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button("Done") { dismiss() }
            }
        }
    }

    @ViewBuilder private func addButton(_ kind: BoxKind, _ title: LocalizedStringKey) -> some View {
        if boxes.canAdd(kind) {
            Button { boxes.add(kind) } label: { Label(title, systemImage: "plus") }
        }
    }
}

/// The settings of one box and its outputs.
struct BoxSettingsScreen: View {
    @EnvironmentObject private var boxes: Boxes
    @ObservedObject var box: MotorBox
    @Environment(\.dismiss) private var dismiss
    @State private var asksRemove = false

    var body: some View {
        Form {
            Section("Name") {
                TextField(box.kind.name, text: $box.name)
            }
            if box.kind == .xpBlock {
                Section {
                    Picker("Number of outputs", selection: Binding { box.outputs } set: { box.setOutputs($0) }) {
                        Text(verbatim: "6").tag(6)
                        Text(verbatim: "4").tag(4)
                    }
                    .disabled(!box.canChangeOutputs)
                } footer: {
                    Text("Choose 6 for the XC-5. A wrong number can start the wrong motor. You can only change it while the hub is not connected.")
                }
            }
            ForEach(0..<box.outputs, id: \.self) { output in
                Section {
                    Picker("Drives", selection: Binding { box.uses[output] } set: { box.setUse($0, of: output) }) {
                        let possible = box.possibleUses(of: output)
                        Text("Nothing").tag(OutputUse.off)
                        if possible.contains(.trackSwitch) { Text("Switch").tag(OutputUse.trackSwitch) }
                        if possible.contains(.train) { Text("Train").tag(OutputUse.train) }
                    }
                    switch box.uses[output] {
                    case .off: EmptyView()
                    case .trackSwitch: SwitchFields(box: box, trackSwitch: $box.switches[output])
                    case .train: TrainFields(train: $box.trains[output])
                    }
                } header: {
                    Text("Output \(outputLetter(output))")
                } footer: {
                    if let partner = box.kind.partner(of: output), box.uses[partner] != .off, box.uses[output] == .off {
                        Text("Runs at the same speed as output \(outputLetter(partner)). A train needs both outputs to itself; two switches can share them.")
                    }
                }
            }
            Section {
                Button("Remove box", role: .destructive) { asksRemove = true }
            }
        }
        .navigationTitle(box.displayName)
        .confirmationDialog("Remove this box and its settings?", isPresented: $asksRemove, titleVisibility: .visible) {
            Button("Remove box", role: .destructive) {
                dismiss()
                boxes.remove(box)
            }
        }
    }
}

private struct TrainFields: View {
    @Binding var train: Train

    var body: some View {
        TextField(train.defaultName, text: $train.name)
        Toggle("Reverse direction", isOn: $train.reversed)
    }
}

private struct SwitchFields: View {
    @ObservedObject var box: MotorBox
    @Binding var trackSwitch: TrackSwitch

    var body: some View {
        TextField(trackSwitch.defaultName, text: $trackSwitch.name)
        VStack(alignment: .leading) {
            Stepper(value: $trackSwitch.duration, in: 0.02...1.5, step: 0.01) {
                Text("Run time: \(Int((trackSwitch.duration * 1000).rounded())) ms")
            }
            Slider(value: $trackSwitch.duration, in: 0.02...1.5, step: 0.01)
        }
        VStack(alignment: .leading) {
            if box.kind == .aSeries {
                Text("Power: \(Int(trackSwitch.power))% (step \(BoxProtocol.ASeries.step(percent: Int(trackSwitch.power))))")
            } else {
                Text("Power: \(Int(trackSwitch.power))%")
            }
            Slider(value: $trackSwitch.power, in: 20...100, step: 5)
        }
        Toggle("Reverse direction", isOn: $trackSwitch.reversed)
        HStack {
            Button("Test straight") { box.set(trackSwitch.id, to: .straight) }
            Spacer()
            Button("Test diverging") { box.set(trackSwitch.id, to: .diverging) }
        }
        .buttonStyle(.borderless)
        .disabled(!box.canSend)
    }
}
