// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "ManyuLearningAudio",
    platforms: [.iOS(.v15)],
    products: [.library(name: "ManyuLearningAudio", targets: ["LearningAudioPlugin"])],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.3.1"),
        .package(path: "Core")
    ],
    targets: [
        .target(
            name: "LearningAudioPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "LearningAudioCore", package: "Core")
            ],
            path: "ios/Sources/LearningAudioPlugin"
        )
    ]
)
