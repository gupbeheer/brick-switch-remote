import SwiftUI

struct HoofdScherm: View {
    @EnvironmentObject private var kast: Motorkast
    @Environment(\.horizontalSizeClass) private var breedte
    @State private var toonInstellingen = false

    /// iPad op (bijna) volledig scherm: wissels naast elkaar en alles groter.
    private var groot: Bool { breedte == .regular }

    private var kolommen: [GridItem] {
        // Eén wissel vult de breedte; met meer wissels staan er twee naast elkaar.
        let aantal = kast.wissels.filter { $0.inGebruik }.count
        return Array(repeating: GridItem(.flexible(), spacing: 20), count: groot && aantal > 1 ? 2 : 1)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    VerbindingPaneel()
                    LazyVGrid(columns: kolommen, spacing: groot ? 20 : 16) {
                        ForEach(kast.wissels.filter { $0.inGebruik }) { wissel in
                            WisselPaneel(wissel: wissel, groot: groot)
                        }
                    }
                    if !kast.wissels.contains(where: { $0.inGebruik }) {
                        Text("Zet bij de instellingen een wissel aan.")
                            .foregroundStyle(.secondary)
                    }
                }
                .padding()
            }
            .background(Thema.achtergrond)
            .navigationTitle(Thema.titel)
            .toolbar {
                Button {
                    toonInstellingen = true
                } label: {
                    Label("Instellingen", systemImage: "slider.horizontal.3")
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button {
                    kast.stopAlles()
                } label: {
                    Text("STOP")
                        .font(.title2.bold())
                        .frame(maxWidth: .infinity, minHeight: groot ? 72 : 52)
                }
                .buttonStyle(.borderedProminent)
                .tint(Thema.stop)
                .padding()
                .background(Thema.achtergrond)
            }
            .sheet(isPresented: $toonInstellingen) {
                InstellingenScherm()
            }
        }
    }
}

struct VerbindingPaneel: View {
    @EnvironmentObject private var kast: Motorkast

    private var tekst: String {
        switch kast.status {
        case .uit(let reden): return reden
        case .losgekoppeld: return "Niet verbonden"
        case .zoeken: return "Zoeken naar de kast…"
        case .verbinden: return "Verbinden…"
        case .verbonden: return "Verbonden"
        case .demo: return "Demo, zonder kast"
        }
    }

    private var zichtbaar: [GevondenKast] {
        kast.gevonden
            .filter { kast.toonAlles || $0.naam.lowercased().contains("power") }
            .sorted { $0.naam < $1.naam }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Circle()
                    .fill(kast.kanSturen ? Thema.veilig : Thema.stop)
                    .frame(width: 14, height: 14)
                Text(tekst).font(.headline)
                Spacer()
                switch kast.status {
                case .losgekoppeld: Button("Zoeken") { kast.zoek() }
                case .zoeken: Button("Stoppen") { kast.stopZoeken() }
                case .verbinden, .verbonden, .demo: Button("Verbreken") { kast.verbreek() }
                case .uit: EmptyView()
                }
            }
            if let melding = kast.melding {
                Text(melding).font(.footnote).foregroundStyle(Thema.accent)
            }
            if kast.status == .zoeken {
                ForEach(zichtbaar) { gevonden in
                    Button {
                        kast.verbind(gevonden)
                    } label: {
                        HStack {
                            Text(gevonden.naam)
                            Spacer()
                            Text("\(gevonden.signaal) dBm")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                        .padding(.vertical, 8)
                    }
                }
                Toggle("Toon alle Bluetooth-apparaten", isOn: $kast.toonAlles)
                    .font(.subheadline)
            }
            if !kast.kanSturen && kast.status != .verbinden {
                Button("Bekijk zonder kast") { kast.startDemo() }
                    .font(.subheadline)
            }
        }
        .padding()
        .background(Thema.paneel, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct WisselPaneel: View {
    @EnvironmentObject private var kast: Motorkast
    let wissel: Wissel
    var groot = false

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Text(wissel.naam).font(groot ? .title.bold() : .title3.bold())
                Spacer()
                Text(kast.snelheden[wissel.id] == 0 ? "Uitgang \(wissel.uitgang)" : "Draait…")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            SpoorTekening(stand: wissel.stand)
                .frame(height: groot ? 170 : 90)
                .accessibilityHidden(true)
            HStack(spacing: 12) {
                knop(Thema.rechtdoor, .rechtdoor)
                knop(Thema.afbuigen, .afbuigen)
            }
        }
        .padding()
        .background(Thema.paneel, in: RoundedRectangle(cornerRadius: 12))
    }

    private func knop(_ titel: String, _ stand: Stand) -> some View {
        let gekozen = wissel.stand == stand
        return Button {
            kast.zet(wissel.id, op: stand)
        } label: {
            Text(titel)
                .font(groot ? .title3.bold() : .headline)
                .frame(maxWidth: .infinity, minHeight: groot ? 76 : 52)
                .foregroundStyle(gekozen ? Thema.achtergrond : Color.white)
                .background(gekozen ? Thema.accent : Thema.spoor.opacity(0.4),
                            in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .disabled(!kast.kanSturen)
        .opacity(kast.kanSturen ? 1 : 0.5)
        .accessibilityAddTraits(gekozen ? .isSelected : [])
    }
}

/// Een wissel zoals op een bedienpaneel: de gekozen rijweg licht op.
struct SpoorTekening: View {
    let stand: Stand?

    var body: some View {
        Canvas { context, maat in
            let laag = maat.height * 0.8
            let hoog = maat.height * 0.2
            var recht = Path()
            recht.move(to: CGPoint(x: 0, y: laag))
            recht.addLine(to: CGPoint(x: maat.width, y: laag))
            var bocht = Path()
            bocht.move(to: CGPoint(x: 0, y: laag))
            bocht.addLine(to: CGPoint(x: maat.width * 0.3, y: laag))
            bocht.addCurve(to: CGPoint(x: maat.width, y: hoog),
                           control1: CGPoint(x: maat.width * 0.55, y: laag),
                           control2: CGPoint(x: maat.width * 0.6, y: hoog))
            let stijl = StrokeStyle(lineWidth: max(10, maat.height / 10), lineCap: .round)
            context.stroke(recht, with: .color(Thema.spoor), style: stijl)
            context.stroke(bocht, with: .color(Thema.spoor), style: stijl)
            if stand == .rechtdoor {
                context.stroke(recht, with: .color(Thema.accent), style: stijl)
            } else if stand == .afbuigen {
                context.stroke(bocht, with: .color(Thema.accent), style: stijl)
            }
        }
    }
}
