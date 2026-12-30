// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.7.2"),
        .package(name: "CapacitorCommunitySqlite", path: "../../../../../node_modules/.pnpm/@capacitor-community+sqlite@8.1.0_patch_hash=ac334c83869461aebd829033a74f20901ea72f13a7_de60e0b7189212fc0c45910b8d15f7a0/node_modules/@capacitor-community/sqlite"),
        .package(name: "CapacitorApp", path: "../../../../../node_modules/.pnpm/@capacitor+app@8.1.0_@capacitor+core@8.7.2/node_modules/@capacitor/app"),
        .package(name: "CapacitorClipboard", path: "../../../../../node_modules/.pnpm/@capacitor+clipboard@8.0.1_@capacitor+core@8.7.2/node_modules/@capacitor/clipboard"),
        .package(name: "CapacitorDevice", path: "../../../../../node_modules/.pnpm/@capacitor+device@8.0.2_@capacitor+core@8.7.2/node_modules/@capacitor/device"),
        .package(name: "CapacitorFileTransfer", path: "../../../../../node_modules/.pnpm/@capacitor+file-transfer@2.0.4_@capacitor+core@8.7.2/node_modules/@capacitor/file-transfer"),
        .package(name: "CapacitorFilesystem", path: "../../../../../node_modules/.pnpm/@capacitor+filesystem@8.1.2_@capacitor+core@8.7.2/node_modules/@capacitor/filesystem"),
        .package(name: "CapacitorKeyboard", path: "../../../../../node_modules/.pnpm/@capacitor+keyboard@8.0.3_@capacitor+core@8.7.2/node_modules/@capacitor/keyboard"),
        .package(name: "CapacitorLocalNotifications", path: "../../../../../node_modules/.pnpm/@capacitor+local-notifications@8.2.0_@capacitor+core@8.7.2/node_modules/@capacitor/local-notifications"),
        .package(name: "CapacitorNetwork", path: "../../../../../node_modules/.pnpm/@capacitor+network@8.0.1_@capacitor+core@8.7.2/node_modules/@capacitor/network"),
        .package(name: "CapacitorPreferences", path: "../../../../../node_modules/.pnpm/@capacitor+preferences@8.0.1_@capacitor+core@8.7.2/node_modules/@capacitor/preferences"),
        .package(name: "CapacitorPushNotifications", path: "../../../../../node_modules/.pnpm/@capacitor+push-notifications@8.1.1_@capacitor+core@8.7.2/node_modules/@capacitor/push-notifications"),
        .package(name: "CapacitorScreenOrientation", path: "../../../../../node_modules/.pnpm/@capacitor+screen-orientation@8.0.0_@capacitor+core@8.7.2/node_modules/@capacitor/screen-orientation"),
        .package(name: "CapacitorShare", path: "../../../../../node_modules/.pnpm/@capacitor+share@8.0.1_@capacitor+core@8.7.2/node_modules/@capacitor/share"),
        .package(name: "CapacitorSplashScreen", path: "../../../../../node_modules/.pnpm/@capacitor+splash-screen@8.0.1_@capacitor+core@8.7.2/node_modules/@capacitor/splash-screen"),
        .package(name: "CapacitorStatusBar", path: "../../../../../node_modules/.pnpm/@capacitor+status-bar@8.0.2_@capacitor+core@8.7.2/node_modules/@capacitor/status-bar"),
        .package(name: "CapawesomeCapacitorBadge", path: "../../../../../node_modules/.pnpm/@capawesome+capacitor-badge@8.0.2_@capacitor+core@8.7.2/node_modules/@capawesome/capacitor-badge"),
        .package(name: "CapawesomeCapacitorLiveUpdate", path: "../../../../../node_modules/.pnpm/@capawesome+capacitor-live-update@8.10.0_@capacitor+core@8.7.2_@capawesome+capacitor-el_eecf5e95fd5579686afe46c96ab3517d/node_modules/@capawesome/capacitor-live-update"),
        .package(name: "CapgoCapacitorAudioRecorder", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-audio-recorder@8.2.5_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-audio-recorder"),
        .package(name: "CapgoCapacitorAutofillSavePassword", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-autofill-save-password@8.0.28_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-autofill-save-password"),
        .package(name: "CapgoCapacitorDeviceInfo", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-device-info@8.0.18_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-device-info"),
        .package(name: "CapgoCapacitorInAppReview", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-in-app-review@8.1.7_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-in-app-review"),
        .package(name: "CapgoCapacitorSocialLogin", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-social-login@8.3.22_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-social-login"),
        .package(name: "CapgoCapacitorSpeechRecognition", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-speech-recognition@8.1.3_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-speech-recognition"),
        .package(name: "CapgoCapacitorUpdater", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-updater@8.47.5_@capacitor+core@8.7.2/node_modules/@capgo/capacitor-updater"),
        .package(name: "CapgoCapacitorWechat", path: "../../../../../node_modules/.pnpm/@capgo+capacitor-wechat@8.0.32_patch_hash=643906a9ef3a7af4556b2c68af41c9bb36f8f69637556_afd4e5797479bb2f43c91d62893e4c45/node_modules/@capgo/capacitor-wechat"),
        .package(name: "ManyuLearningAudio", path: "../../../../../packages/learning-audio"),
        .package(name: "RevenuecatPurchasesCapacitor", path: "../../../../../node_modules/.pnpm/@revenuecat+purchases-capacitor@13.8.0_@capacitor+core@8.7.2/node_modules/@revenuecat/purchases-capacitor"),
        .package(name: "RevenuecatPurchasesCapacitorUi", path: "../../../../../node_modules/.pnpm/@revenuecat+purchases-capacitor-ui@13.8.0_@capacitor+core@8.7.2_@revenuecat+purchases-c_9a00b4ada421bd907755998da05617ba/node_modules/@revenuecat/purchases-capacitor-ui"),
        .package(name: "SentryCapacitor", path: "../../../../../node_modules/.pnpm/@sentry+capacitor@4.1.0_patch_hash=4a8b45b18318253635b9e4e431269e94b2e0985504b7bab7e250_7feed7741b9e497bd4a2b5331a4f070d/node_modules/@sentry/capacitor"),
        .package(name: "CapacitorBlobWriter", path: "../../../../../node_modules/.pnpm/capacitor-blob-writer@1.1.20_@capacitor+core@8.7.2_@capacitor+filesystem@8.1.2_@capacitor+core@8.7.2_/node_modules/capacitor-blob-writer"),
        .package(name: "CapacitorNativeSettings", path: "../../../../../node_modules/.pnpm/capacitor-native-settings@8.2.0_@capacitor+core@8.7.2/node_modules/capacitor-native-settings")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "CapacitorCommunitySqlite", package: "CapacitorCommunitySqlite"),
                .product(name: "CapacitorApp", package: "CapacitorApp"),
                .product(name: "CapacitorClipboard", package: "CapacitorClipboard"),
                .product(name: "CapacitorDevice", package: "CapacitorDevice"),
                .product(name: "CapacitorFileTransfer", package: "CapacitorFileTransfer"),
                .product(name: "CapacitorFilesystem", package: "CapacitorFilesystem"),
                .product(name: "CapacitorKeyboard", package: "CapacitorKeyboard"),
                .product(name: "CapacitorLocalNotifications", package: "CapacitorLocalNotifications"),
                .product(name: "CapacitorNetwork", package: "CapacitorNetwork"),
                .product(name: "CapacitorPreferences", package: "CapacitorPreferences"),
                .product(name: "CapacitorPushNotifications", package: "CapacitorPushNotifications"),
                .product(name: "CapacitorScreenOrientation", package: "CapacitorScreenOrientation"),
                .product(name: "CapacitorShare", package: "CapacitorShare"),
                .product(name: "CapacitorSplashScreen", package: "CapacitorSplashScreen"),
                .product(name: "CapacitorStatusBar", package: "CapacitorStatusBar"),
                .product(name: "CapawesomeCapacitorBadge", package: "CapawesomeCapacitorBadge"),
                .product(name: "CapawesomeCapacitorLiveUpdate", package: "CapawesomeCapacitorLiveUpdate"),
                .product(name: "CapgoCapacitorAudioRecorder", package: "CapgoCapacitorAudioRecorder"),
                .product(name: "CapgoCapacitorAutofillSavePassword", package: "CapgoCapacitorAutofillSavePassword"),
                .product(name: "CapgoCapacitorDeviceInfo", package: "CapgoCapacitorDeviceInfo"),
                .product(name: "CapgoCapacitorInAppReview", package: "CapgoCapacitorInAppReview"),
                .product(name: "CapgoCapacitorSocialLogin", package: "CapgoCapacitorSocialLogin"),
                .product(name: "CapgoCapacitorSpeechRecognition", package: "CapgoCapacitorSpeechRecognition"),
                .product(name: "CapgoCapacitorUpdater", package: "CapgoCapacitorUpdater"),
                .product(name: "CapgoCapacitorWechat", package: "CapgoCapacitorWechat"),
                .product(name: "ManyuLearningAudio", package: "ManyuLearningAudio"),
                .product(name: "RevenuecatPurchasesCapacitor", package: "RevenuecatPurchasesCapacitor"),
                .product(name: "RevenuecatPurchasesCapacitorUi", package: "RevenuecatPurchasesCapacitorUi"),
                .product(name: "SentryCapacitor", package: "SentryCapacitor"),
                .product(name: "CapacitorBlobWriter", package: "CapacitorBlobWriter"),
                .product(name: "CapacitorNativeSettings", package: "CapacitorNativeSettings")
            ]
        )
    ]
)
