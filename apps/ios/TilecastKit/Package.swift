// swift-tools-version: 6.2
import PackageDescription

// Host logic for the Tilecast Apple apps that does not depend on SwiftUI
// views. The app targets own all UI.
//
// - TilecastClient: server profiles, address policy, installation identity,
//   and native API authentication. It builds for iOS and watchOS.
// - TilecastOperations: the operational status client, snapshots, and the
//   messages that the iPhone and the Watch exchange. It builds for iOS and
//   watchOS and has no WebKit or UIKit code.
// - TilecastCore: the iOS Studio host (WebKit storage isolation, the Studio
//   navigation policy, the native bridge). It re-exports TilecastClient.
//
// TilecastAPI is generated at build time from docs/openapi.yaml by the
// Swift OpenAPI Generator plugin. TilecastAPIWatch is the same client for
// watchOS (see its source file for why). TilecastClient re-exports the one
// for the platform, so other code imports TilecastClient only.
// Package.resolved pins every dependency.
let package = Package(
    name: "TilecastKit",
    // macOS is listed only so `swift test` can run these tests on a Mac
    // without a simulator. The shipping products are the iOS and watchOS
    // apps. TilecastCore is iOS only; the package plugin makes no watchOS
    // build of it.
    platforms: [.iOS(.v26), .watchOS(.v26), .macOS(.v26)],
    products: [
        .library(name: "TilecastCore", targets: ["TilecastCore"]),
        .library(name: "TilecastClient", targets: ["TilecastClient"]),
        .library(name: "TilecastOperations", targets: ["TilecastOperations"]),
    ],
    dependencies: [
        .package(url: "https://github.com/apple/swift-openapi-generator", from: "1.13.1"),
        .package(url: "https://github.com/apple/swift-openapi-runtime", from: "1.12.2"),
        .package(url: "https://github.com/apple/swift-openapi-urlsession", from: "1.3.1"),
        .package(url: "https://github.com/apple/swift-http-types", from: "1.8.0"),
    ],
    targets: [
        .target(
            name: "TilecastAPI",
            dependencies: [.product(name: "OpenAPIRuntime", package: "swift-openapi-runtime")],
            plugins: [.plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator")]
        ),
        .target(
            name: "TilecastAPIWatch",
            dependencies: [.product(name: "OpenAPIRuntime", package: "swift-openapi-runtime")],
            plugins: [.plugin(name: "OpenAPIGenerator", package: "swift-openapi-generator")]
        ),
        .target(
            name: "TilecastClient",
            dependencies: [
                .target(name: "TilecastAPI", condition: .when(platforms: [.iOS, .macOS])),
                .target(name: "TilecastAPIWatch", condition: .when(platforms: [.watchOS])),
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
            ]
        ),
        .target(
            name: "TilecastOperations",
            dependencies: [
                "TilecastClient",
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
            ]
        ),
        .target(
            name: "TilecastCore",
            dependencies: [
                "TilecastClient",
                "TilecastAPI",
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
            ]
        ),
        .testTarget(
            name: "TilecastOperationsTests",
            dependencies: [
                "TilecastOperations",
                "TilecastClient",
                "TilecastAPI",
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
            ]
        ),
        .testTarget(
            name: "TilecastCoreTests",
            dependencies: [
                "TilecastCore",
                "TilecastClient",
                "TilecastAPI",
                .product(name: "HTTPTypes", package: "swift-http-types"),
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
            ]
        ),
    ],
    swiftLanguageModes: [.v6]
)
