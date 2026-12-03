// swift-tools-version: 6.0
// The Maywind Swift SDK. SwiftPM fetches a package by its repository's address and reads this file at the root, so it
// lives here and points into sdk/swift/.
import PackageDescription

let package = Package(
	name: "Maywind",
	platforms: [.iOS(.v15), .macOS(.v12), .tvOS(.v15), .visionOS(.v1)],
	products: [.library(name: "Maywind", targets: ["Maywind"])],
	targets: [
		.target(name: "Maywind", path: "sdk/swift/Sources/Maywind", resources: [.copy("PrivacyInfo.xcprivacy")]),
		.executableTarget(name: "MaywindSmoke", dependencies: ["Maywind"], path: "sdk/swift/Sources/MaywindSmoke"),
		.testTarget(name: "MaywindTests", dependencies: ["Maywind"], path: "sdk/swift/Tests/MaywindTests"),
	]
)
