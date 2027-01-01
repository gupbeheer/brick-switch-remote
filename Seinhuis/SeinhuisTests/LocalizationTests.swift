import Foundation
import Testing
@testable import Seinhuis

/// The app is in English and Dutch; every text needs both.
/// Texts in the code but missing from the catalog are found by `tools/check-strings.sh`.
struct LocalizationTests {
    private let app = Bundle(for: MotorBox.self)

    /// Texts that are the same in both languages.
    private let sameInBothLanguages: Set<String> = ["Seinhuis", "STOP", "%lld dBm", "Powerbox"]

    /// The source catalog, read next to this test file.
    private func catalog() throws -> [String: [String: Any]] {
        let url = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Seinhuis/Localizable.xcstrings")
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        return try #require(json?["strings"] as? [String: [String: Any]])
    }

    private func dutch(_ entry: [String: Any]) -> String? {
        let nl = (entry["localizations"] as? [String: Any])?["nl"] as? [String: Any]
        return (nl?["stringUnit"] as? [String: Any])?["value"] as? String
    }

    @Test func everyCatalogTextHasDutch() throws {
        let entries = try catalog()
        #expect(entries.count > 30)
        for (key, entry) in entries.sorted(by: { $0.key < $1.key }) {
            let translation = try #require(dutch(entry), "No Dutch for \"\(key)\"")
            if !sameInBothLanguages.contains(key) {
                #expect(translation != key, "Dutch equals English for \"\(key)\"")
            }
        }
    }

    @Test func dutchIsBuiltIntoTheApp() throws {
        let path = try #require(app.path(forResource: "Localizable", ofType: "strings",
                                         inDirectory: nil, forLocalization: "nl"))
        let built = try #require(NSDictionary(contentsOfFile: path) as? [String: String])
        #expect(built["Straight"] == "Rechtdoor")
        #expect(built.count == (try catalog().count))
    }

    @Test func bluetoothPermissionTextIsTranslated() throws {
        func text(_ language: String) throws -> String? {
            let path = try #require(app.path(forResource: "InfoPlist", ofType: "strings",
                                             inDirectory: nil, forLocalization: language))
            return (NSDictionary(contentsOfFile: path) as? [String: String])?["NSBluetoothAlwaysUsageDescription"]
        }
        #expect(try text("en") == "Needed to control the motor boxes of your trains and switches.")
        #expect(try text("nl") == "Nodig om de motorkasten van je treinen en wissels te bedienen.")
    }
}
