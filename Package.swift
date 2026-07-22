// swift-tools-version: 5.9

import PackageDescription

let package = Package(
    name: "ProfileTrafficControl",
    platforms: [
        .macOS(.v13),
    ],
    products: [
        .library(name: "RouterCore", targets: ["RouterCore"]),
        .executable(name: "ProfileTrafficControlApp", targets: ["ProfileTrafficControlApp"]),
        .executable(name: "ProfileTrafficControlNativeHost", targets: ["ProfileTrafficControlNativeHost"]),
        .executable(name: "RouterCoreTestHarness", targets: ["RouterCoreTestHarness"]),
    ],
    targets: [
        .target(name: "RouterCore"),
        .executableTarget(
            name: "ProfileTrafficControlApp",
            dependencies: ["RouterCore"]
        ),
        .executableTarget(
            name: "ProfileTrafficControlNativeHost",
            dependencies: ["RouterCore"]
        ),
        .executableTarget(
            name: "RouterCoreTestHarness",
            dependencies: ["RouterCore"],
            path: "Tests/RouterCoreTestHarness"
        ),
    ]
)
