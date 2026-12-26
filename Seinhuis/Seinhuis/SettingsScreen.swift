import SwiftUI

struct SettingsScreen: View {
    @EnvironmentObject private var box: MotorBox
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Box", selection: $box.boxKind) {
                        Text("A Series (no connection)").tag(BoxKind.aSeries)
                        Text("Xinlijie (no connection)").tag(BoxKind.xinlijie)
                        Text("Powerbox (connection)").tag(BoxKind.powerbox)
                    }
                } footer: {
                    Text("The A Series has outputs A and B.")
                }
                ForEach($box.switches) { $trackSwitch in
                    if trackSwitch.id < box.availableSwitches.count {
                    Section("Output \(trackSwitch.output)") {
                        Toggle("In use", isOn: $trackSwitch.inUse)
                        if trackSwitch.inUse {
                            TextField(trackSwitch.defaultName, text: $trackSwitch.name)
                            VStack(alignment: .leading) {
                                Stepper(value: $trackSwitch.duration, in: 0.02...1.5, step: 0.01) {
                                    Text("Run time: \(Int((trackSwitch.duration * 1000).rounded())) ms")
                                }
                                Slider(value: $trackSwitch.duration, in: 0.02...1.5, step: 0.01)
                            }
                            VStack(alignment: .leading) {
                                if box.boxKind == .aSeries {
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
                    }
                }
            }
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button("Done") { dismiss() }
            }
        }
    }
}
