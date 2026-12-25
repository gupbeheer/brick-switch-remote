import SwiftUI

struct InstellingenScherm: View {
    @EnvironmentObject private var kast: Motorkast
    @Environment(\.dismiss) private var sluit

    var body: some View {
        NavigationStack {
            Form {
                ForEach($kast.wissels) { $wissel in
                    Section("Uitgang \(wissel.uitgang)") {
                        Toggle("In gebruik", isOn: $wissel.inGebruik)
                        if wissel.inGebruik {
                            TextField("Naam", text: $wissel.naam)
                            VStack(alignment: .leading) {
                                Stepper(value: $wissel.duur, in: 0.02...1.5, step: 0.01) {
                                    Text("Draaitijd: \(Int((wissel.duur * 1000).rounded())) ms")
                                }
                                Slider(value: $wissel.duur, in: 0.02...1.5, step: 0.01)
                            }
                            VStack(alignment: .leading) {
                                Text("Kracht: \(Int(wissel.kracht))%")
                                Slider(value: $wissel.kracht, in: 20...100, step: 5)
                            }
                            Toggle("Draairichting omkeren", isOn: $wissel.omgekeerd)
                            HStack {
                                Button("Test rechtdoor") { kast.zet(wissel.id, op: .rechtdoor) }
                                Spacer()
                                Button("Test afbuigen") { kast.zet(wissel.id, op: .afbuigen) }
                            }
                            .buttonStyle(.borderless)
                            .disabled(!kast.kanSturen)
                        }
                    }
                }
            }
            .navigationTitle("Instellingen")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                Button("Gereed") { sluit() }
            }
        }
    }
}
