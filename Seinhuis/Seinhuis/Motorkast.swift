import Foundation
import CoreBluetooth
import UIKit

struct GevondenKast: Identifiable {
    let id: UUID
    let naam: String
    var signaal: Int
    let apparaat: CBPeripheral
}

/// Verbinding met de kast en de aansturing van de wissels.
final class Motorkast: NSObject, ObservableObject {
    enum Status: Equatable {
        case uit(String)
        case losgekoppeld, zoeken, verbinden, verbonden, demo
    }

    @Published private(set) var status: Status = .losgekoppeld
    @Published private(set) var gevonden: [GevondenKast] = []
    @Published private(set) var snelheden = [0, 0, 0, 0]
    @Published var melding: String?
    @Published var toonAlles = false
    @Published var wissels: [Wissel] {
        didSet { bewaar() }
    }

    var kanSturen: Bool { status == .verbonden || status == .demo }

    private var centrale: CBCentralManager!
    private var apparaat: CBPeripheral?
    private var kanaal: CBCharacteristic?
    private var pulsen: [Int: Timer] = [:]
    /// Uitgangen waarvan het startbericht nog niet verstuurd is.
    private var teStarten: Set<Int> = []
    private var gekozen: [Int: Stand] = [:]
    private var herhaling: Timer?
    private var bezigSinds: Date?
    private var nogSturen = false
    private var zelfVerbroken = false

    override init() {
        if let data = UserDefaults.standard.data(forKey: "wissels"),
           let bewaard = try? JSONDecoder().decode([Wissel].self, from: data),
           bewaard.count == 4 {
            wissels = bewaard
        } else {
            wissels = Wissel.standaard
        }
        super.init()
        centrale = CBCentralManager(delegate: self, queue: .main)
    }

    private func bewaar() {
        if let data = try? JSONEncoder().encode(wissels) {
            UserDefaults.standard.set(data, forKey: "wissels")
        }
    }

    // MARK: Verbinden

    func zoek() {
        guard centrale.state == .poweredOn else { return }
        melding = nil
        gevonden = []
        status = .zoeken
        centrale.scanForPeripherals(withServices: nil)
    }

    func stopZoeken() {
        centrale.stopScan()
        if status == .zoeken { status = .losgekoppeld }
    }

    func verbind(_ kast: GevondenKast) {
        centrale.stopScan()
        zelfVerbroken = false
        status = .verbinden
        apparaat = kast.apparaat
        kast.apparaat.delegate = self
        centrale.connect(kast.apparaat)
        let doel = kast.id
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self] in
            guard let self, self.status == .verbinden, self.apparaat?.identifier == doel else { return }
            self.melding = "Verbinden lukt niet. Staat de kast aan en is de andere app afgesloten?"
            self.verbreek()
        }
    }

    func verbreek() {
        stopAlles()
        zelfVerbroken = true
        if status == .demo {
            status = .losgekoppeld
        } else if let apparaat {
            // Geef het stopbericht even de tijd om aan te komen.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
                guard let self else { return }
                self.centrale.cancelPeripheralConnection(apparaat)
                if self.apparaat === apparaat {
                    self.opruimen()
                    if self.centrale.state == .poweredOn { self.status = .losgekoppeld }
                }
            }
        }
    }

    func startDemo() {
        stopZoeken()
        melding = nil
        status = .demo
    }

    private func opruimen() {
        pulsen.values.forEach { $0.invalidate() }
        pulsen = [:]
        teStarten = []
        herhaling?.invalidate()
        herhaling = nil
        snelheden = [0, 0, 0, 0]
        kanaal = nil
        apparaat = nil
        bezigSinds = nil
        nogSturen = false
    }

    // MARK: Wissels

    /// Laat de motor heel even draaien en stopt hem daarna vanzelf.
    /// De puls begint pas te tellen als het startbericht echt verstuurd is.
    func zet(_ nummer: Int, op stand: Stand) {
        guard kanSturen else { return }
        let wissel = wissels[nummer]
        let vooruit = (stand == .rechtdoor) != wissel.omgekeerd
        pulsen[nummer]?.invalidate()
        snelheden[nummer] = Int(wissel.kracht) * (vooruit ? 1 : -1)
        gekozen[nummer] = stand
        teStarten.insert(nummer)
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        // Lukt versturen niet binnen een seconde, dan vervalt de opdracht.
        pulsen[nummer] = maakTimer(na: 1) { [weak self] in
            self?.laatVervallen(nummer)
        }
        if status == .demo {
            startPulsen()
        } else {
            verstuur()
        }
        startHerhaling()
    }

    /// Wordt aangeroepen zodra een bericht met de nieuwste snelheden verstuurd is.
    private func startPulsen() {
        for nummer in teStarten {
            pulsen[nummer]?.invalidate()
            wissels[nummer].stand = gekozen[nummer]
            pulsen[nummer] = maakTimer(na: wissels[nummer].duur) { [weak self] in
                self?.stop(nummer)
            }
        }
        teStarten = []
    }

    private func laatVervallen(_ nummer: Int) {
        guard teStarten.contains(nummer) else { return }
        melding = "De kast reageert niet. \(wissels[nummer].naam) is niet omgezet."
        stop(nummer)
    }

    /// Timer die ook doorloopt terwijl iemand scrolt; een gewone timer wacht dan.
    private func maakTimer(na seconden: TimeInterval, herhaal: Bool = false,
                           actie: @escaping () -> Void) -> Timer {
        let timer = Timer(timeInterval: seconden, repeats: herhaal) { _ in actie() }
        RunLoop.main.add(timer, forMode: .common)
        return timer
    }

    private func stop(_ nummer: Int) {
        pulsen[nummer]?.invalidate()
        pulsen[nummer] = nil
        teStarten.remove(nummer)
        snelheden[nummer] = 0
        stuurStop()
    }

    func stopAlles() {
        pulsen.values.forEach { $0.invalidate() }
        pulsen = [:]
        teStarten = []
        snelheden = [0, 0, 0, 0]
        stuurStop()
    }

    /// Stuurt de stand drie keer, voor het geval er een bericht verloren gaat.
    private func stuurStop() {
        verstuur()
        for vertraging in [0.05, 0.15] {
            DispatchQueue.main.asyncAfter(deadline: .now() + vertraging) { [weak self] in
                self?.verstuur()
            }
        }
    }

    // De originele app herhaalt commando's ook; bij langere pulsen is dat veiliger.
    private func startHerhaling() {
        herhaling?.invalidate()
        herhaling = maakTimer(na: 0.2, herhaal: true) { [weak self] in
            guard let self else { return }
            if self.snelheden.contains(where: { $0 != 0 }) {
                self.verstuur()
            } else {
                self.herhaling?.invalidate()
                self.herhaling = nil
            }
        }
    }

    // MARK: Versturen

    private func verstuur() {
        guard status == .verbonden, let apparaat, let kanaal else { return }
        let bericht = KastProtocol.bericht(snelheden)
        if kanaal.properties.contains(.writeWithoutResponse) {
            if apparaat.canSendWriteWithoutResponse {
                nogSturen = false
                apparaat.writeValue(bericht, for: kanaal, type: .withoutResponse)
                startPulsen()
            } else {
                nogSturen = true
            }
            return
        }
        // Met bevestiging: één bericht tegelijk, daarna altijd de nieuwste stand.
        if let bezigSinds {
            nogSturen = true
            if Date().timeIntervalSince(bezigSinds) > 2 {
                melding = "De kast bevestigt geen berichten. Draait er nog een motor, zet de kast dan uit."
            }
            return
        }
        nogSturen = false
        bezigSinds = Date()
        apparaat.writeValue(bericht, for: kanaal, type: .withResponse)
        startPulsen()
    }
}

// MARK: - Bluetooth

extension Motorkast: CBCentralManagerDelegate, CBPeripheralDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if status == .demo { return }
        switch central.state {
        case .poweredOn:
            status = .losgekoppeld
            zoek()
        case .poweredOff:
            opruimen()
            status = .uit("Bluetooth staat uit")
        case .unauthorized:
            opruimen()
            status = .uit("Geef Bluetooth-toegang in Instellingen")
        case .unsupported:
            status = .uit("Geen Bluetooth op dit apparaat")
        default:
            break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral,
                        advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let naam = (advertisementData[CBAdvertisementDataLocalNameKey] as? String)
            ?? peripheral.name ?? ""
        guard !naam.isEmpty else { return }
        if let i = gevonden.firstIndex(where: { $0.id == peripheral.identifier }) {
            gevonden[i].signaal = RSSI.intValue
        } else {
            gevonden.append(GevondenKast(id: peripheral.identifier, naam: naam,
                                         signaal: RSSI.intValue, apparaat: peripheral))
        }
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        peripheral.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral,
                        error: Error?) {
        opruimen()
        melding = "Verbinden mislukt"
        status = .losgekoppeld
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral,
                        error: Error?) {
        guard peripheral.identifier == apparaat?.identifier else { return }
        opruimen()
        if !zelfVerbroken { melding = "Verbinding met de kast is weggevallen" }
        if central.state == .poweredOn { status = .losgekoppeld }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        for dienst in peripheral.services ?? [] {
            peripheral.discoverCharacteristics(nil, for: dienst)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService,
                    error: Error?) {
        for kenmerk in service.characteristics ?? [] where kenmerk.uuid == KastProtocol.commando {
            kanaal = kenmerk
            melding = nil
            status = .verbonden
            stopAlles()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic,
                    error: Error?) {
        bezigSinds = nil
        if let error {
            melding = "Versturen mislukt: \(error.localizedDescription)"
            // Van een draaiende wissel is de stand nu onzeker.
            for nummer in pulsen.keys where !teStarten.contains(nummer) {
                wissels[nummer].stand = nil
            }
        }
        if nogSturen { verstuur() }
    }

    func peripheralIsReady(toSendWriteWithoutResponse peripheral: CBPeripheral) {
        if nogSturen { verstuur() }
    }
}
