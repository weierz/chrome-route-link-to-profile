import Foundation

/// A Model Context Protocol server over stdio, one JSON-RPC message per line, that lets an
/// agent read and edit the shared rules and open links in Chrome profiles.
public struct MCPServer: Sendable {
    public static let protocolVersions = ["2025-06-18", "2025-03-26", "2024-11-05"]

    static let accessGuidance = "macOS is blocking this MCP server from reading Google Chrome data. Go to \u{F8FF} → System Settings → Privacy & Security → Files & Folders → the app that runs the MCP client (for example Claude or Terminal), turn on Google Chrome, then restart that app."

    let paths: AppPaths

    public init(paths: AppPaths) {
        self.paths = paths
    }

    /// The reply to one line, or nil for notifications, replies and blank lines.
    public func respond(to line: String) -> String? {
        guard !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        guard let parsed = try? JSONSerialization.jsonObject(with: Data(line.utf8)) else {
            return reply(id: NSNull(), error: RPCError(-32700, "Parse error."))
        }
        guard let message = parsed as? [String: Any], message["jsonrpc"] as? String == "2.0" else {
            return reply(id: NSNull(), error: RPCError(-32600, "Invalid request."))
        }
        guard let method = message["method"] as? String else { return nil }
        guard let id = message["id"] else { return nil }
        guard let params = message["params"] as? [String: Any] ?? (message["params"] == nil ? [:] : nil) else {
            return reply(id: id, error: RPCError(-32602, "Params must be an object."))
        }
        do {
            return reply(id: id, result: try handle(method, params: params))
        } catch let error as RPCError {
            return reply(id: id, error: error)
        } catch {
            return reply(id: id, error: RPCError(-32603, error.localizedDescription))
        }
    }

    func handle(_ method: String, params: [String: Any]) throws -> [String: Any] {
        switch method {
        case "initialize":
            let requested = params["protocolVersion"] as? String ?? ""
            return [
                "protocolVersion": Self.protocolVersions.contains(requested) ? requested : Self.protocolVersions[0],
                "capabilities": ["tools": ["listChanged": false]],
                "serverInfo": ["name": "profile-link-router", "title": Product.name, "version": Product.version],
                "instructions": "Rules match URLs top to bottom and the first enabled match wins. Pass the revision from get_rules as expectedRevision so an edit is refused if the rules changed after you read them.",
            ]
        case "ping":
            return [:]
        case "tools/list":
            return ["tools": Self.tools]
        case "tools/call":
            guard let name = params["name"] as? String, Self.tools.contains(where: { $0["name"] as? String == name }) else {
                throw RPCError(-32602, "Unknown tool: \(params["name"] as? String ?? "").")
            }
            guard let arguments = params["arguments"] as? [String: Any] ?? (params["arguments"] == nil ? [:] : nil) else {
                throw RPCError(-32602, "Tool arguments must be an object.")
            }
            do {
                let value = try jsonObject(call(name, Arguments(arguments)))
                return ["content": [["type": "text", "text": try text(value)]], "structuredContent": value]
            } catch {
                // macOS checks the app that started this server, not Profile Link Router.
                let message = isAccessDenied(error) ? Self.accessGuidance
                    : (error as? RouterError)?.message ?? error.localizedDescription
                return ["content": [["type": "text", "text": message]], "isError": true]
            }
        default:
            throw RPCError(-32601, "Method not found: \(method).")
        }
    }

    // MARK: - Tools

    func call(_ name: String, _ arguments: Arguments) throws -> any Encodable {
        let store = ConfigStore(paths: paths)
        let discovery = ProfileDiscovery(paths: paths)
        switch name {
        case "list_profiles":
            return ["profiles": try discovery.profiles()]
        case "get_rules":
            return RuleSnapshot(try store.load())
        case "test_url":
            let url = try arguments.webURL()
            let config = try store.load()
            guard config.enabled else { return URLTest(url: url.absoluteString, openURL: url.absoluteString, outcome: "routingOff") }
            let (resolved, rule) = try RouteEngine(paths: paths).resolve(url)
            return URLTest(url: url.absoluteString, openURL: resolved.absoluteString, outcome: rule == nil ? "noMatch" : "matched",
                           ruleId: rule?.id, rulePosition: rule.flatMap { rule in config.rules.firstIndex { $0.id == rule.id } }.map { $0 + 1 },
                           profileDirectory: rule?.targetProfileDirectory)
        case "open_url":
            let url = try arguments.webURL()
            if let profile = try arguments.string("profile") {
                let directory = try profileDirectory(profile, in: try discovery.profiles())
                try ChromeLauncher(paths: paths).launch(url, profileDirectory: directory,
                                                        placeOnDisplay: try store.load().profileDisplays[directory] != nil)
                return URLOpening(opened: true, reason: "profileRequested", profileDirectory: directory)
            }
            let outcome = try RouteEngine(paths: paths).routeExternal(url)
            return URLOpening(opened: outcome.opened, reason: outcome.reason, profileDirectory: outcome.targetProfileDirectory)
        case "set_routing":
            let enabled = try arguments.requiredBool("enabled")
            return RuleEdit(snapshot: RuleSnapshot(try store.update(expectedRevision: try arguments.revision()) { $0.enabled = enabled }))
        case "set_profile_routing":
            let directory = try profileDirectory(try arguments.requiredString("profile"), in: try discovery.profiles())
            let enabled = try arguments.requiredBool("enabled")
            return RuleEdit(snapshot: RuleSnapshot(try store.update(expectedRevision: try arguments.revision()) {
                $0.profileRouting[directory] = enabled
            }))
        case "set_profile_display":
            let directory = try profileDirectory(try arguments.requiredString("profile"), in: try discovery.profiles())
            let display = try arguments.string("display")
            return RuleEdit(snapshot: RuleSnapshot(try store.update(expectedRevision: try arguments.revision()) {
                $0.profileDisplays[directory] = display?.isEmpty == false ? display : nil
            }))
        default:
            return try editRules(name, arguments, store: store, profiles: try discovery.profiles())
        }
    }

    func editRules(_ name: String, _ arguments: Arguments, store: ConfigStore, profiles: [ChromeProfile]) throws -> RuleEdit {
        let known = Set(profiles.map(\.directory))
        var edited: RouteRule?
        let config = try store.update(expectedRevision: try arguments.revision(), knownProfiles: known) { config in
            switch name {
            case "add_rule":
                var rule = RouteRule(name: try arguments.string("name") ?? "", enabled: try arguments.bool("enabled") ?? true,
                                     matchType: try arguments.matchType() ?? .contains, pattern: try arguments.requiredString("pattern"),
                                     targetProfileDirectory: try profileDirectory(try arguments.requiredString("profile"), in: profiles))
                try applyTargetURL(arguments, to: &rule)
                let position = try arguments.int("position") ?? 1
                guard (1...config.rules.count + 1).contains(position) else {
                    throw RouterError("position must be from 1 to \(config.rules.count + 1).")
                }
                config.rules.insert(rule, at: position - 1)
                edited = rule
            case "update_rule":
                let index = try ruleIndex(arguments, in: config)
                var rule = config.rules[index]
                if let value = try arguments.string("name") { rule.name = value }
                if let value = try arguments.bool("enabled") { rule.enabled = value }
                if let value = try arguments.matchType() { rule.matchType = value }
                if let value = try arguments.string("pattern") { rule.pattern = value }
                // A rule may keep a destination that is missing now, but not move to one.
                if let value = try arguments.string("profile"), value != rule.targetProfileDirectory {
                    rule.targetProfileDirectory = try profileDirectory(value, in: profiles)
                }
                try applyTargetURL(arguments, to: &rule)
                config.rules[index] = rule
                edited = rule
            case "delete_rule":
                config.rules.remove(at: try ruleIndex(arguments, in: config))
            case "move_rule":
                let index = try ruleIndex(arguments, in: config)
                let position = try arguments.requiredInt("position")
                guard (1...config.rules.count).contains(position) else {
                    throw RouterError("position must be from 1 to \(config.rules.count).")
                }
                config.rules.insert(config.rules.remove(at: index), at: position - 1)
            default:
                throw RouterError("Unknown tool: \(name).")
            }
            try checkRules(config.rules, edited: edited, profiles: known)
        }
        return RuleEdit(rule: edited, snapshot: RuleSnapshot(config))
    }

    /// Refuses what the Rules page refuses: empty or invalid patterns, a second rule for the
    /// same URLs, and conversions that would loop.
    func checkRules(_ rules: [RouteRule], edited: RouteRule?, profiles: Set<String>) throws {
        if let rule = edited {
            if rule.pattern.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { throw RouterError("pattern must not be empty.") }
            if rule.matchType == .regex, (try? NSRegularExpression(pattern: rule.pattern)) == nil {
                throw RouterError("pattern is not a valid regular expression.")
            }
            // Numbered as get_rules listed them before this edit.
            let others = rules.filter { $0.id != rule.id }
            if let duplicate = others.firstIndex(where: { Matcher.conditionKey($0) == Matcher.conditionKey(rule) }) {
                throw RouterError("Rule \(duplicate + 1) already matches the same URLs. Update that rule instead.")
            }
        }
        guard let loop = Matcher.firstConversionLoop(rules, profiles: profiles) else { return }
        if loop.count == 2 && loop[0].id == loop[1].id {
            throw RouterError("The converted URL matches rule \(position(of: loop[0], in: rules))’s own pattern, so it would be converted again.")
        }
        throw RouterError("Rules \(loop.map { String(position(of: $0, in: rules)) }.joined(separator: " → ")) would keep converting each other’s URLs.")
    }

    private func position(of rule: RouteRule, in rules: [RouteRule]) -> Int {
        (rules.firstIndex { $0.id == rule.id } ?? 0) + 1
    }

    private func applyTargetURL(_ arguments: Arguments, to rule: inout RouteRule) throws {
        guard let value = try arguments.string("targetURL") else { return }
        if value.isEmpty {
            rule.targetURL = nil
            return
        }
        guard Matcher.normalizedWebURL(value) != nil else { throw RouterError("targetURL must be an HTTP or HTTPS URL.") }
        rule.targetURL = value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func ruleIndex(_ arguments: Arguments, in config: RouterConfig) throws -> Int {
        let id = try arguments.requiredString("id")
        guard let index = config.rules.firstIndex(where: { $0.id.caseInsensitiveCompare(id) == .orderedSame }) else {
            throw RouterError("No rule has id \(id). Call get_rules for the current rules.")
        }
        return index
    }

    /// Accepts a profile's directory or, when it is unambiguous, its display name.
    func profileDirectory(_ value: String, in profiles: [ChromeProfile]) throws -> String {
        if let profile = profiles.first(where: { $0.directory == value }) { return profile.directory }
        let named = profiles.filter { $0.displayName.caseInsensitiveCompare(value) == .orderedSame }
        if named.count == 1 { return named[0].directory }
        if named.count > 1 { throw RouterError("Several Chrome profiles are named \(value). Use the profile directory instead.") }
        throw RouterError("No Chrome profile is named \(value). Call list_profiles for the available profiles.")
    }

    // MARK: - JSON-RPC

    private func reply(id: Any, result: [String: Any]) -> String {
        encodeLine(["jsonrpc": "2.0", "id": id, "result": result])
    }

    private func reply(id: Any, error: RPCError) -> String {
        encodeLine(["jsonrpc": "2.0", "id": id, "error": ["code": error.code, "message": error.message]])
    }

    private func encodeLine(_ message: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: message, options: [.withoutEscapingSlashes])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    private func jsonObject(_ value: any Encodable) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    private func text(_ value: Any) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        return String(decoding: data, as: UTF8.self)
    }
}

struct RPCError: Error {
    let code: Int
    let message: String

    init(_ code: Int, _ message: String) {
        self.code = code
        self.message = message
    }
}

struct RuleEdit: Encodable {
    var rule: RouteRule?
    var snapshot: RuleSnapshot
}

struct URLTest: Encodable {
    var url: String
    var openURL: String
    /// `matched`, `noMatch` (opens normally), or `routingOff`.
    var outcome: String
    var ruleId: String?
    var rulePosition: Int?
    var profileDirectory: String?
}

struct URLOpening: Encodable {
    var opened: Bool
    var reason: String
    var profileDirectory: String?
}

/// A tool call's arguments, with type checks that report the argument by name.
struct Arguments {
    let values: [String: Any]

    init(_ values: [String: Any]) {
        self.values = values
    }

    func string(_ key: String) throws -> String? {
        guard let value = values[key], !(value is NSNull) else { return nil }
        guard let string = value as? String else { throw RouterError("\(key) must be a string.") }
        return string
    }

    func requiredString(_ key: String) throws -> String {
        guard let value = try string(key) else { throw RouterError("\(key) is required.") }
        return value
    }

    func bool(_ key: String) throws -> Bool? {
        guard let value = values[key], !(value is NSNull) else { return nil }
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw RouterError("\(key) must be true or false.")
        }
        return number.boolValue
    }

    func requiredBool(_ key: String) throws -> Bool {
        guard let value = try bool(key) else { throw RouterError("\(key) is required.") }
        return value
    }

    func int64(_ key: String) throws -> Int64? {
        guard let value = values[key], !(value is NSNull) else { return nil }
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue == number.doubleValue.rounded(), abs(number.doubleValue) < 9e15
        else { throw RouterError("\(key) must be an integer.") }
        return number.int64Value
    }

    func int(_ key: String) throws -> Int? {
        try int64(key).map { Int($0) }
    }

    func requiredInt(_ key: String) throws -> Int {
        guard let value = try int(key) else { throw RouterError("\(key) is required.") }
        return value
    }

    func revision() throws -> Int64? {
        try int64("expectedRevision")
    }

    func matchType() throws -> MatchType? {
        guard let value = try string("matchType") else { return nil }
        guard let type = MatchType(rawValue: value) else {
            throw RouterError("matchType must be contains, startsWith, equals, or regex.")
        }
        return type
    }

    func webURL() throws -> URL {
        let raw = try requiredString("url").trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: raw), Matcher.isSupportedWebURL(url), url.host?.isEmpty == false else {
            throw RouterError("url must be an HTTP or HTTPS URL.")
        }
        return url
    }
}

// MARK: - Tool definitions

extension MCPServer {
    static var tools: [[String: Any]] {
        let revision: [String: Any] = [
            "type": "integer",
            "description": "The revision from get_rules. The edit is refused if the rules have changed since.",
        ]
        let profile: [String: Any] = ["type": "string", "description": "A Chrome profile directory or display name from list_profiles."]
        let matchType: [String: Any] = [
            "type": "string", "enum": ["contains", "startsWith", "equals", "regex"],
            "description": "contains: the URL contains the pattern. startsWith: the URL starts with it; without a scheme it is compared from the host. equals: the same URL. regex: a case-insensitive regular expression found anywhere in the URL.",
        ]
        let targetURL: [String: Any] = [
            "type": "string",
            "description": "Open this HTTP or HTTPS URL instead of the matching one. An empty string removes the conversion.",
        ]
        let id: [String: Any] = ["type": "string", "description": "The rule's id from get_rules."]
        func schema(_ properties: [String: Any], required: [String] = []) -> [String: Any] {
            ["type": "object", "properties": properties, "required": required, "additionalProperties": false]
        }
        func tool(_ name: String, _ title: String, _ description: String, _ input: [String: Any],
                  readOnly: Bool = false, destructive: Bool = false, idempotent: Bool = true, openWorld: Bool = false) -> [String: Any] {
            ["name": name, "title": title, "description": description, "inputSchema": input,
             "annotations": ["readOnlyHint": readOnly, "destructiveHint": destructive, "idempotentHint": idempotent, "openWorldHint": openWorld]]
        }
        return [
            tool("list_profiles", "List Chrome profiles",
                 "Lists the local Google Chrome profiles: directory (used in rules) and display name. Default comes first.",
                 schema([:]), readOnly: true),
            tool("get_rules", "Get routing rules",
                 "Returns the routing configuration: revision, the master switch (enabled), rules in matching order, profileRouting (per source profile; a missing entry means on), and profileDisplays (per destination profile, the display its routed links open on).",
                 schema([:]), readOnly: true),
            tool("test_url", "Test a URL",
                 "Shows where a link from another app would open, without opening it: the matching rule, the URL after conversions, and the profile.",
                 schema(["url": ["type": "string", "description": "An HTTP or HTTPS URL."]], required: ["url"]), readOnly: true),
            tool("open_url", "Open a URL",
                 "Opens an HTTP or HTTPS URL in Chrome. With profile, opens it in that profile; otherwise follows the rules like a link from another app and opens unmatched links normally.",
                 schema(["url": ["type": "string", "description": "An HTTP or HTTPS URL."], "profile": profile], required: ["url"]),
                 idempotent: false, openWorld: true),
            tool("add_rule", "Add a rule",
                 "Adds a rule that opens matching URLs in a profile, optionally converting them to targetURL first. New rules go first unless position says otherwise.",
                 schema(["pattern": ["type": "string"], "matchType": matchType, "profile": profile, "targetURL": targetURL,
                         "name": ["type": "string"], "enabled": ["type": "boolean"],
                         "position": ["type": "integer", "minimum": 1, "description": "1 is first. Defaults to 1."],
                         "expectedRevision": revision],
                        required: ["pattern", "profile"]),
                 idempotent: false),
            tool("update_rule", "Update a rule", "Changes the given fields of a rule and keeps the others.",
                 schema(["id": id, "pattern": ["type": "string"], "matchType": matchType, "profile": profile, "targetURL": targetURL,
                         "name": ["type": "string"], "enabled": ["type": "boolean"], "expectedRevision": revision],
                        required: ["id"])),
            tool("delete_rule", "Delete a rule", "Deletes a rule.", schema(["id": id, "expectedRevision": revision], required: ["id"]),
                 destructive: true),
            tool("move_rule", "Move a rule", "Moves a rule to a position in the matching order.",
                 schema(["id": id, "position": ["type": "integer", "minimum": 1, "description": "1 is first."], "expectedRevision": revision],
                        required: ["id", "position"])),
            tool("set_routing", "Turn routing on or off", "Turns all routing on or off. Rules and profile switches are kept.",
                 schema(["enabled": ["type": "boolean"], "expectedRevision": revision], required: ["enabled"])),
            tool("set_profile_routing", "Turn routing from a profile on or off",
                 "Turns routing of links opened in a profile on or off. It does not stop links being routed to that profile.",
                 schema(["profile": profile, "enabled": ["type": "boolean"], "expectedRevision": revision], required: ["profile", "enabled"])),
            tool("set_profile_display", "Choose the display a profile opens links on",
                 "Sets the display that links routed to a profile open on, when it is connected. Omit display or pass an empty string to let Chrome choose.",
                 schema(["profile": profile,
                         "display": ["type": "string", "description": "\(DisplayPreference.builtIn) for the Mac's built-in screen, or an external display's name as Chrome reports it."],
                         "expectedRevision": revision], required: ["profile"])),
        ]
    }
}
