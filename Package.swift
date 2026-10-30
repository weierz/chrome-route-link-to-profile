// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "ProfileLinkRouter",
    platforms: [.macOS(.v13)],
    dependencies: [
        .package(url: "https://github.com/sparkle-project/Sparkle", from: "2.6.0"),
    ],
    targets: [
        .target(name: "RouterCore"),
        .executableTarget(name: "ProfileLinkRouterNativeHost", dependencies: ["RouterCore"]),
        .executableTarget(name: "ProfileLinkRouterMCP", dependencies: ["RouterCore"]),
        .executableTarget(
            name: "ProfileLinkRouter",
            dependencies: ["RouterCore", .product(name: "Sparkle", package: "Sparkle")],
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]
        ),
        .testTarget(name: "RouterCoreTests", dependencies: ["RouterCore"]),
    ],
    swiftLanguageModes: [.v5]
)
