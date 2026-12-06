import Foundation

/// OSC 1.0 encoding: messages and bundles, big-endian, 4-byte aligned.
public enum OSCArg: Equatable {
    case string(String)
    case float(Float)
    case int(Int32)
}

public struct OSCMessage: Equatable {
    public var address: String
    public var args: [OSCArg]

    public init(_ address: String, _ args: [OSCArg] = []) {
        self.address = address
        self.args = args
    }

    public func encoded() -> Data {
        var d = Data()
        d.appendOSCString(address)
        var tags = ","
        for a in args {
            switch a {
            case .string: tags += "s"
            case .float: tags += "f"
            case .int: tags += "i"
            }
        }
        d.appendOSCString(tags)
        for a in args {
            switch a {
            case .string(let s): d.appendOSCString(s)
            case .float(let f): d.appendBE(f.bitPattern)
            case .int(let i): d.appendBE(UInt32(bitPattern: i))
            }
        }
        return d
    }
}

public enum OSC {
    /// `#bundle`, an "immediately" time tag, then each message with its size.
    public static func bundle(_ messages: [OSCMessage]) -> Data {
        var d = Data()
        d.appendOSCString("#bundle")
        d.appendBE(UInt32(0))
        d.appendBE(UInt32(1))
        for m in messages {
            let e = m.encoded()
            d.appendBE(UInt32(e.count))
            d.append(e)
        }
        return d
    }

    /// Split messages into bundles of at most `maxBytes` each (a message never splits).
    public static func bundles(_ messages: [OSCMessage], maxBytes: Int) -> [Data] {
        var out: [Data] = []
        var current: [OSCMessage] = []
        var size = 16 // "#bundle\0" + time tag
        for m in messages {
            let n = m.encoded().count + 4
            if !current.isEmpty && size + n > maxBytes {
                out.append(bundle(current))
                current = []
                size = 16
            }
            current.append(m)
            size += n
        }
        if !current.isEmpty { out.append(bundle(current)) }
        return out
    }
}

extension Data {
    mutating func appendOSCString(_ s: String) {
        let bytes = Array(s.utf8)
        append(contentsOf: bytes)
        let pad = 4 - bytes.count % 4 // at least one NUL
        append(contentsOf: [UInt8](repeating: 0, count: pad))
    }

    mutating func appendBE(_ v: UInt32) {
        var be = v.bigEndian
        Swift.withUnsafeBytes(of: &be) { append(contentsOf: $0) }
    }
}
