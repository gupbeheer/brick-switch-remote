import Combine
import Foundation

/// All motor boxes: saves them, and does what concerns every box.
final class Boxes: ObservableObject {
    @Published private(set) var all: [MotorBox] = []

    private let store: UserDefaults
    private let radio: SharedAdvertiser
    private let pairingTime: TimeInterval
    private let newLink: () -> BoxLink
    private var watching: [UUID: AnyCancellable] = [:]
    private var demo = false
    private var resumeSearch: Timer?

    /// The arguments are only different in tests.
    init(store: UserDefaults = .standard, advertiser: Advertiser = BluetoothAdvertiser(),
         pairingTime: TimeInterval = 3.5, newLink: @escaping () -> BoxLink = { BluetoothLink() }) {
        self.store = store
        self.newLink = newLink
        self.pairingTime = pairingTime
        radio = SharedAdvertiser(radio: advertiser)
        let saved = store.data(forKey: "boxes").flatMap { try? JSONDecoder().decode([BoxSettings].self, from: $0) }
        for settings in saved ?? [.beforeBoxes(in: store)] { insert(settings) }
    }

    private func insert(_ settings: BoxSettings) {
        let box = MotorBox(settings: settings, advertiser: radio.port(),
                           link: settings.kind.broadcasts ? nil : newLink(), pairingTime: pairingTime)
        box.settingsChanged = { [weak self] in self?.save() }
        box.pulsingChanged = { [weak self] in self?.pauseSearches() }
        // The main screen shows the trains and switches of all boxes.
        watching[box.id] = box.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }
        all.append(box)
        if demo { box.startDemo() }
    }

    private func save() {
        if let data = try? JSONEncoder().encode(all.map(\.settings)) {
            store.set(data, forKey: "boxes")
        }
    }

    /// No box searches while a switch is thrown on any of them.
    private func pauseSearches() {
        resumeSearch?.invalidate()
        if all.contains(where: \.isPulsing) {
            all.forEach { $0.pausesSearch = true }
            return
        }
        // The stop at the end of the pulse is sent a few times.
        let timer = Timer(timeInterval: 0.5, repeats: false) { [weak self] _ in
            self?.all.forEach { $0.pausesSearch = false }
        }
        RunLoop.main.add(timer, forMode: .common)
        resumeSearch = timer
    }

    // MARK: Adding and removing

    /// Boxes of one broadcast kind all hear the same packets, so a second one would only copy the first.
    func canAdd(_ kind: BoxKind) -> Bool {
        !kind.broadcasts || !all.contains { $0.kind == kind }
    }

    func add(_ kind: BoxKind) {
        guard canAdd(kind) else { return }
        var settings = BoxSettings(kind: kind)
        let names = all.map(\.displayName)
        if names.contains(kind.name) {
            settings.name = (2...).lazy.map { "\(kind.name) \($0)" }.first { !names.contains($0) }!
        }
        insert(settings)
        save()
    }

    func remove(_ box: MotorBox) {
        box.disconnect()
        watching[box.id] = nil
        all.removeAll { $0 === box }
        save()
        // It still has to send its Stop.
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { withExtendedLifetime(box) {} }
    }

    /// Whether another box is connected to this Bluetooth device.
    func isTaken(_ device: UUID, by box: MotorBox) -> Bool {
        all.contains { $0 !== box && $0.connectedDevice == device }
    }

    // MARK: Every box

    var canSend: Bool { all.contains(where: \.canSend) }
    var keepsScreenOn: Bool { all.contains(where: \.keepsScreenOn) }

    func stopAll() { all.forEach { $0.stopAll() } }

    /// Before the app goes to the background.
    func leaveForeground() { all.forEach { $0.leaveForeground() } }

    func startDemo() {
        demo = true
        all.forEach { $0.startDemo() }
    }

    func endDemo() {
        demo = false
        all.filter { $0.status == .demo }.forEach { $0.disconnect() }
    }
}
