// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "Governor",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "GovernorCore"),
        .executableTarget(name: "Governor", dependencies: ["GovernorCore"]),
        .testTarget(
            name: "GovernorCoreTests",
            dependencies: ["GovernorCore"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
