import Foundation
import Network

/// Sends face samples to VPuppet's VMC input over UDP.
public final class VMCSender {
    public let host: String
    public let port: UInt16
    private let connection: NWConnection
    private let queue = DispatchQueue(label: "vpuppet.link.sender")
    public private(set) var sent = 0
    public private(set) var lastError: String?

    public init(host: String, port: UInt16) {
        self.host = host
        self.port = port
        connection = NWConnection(host: NWEndpoint.Host(host), port: NWEndpoint.Port(rawValue: port)!, using: .udp)
        connection.stateUpdateHandler = { [weak self] state in
            if case .failed(let e) = state { self?.lastError = e.localizedDescription }
            if case .waiting(let e) = state { self?.lastError = e.localizedDescription }
        }
        connection.start(queue: queue)
    }

    public func send(_ sample: FaceSample) {
        for d in VMC.datagrams(for: sample) {
            connection.send(content: d, completion: .contentProcessed { [weak self] e in
                if let e { self?.lastError = e.localizedDescription }
            })
        }
        sent += 1
    }

    public func cancel() { connection.cancel() }
}

/// A VPuppet on the local network, as its Bonjour advert describes it.
public struct VPuppetService: Hashable, Identifiable {
    public var name: String
    public var host: String
    public var port: UInt16
    public var id: String { "\(name)@\(host):\(port)" }
}

/// Finds VPuppets that advertise their VMC input (`_vpuppet-vmc._udp`, see
/// src-tauri/src/vmc_in.rs). Resolves each to a host and port.
public final class VPuppetBrowser {
    public static let serviceType = "_vpuppet-vmc._udp"
    private var browser: NWBrowser?
    private let queue = DispatchQueue(label: "vpuppet.link.browser")
    public var onChange: (([VPuppetService]) -> Void)?
    private var found: [String: VPuppetService] = [:]

    public init() {}

    public func start() {
        let b = NWBrowser(for: .bonjour(type: Self.serviceType, domain: nil), using: .udp)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            guard let self else { return }
            let names = Set(results.compactMap { r -> String? in
                if case .service(let name, _, _, _) = r.endpoint { return name }
                return nil
            })
            found = found.filter { names.contains($0.key) }
            onChange?(Array(found.values))
            for r in results { resolve(r.endpoint) }
        }
        b.start(queue: queue)
        browser = b
    }

    public func stop() {
        browser?.cancel()
        browser = nil
    }

    /// Bonjour gives a service name; a throwaway connection resolves it to an address.
    private func resolve(_ endpoint: NWEndpoint) {
        guard case .service(let name, _, _, _) = endpoint, found[name] == nil else { return }
        let c = NWConnection(to: endpoint, using: .udp)
        c.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            if case .ready = state, case .hostPort(let host, let port)? = c.currentPath?.remoteEndpoint {
                var h = "\(host)"
                if let pct = h.firstIndex(of: "%") { h = String(h[..<pct]) } // drop an IPv6 scope
                found[name] = VPuppetService(name: name, host: h, port: port.rawValue)
                onChange?(Array(found.values))
                c.cancel()
            } else if case .failed = state {
                c.cancel()
            }
        }
        c.start(queue: queue)
    }
}
