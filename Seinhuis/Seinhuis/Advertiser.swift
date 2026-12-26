import CoreBluetooth

/// Sends Bluetooth advertisements: how the A Series and Xinlijie boxes are driven.
protocol Advertiser: AnyObject {
    var delegate: AdvertiserDelegate? { get set }
    /// Bluetooth on and allowed.
    var isReady: Bool { get }
    /// Advertises these service UUIDs, replacing what was advertised before.
    /// The same list again reports "started" at once.
    func advertise(_ uuids: [CBUUID])
    func stopAdvertising()
}

protocol AdvertiserDelegate: AnyObject {
    /// The latest list is now on the air.
    func advertiserDidStart(_ advertiser: Advertiser)
    func advertiser(_ advertiser: Advertiser, failedWith message: String)
    func advertiserStateChanged(_ advertiser: Advertiser, state: CBManagerState)
}

/// Advertiser using CBPeripheralManager. Only works while the app is in the foreground:
/// in the background iOS moves service UUIDs to an area other devices can't read.
final class BluetoothAdvertiser: NSObject, Advertiser {
    weak var delegate: AdvertiserDelegate?
    /// Created on first use, so the Bluetooth question only appears when needed.
    private var manager: CBPeripheralManager?
    /// What should be on the air; nil = nothing.
    private var wanted: [CBUUID]?
    /// What is on the air now.
    private var current: [CBUUID]?
    /// A start that has not been confirmed yet.
    private var starting: [CBUUID]?

    var isReady: Bool { manager?.state == .poweredOn }

    func advertise(_ uuids: [CBUUID]) {
        wanted = uuids
        // A start is in flight: its callback starts the latest list.
        if starting != nil { return }
        if uuids == current, manager?.isAdvertising == true {
            delegate?.advertiserDidStart(self)
            return
        }
        guard let manager else {
            // Starts once Bluetooth reports it is on.
            manager = CBPeripheralManager(delegate: self, queue: .main)
            return
        }
        if manager.state == .poweredOn { start() }
    }

    func stopAdvertising() {
        wanted = nil
        guard starting == nil else { return }
        manager?.stopAdvertising()
        current = nil
    }

    private func start() {
        guard let manager, let wanted else { return }
        starting = wanted
        manager.stopAdvertising()
        current = nil
        manager.startAdvertising([CBAdvertisementDataServiceUUIDsKey: wanted])
    }
}

extension BluetoothAdvertiser: CBPeripheralManagerDelegate {
    func peripheralManagerDidUpdateState(_ peripheral: CBPeripheralManager) {
        if peripheral.state != .poweredOn {
            starting = nil
            current = nil
        }
        delegate?.advertiserStateChanged(self, state: peripheral.state)
        if peripheral.state == .poweredOn, wanted != nil, starting == nil { start() }
    }

    func peripheralManagerDidStartAdvertising(_ peripheral: CBPeripheralManager, error: Error?) {
        let started = starting
        starting = nil
        if let error {
            delegate?.advertiser(self, failedWith: error.localizedDescription)
            return
        }
        current = started
        guard let wanted else {
            // Stopped while starting.
            peripheral.stopAdvertising()
            current = nil
            return
        }
        if wanted != started {
            start()
        } else {
            delegate?.advertiserDidStart(self)
        }
    }
}
