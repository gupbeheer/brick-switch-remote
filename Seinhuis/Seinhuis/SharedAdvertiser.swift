import CoreBluetooth

/// Lets several boxes use the one advertisement iOS sends. Each box gets a port.
/// A change goes on the air at once, unless a change for another box has not had its time yet:
/// else a Stop could be replaced before its box heard it. With no changes the boxes take turns,
/// as a box that hears nothing for long switches itself off.
/// Same rules as `sharedRadio.ts` in Seinhuis TMS, where they work on real boxes.
final class SharedAdvertiser: AdvertiserDelegate {
    private final class Port: Advertiser {
        weak var delegate: AdvertiserDelegate?
        /// What this box should hear; nil = nothing.
        var packet: [CBUUID]?
        /// The box was told that `packet` is on the air.
        var reported = false
        /// When `packet` was asked for.
        var asked = Date.distantPast
        private let shared: SharedAdvertiser

        init(_ shared: SharedAdvertiser) { self.shared = shared }

        var isReady: Bool { shared.radio.isReady }
        func advertise(_ uuids: [CBUUID]) { shared.advertise(uuids, for: self) }
        func stopAdvertising() { shared.stop(self) }
    }

    private struct WeakPort { weak var port: Port? }

    private let radio: Advertiser
    /// How long a packet stays on the air before that of another box replaces it.
    private let slot: TimeInterval
    private var known: [WeakPort] = []
    /// The ports with something to send.
    private var active: [Port] = []
    private var onAir: Port?
    /// A start the radio has not confirmed yet, with its packet.
    private var sending: (port: Port, packet: [CBUUID])?
    private var since = Date.distantPast
    /// What is on the air is a change, not just a turn.
    private var changed = false
    private var timer: Timer?

    init(radio: Advertiser, slot: TimeInterval = 0.1) {
        self.radio = radio
        self.slot = slot
        radio.delegate = self
    }

    func port() -> Advertiser {
        let port = Port(self)
        known = known.filter { $0.port != nil } + [WeakPort(port: port)]
        return port
    }

    private func advertise(_ uuids: [CBUUID], for port: Port) {
        if port.packet == uuids {
            // Still waiting for its turn.
            guard port.reported else { return }
            // With more boxes it is sent again in turns anyway. Alone, the radio checks itself.
            guard active.count == 1, sending == nil else {
                port.delegate?.advertiserDidStart(port)
                return
            }
        } else {
            port.asked = Date()
        }
        port.packet = uuids
        port.reported = false
        if !active.contains(where: { $0 === port }) { active.append(port) }
        next()
    }

    private func stop(_ port: Port) {
        port.packet = nil
        active.removeAll { $0 === port }
        if onAir === port { onAir = nil }
        if sending?.port === port { sending = nil }
        if active.isEmpty {
            timer?.invalidate()
            radio.stopAdvertising()
        } else {
            next()
        }
    }

    /// Sends what is due now, or sets a timer for it.
    private func next() {
        guard sending == nil else { return }
        timer?.invalidate()
        let waiting = active.filter { !$0.reported }
        let now = Date()
        if let other = waiting.filter({ $0 !== onAir }).min(by: { $0.asked < $1.asked }) {
            // Changes for the box on the air start its time again, so there is a limit to the wait.
            let due = changed && onAir != nil
                ? min(since.addingTimeInterval(slot), other.asked.addingTimeInterval(2 * slot)) : now
            if now >= due { return send(other) }
            wake(at: due)
        }
        if let own = waiting.first(where: { $0 === onAir }) { return send(own) }
        guard waiting.isEmpty, let turn = nextTurn() else { return }
        let due = since.addingTimeInterval(slot)
        if now >= due { send(turn) } else { wake(at: due) }
    }

    /// The box after the one on the air, if there is another.
    private func nextTurn() -> Port? {
        let start = active.firstIndex { $0 === onAir }.map { $0 + 1 } ?? 0
        return (active[start...] + active[..<start]).first { $0 !== onAir }
    }

    private func wake(at date: Date) {
        let timer = Timer(timeInterval: max(0, date.timeIntervalSinceNow), repeats: false) { [weak self] _ in
            self?.next()
        }
        // Also while someone scrolls.
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func send(_ port: Port) {
        guard let packet = port.packet else { return }
        sending = (port, packet)
        radio.advertise(packet)
    }

    // MARK: From the radio

    func advertiserDidStart(_ advertiser: Advertiser) {
        guard let (port, packet) = sending else { return }
        sending = nil
        onAir = port
        since = Date()
        changed = !port.reported
        // Else it changed in the meantime, and the new packet still has to go out.
        if !port.reported, port.packet == packet {
            port.reported = true
            port.delegate?.advertiserDidStart(port)
        }
        next()
    }

    func advertiser(_ advertiser: Advertiser, failedWith message: String) {
        guard let port = sending?.port else { return }
        sending = nil
        onAir = nil
        since = Date()
        if !port.reported {
            // Reported as failed, so it must not come on with a later turn.
            port.packet = nil
            active.removeAll { $0 === port }
            port.delegate?.advertiser(port, failedWith: message)
        }
        next()
    }

    func advertiserStateChanged(_ advertiser: Advertiser, state: CBManagerState) {
        if [.poweredOff, .unauthorized, .unsupported].contains(state) {
            // Else a motor would start by itself once Bluetooth is back.
            active.forEach { $0.packet = nil }
            active = []
            onAir = nil
            sending = nil
            timer?.invalidate()
            radio.stopAdvertising()
        }
        for port in known.compactMap(\.port) { port.delegate?.advertiserStateChanged(port, state: state) }
    }
}
