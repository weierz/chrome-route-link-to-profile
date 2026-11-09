import Darwin
import Foundation

/// Extension-side timestamps for one native request, in Unix epoch milliseconds.
public struct RouteTrace: Codable, Equatable, Sendable {
    public var routeId: String?
    /// "link" for a clicked link, "navigation" for an address-bar route.
    public var kind: String?
    public var disposition: String?
    /// When the user clicked the link, or when the route page began loading.
    public var clickedAt: Double?
    /// When the source profile's extension service worker last started.
    public var workerStartedAt: Double?
    public var workerReceivedAt: Double?
    public var sourceClosedAt: Double?
    public var sentAt: Double?

    public init() {}
}

/// Records how long each stage of one native request took.
public final class RouteProbe: @unchecked Sendable {
    public private(set) var marks: [(stage: String, at: Double)] = []
    /// The Chrome process started to open a routed link, so its lifetime can be timed.
    public var chrome: Process?

    public init() {}

    public func mark(_ stage: String, at time: Double = RouteLog.now()) {
        marks.append((stage, time))
    }
}

/// Appends one JSON line per routed link to ~/Library/Logs/Profile Link Router/routes.log,
/// so an intermittent slow handoff can be traced after it happens.
public enum RouteLog {
    static let maximumSize = 1_048_576
    /// Non-routing requests are only logged when they are this slow.
    static let slowRequestMs = 500.0
    /// How long the helper waits for the Chrome process it started to hand off and exit.
    static let chromeExitWaitMs = 8_000.0

    public static var directory: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/\(Product.name)")
    }

    public static func now() -> Double { Date().timeIntervalSince1970 * 1000 }

    /// When the kernel started this process, which precedes `main` by the time it took to load.
    public static func processStartTime() -> Double? {
        var info = proc_bsdinfo()
        let size = Int32(MemoryLayout<proc_bsdinfo>.size)
        guard proc_pidinfo(getpid(), PROC_PIDTBSDINFO, 0, &info, size) == size else { return nil }
        return Double(info.pbi_start_tvsec) * 1000 + Double(info.pbi_start_tvusec) / 1000
    }

    /// Waits a bounded time for the Chrome process that forwards the link to the running browser.
    public static func waitForChrome(_ probe: RouteProbe) {
        guard let chrome = probe.chrome else { return }
        let deadline = now() + chromeExitWaitMs
        while chrome.isRunning && now() < deadline { usleep(2_000) }
        probe.mark(chrome.isRunning ? "chromeStillRunning" : "chromeExited")
    }

    public static func entry(request: NativeRequest?, response: NativeResponse, probe: RouteProbe) -> [String: Any]? {
        let trace = request?.trace
        let isRoute = request?.operation == "routeUrl"
        // Every claim is logged, so a routed link that stayed on the wrong display can be traced.
        let isClaim = request?.operation == "claimPlacements"
        let origin = trace?.clickedAt ?? trace?.sentAt ?? probe.marks.first?.at ?? now()
        var stages: [(String, Double)] = []
        if let trace {
            for (name, value) in [("click", trace.clickedAt), ("workerStarted", trace.workerStartedAt),
                                  ("workerReceived", trace.workerReceivedAt), ("sourceClosed", trace.sourceClosedAt),
                                  ("nativeSent", trace.sentAt)] {
                if let value { stages.append((name, value)) }
            }
        }
        stages += probe.marks.map { ($0.stage, $0.at) }
        let total = (stages.map(\.1).max() ?? origin) - origin
        if !isRoute && !isClaim && total < slowRequestMs { return nil }

        var offsets: [String: Int] = [:]
        for (name, value) in stages { offsets[name] = Int((value - origin).rounded()) }
        // The worker may have started long before this click; only the gaps along the path count.
        let path = stages.filter { $0.0 != "workerStarted" }.sorted { $0.1 < $1.1 }
        var slowest: (String, Double)?
        for (previous, next) in zip(path, path.dropFirst()) {
            let gap = next.1 - previous.1
            if gap > (slowest?.1 ?? -1) { slowest = ("\(previous.0)→\(next.0)", gap) }
        }

        var entry: [String: Any] = [
            "at": timestamp(origin),
            "operation": request?.operation ?? "unreadable",
            "ok": response.ok,
            "totalMs": Int(total.rounded()),
            "ms": offsets,
        ]
        if let slowest { entry["slowest"] = "\(slowest.0) \(Int(slowest.1.rounded()))ms" }
        if let trace {
            if let routeId = trace.routeId { entry["routeId"] = routeId }
            if let kind = trace.kind { entry["kind"] = kind }
            if let disposition = trace.disposition { entry["disposition"] = disposition }
            if let started = trace.workerStartedAt, let received = trace.workerReceivedAt {
                // A worker that started just before the request was woken by it.
                entry["workerAgeMs"] = Int((received - started).rounded())
            }
        }
        if isClaim {
            if let profile = request?.profileDirectory { entry["profile"] = profile }
            entry["tabs"] = request?.urls?.count ?? 0
            entry["claimed"] = response.claimedUrls?.count ?? 0
            if let display = response.display { entry["display"] = display }
        }
        if isRoute {
            if let host = request?.url.flatMap(URL.init(string:))?.host { entry["host"] = host }
            if let source = request?.sourceProfileDirectory { entry["source"] = source }
            if let target = request?.targetProfileDirectory { entry["target"] = target }
        }
        if let routed = response.routed { entry["routed"] = routed }
        if let reason = response.reason { entry["reason"] = reason }
        if let error = response.error { entry["error"] = error }
        return entry
    }

    static func timestamp(_ milliseconds: Double) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = .current
        return formatter.string(from: Date(timeIntervalSince1970: milliseconds / 1000))
    }

    public static func write(_ entry: [String: Any], to directory: URL = directory) {
        guard var line = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]) else { return }
        line.append(0x0A)
        let file = directory.appendingPathComponent("routes.log")
        let manager = FileManager.default
        try? manager.createDirectory(at: directory, withIntermediateDirectories: true)
        if let size = (try? manager.attributesOfItem(atPath: file.path))?[.size] as? Int, size > maximumSize {
            let previous = directory.appendingPathComponent("routes.1.log")
            try? manager.removeItem(at: previous)
            try? manager.moveItem(at: file, to: previous)
        }
        // O_APPEND keeps lines whole when several helpers finish at once.
        let descriptor = open(file.path, O_WRONLY | O_CREAT | O_APPEND, 0o644)
        guard descriptor >= 0 else { return }
        defer { close(descriptor) }
        _ = line.withUnsafeBytes { Darwin.write(descriptor, $0.baseAddress, $0.count) }
    }
}

