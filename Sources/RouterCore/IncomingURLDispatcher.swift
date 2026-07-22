import Foundation

public enum IncomingURLAction: Equatable {
    case showRules
    case route(URL)
    case ignore
}

public enum IncomingURLDispatcher {
    public static func action(for url: URL) -> IncomingURLAction {
        if url.scheme?.lowercased() == ProjectConstants.appURLScheme {
            return url.host?.lowercased() == "rules" ? .showRules : .ignore
        }
        return RouteMatcher.isSupportedWebURL(url) ? .route(url) : .ignore
    }
}
