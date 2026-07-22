import Foundation

public struct NativeRequest: Codable, Sendable {
    public let operation: String
    public let url: String?
    public let sourceProfileDirectory: String?
    public let targetProfileDirectory: String?
    public let profileAccountId: String?
    public let profileAccountEmail: String?

    public init(
        operation: String,
        url: String? = nil,
        sourceProfileDirectory: String? = nil,
        targetProfileDirectory: String? = nil,
        profileAccountId: String? = nil,
        profileAccountEmail: String? = nil
    ) {
        self.operation = operation
        self.url = url
        self.sourceProfileDirectory = sourceProfileDirectory
        self.targetProfileDirectory = targetProfileDirectory
        self.profileAccountId = profileAccountId
        self.profileAccountEmail = profileAccountEmail
    }
}

public struct NativeResponse: Codable, Sendable {
    public let ok: Bool
    public let error: String?
    public let profiles: [ChromeProfile]?
    public let snapshot: RuleSnapshot?
    public let routed: Bool?
    public let reason: String?
    public let targetProfileDirectory: String?
    public let profileDirectory: String?
    public let appVersion: String?

    public init(
        ok: Bool,
        error: String? = nil,
        profiles: [ChromeProfile]? = nil,
        snapshot: RuleSnapshot? = nil,
        routed: Bool? = nil,
        reason: String? = nil,
        targetProfileDirectory: String? = nil,
        profileDirectory: String? = nil,
        appVersion: String? = nil
    ) {
        self.ok = ok
        self.error = error
        self.profiles = profiles
        self.snapshot = snapshot
        self.routed = routed
        self.reason = reason
        self.targetProfileDirectory = targetProfileDirectory
        self.profileDirectory = profileDirectory
        self.appVersion = appVersion
    }

    public static func failure(_ error: Error) -> NativeResponse {
        NativeResponse(ok: false, error: error.localizedDescription)
    }

    public static func failure(_ message: String) -> NativeResponse {
        NativeResponse(ok: false, error: message)
    }
}

public enum NativeMessageIOError: LocalizedError {
    case missingHeader
    case invalidLength
    case incompleteMessage

    public var errorDescription: String? {
        switch self {
        case .missingHeader: "Native message header is missing."
        case .invalidLength: "Native message length is invalid."
        case .incompleteMessage: "Native message ended before the declared length."
        }
    }
}

public enum NativeMessageIO {
    public static let maximumMessageSize = 1_048_576

    public static func readFramedMessage(from handle: FileHandle) throws -> Data {
        guard let header = try handle.read(upToCount: 4), header.count == 4 else {
            throw NativeMessageIOError.missingHeader
        }
        let bytes = [UInt8](header)
        let length = Int(bytes[0]) | (Int(bytes[1]) << 8) | (Int(bytes[2]) << 16) | (Int(bytes[3]) << 24)
        guard length > 0, length <= maximumMessageSize else {
            throw NativeMessageIOError.invalidLength
        }
        guard let payload = try handle.read(upToCount: length), payload.count == length else {
            throw NativeMessageIOError.incompleteMessage
        }
        return payload
    }

    public static func framedData<T: Encodable>(for value: T) throws -> Data {
        let payload = try JSONEncoder().encode(value)
        guard payload.count <= maximumMessageSize else { throw NativeMessageIOError.invalidLength }
        var length = UInt32(payload.count).littleEndian
        var framed = withUnsafeBytes(of: &length) { Data($0) }
        framed.append(payload)
        return framed
    }

    public static func writeFramedMessage<T: Encodable>(_ value: T, to handle: FileHandle) throws {
        try handle.write(contentsOf: framedData(for: value))
    }
}
