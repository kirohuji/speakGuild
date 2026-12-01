// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "LearningAudioCore",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [.library(name: "LearningAudioCore", targets: ["LearningAudioCore"])],
    dependencies: [
        .package(url: "https://github.com/weichsel/ZIPFoundation.git", exact: "0.9.21")
    ],
    targets: [
        .target(name: "LearningAudioCore", dependencies: ["ZIPFoundation"]),
        .testTarget(name: "LearningAudioCoreTests", dependencies: ["LearningAudioCore", "ZIPFoundation"])
    ]
)
