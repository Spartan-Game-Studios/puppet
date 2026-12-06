// The companion app's stream without the app: sends the synthetic face to a
// VPuppet the way the phone does (same VMC messages, same datagrams).
//   swift run vpuppet-link-mock [host=127.0.0.1] [port=39539] [seconds=30] [hz=60]
import Foundation
import VPuppetLinkKit

let a = CommandLine.arguments
let host = a.count > 1 ? a[1] : "127.0.0.1"
let port = a.count > 2 ? UInt16(a[2]) ?? 39539 : 39539
let seconds = a.count > 3 ? Double(a[3]) ?? 30 : 30
let hz = a.count > 4 ? Double(a[4]) ?? 60 : 60

let sender = VMCSender(host: host, port: port)
let start = Date()
print("vpuppet-link-mock: synthetic face -> \(host):\(port) at \(Int(hz)) Hz for \(Int(seconds)) s")
var n = 0.0
while n / hz < seconds {
    sender.send(SyntheticFace.sample(at: n / hz))
    n += 1
    // On a schedule, so sleep overshoot doesn't lower the rate.
    let wait = start.addingTimeInterval(n / hz).timeIntervalSinceNow
    if wait > 0 { Thread.sleep(forTimeInterval: wait) }
}
Thread.sleep(forTimeInterval: 0.2)
print("sent \(sender.sent) samples\(sender.lastError.map { ", last error: \($0)" } ?? "")")
