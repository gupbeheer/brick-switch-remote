import Foundation
import Testing
@testable import Seinhuis

/// Which found devices are listed. Some boxes send no name.
struct SearchTests {
    @Test(arguments: ["powerbox", "PowerBox 2", "Power"])
    func boxWithPowerInItsNameIsAlwaysListed(name: String) {
        #expect(FoundBox.shouldShow(name: name, connectable: true, showAll: false))
    }

    @Test func otherDeviceOnlyWithShowAll() {
        #expect(!FoundBox.shouldShow(name: "MacBook Pro", connectable: true, showAll: false))
        #expect(FoundBox.shouldShow(name: "MacBook Pro", connectable: true, showAll: true))
    }

    @Test func namelessDeviceOnlyWithShowAll() {
        #expect(!FoundBox.shouldShow(name: "", connectable: true, showAll: false))
        #expect(FoundBox.shouldShow(name: "", connectable: true, showAll: true))
    }

    @Test func neverListedWhenNotConnectable() {
        #expect(!FoundBox.shouldShow(name: "powerbox", connectable: false, showAll: true))
        #expect(!FoundBox.shouldShow(name: "", connectable: false, showAll: true))
    }

    @Test func namelessGetsTheStartOfItsID() {
        let id = UUID(uuidString: "F6627AB4-1F5D-1235-BAD6-80EEDB4D7D84")!
        #expect(FoundBox.displayName(name: "", id: id).contains("F662"))
    }

    @Test func ownNameIsKept() {
        #expect(FoundBox.displayName(name: "powerbox", id: UUID()) == "powerbox")
    }

    /// A JG_JMC hub fills its name up with spaces, which pushed it out of line in the list.
    @Test(arguments: ["JG_JMC-B034                   ", "  JG_JMC-B034", "JG_JMC-B034\0\0"])
    func paddingIsTakenOffTheName(sent: String) {
        #expect(FoundBox.cleanName(advertised: sent, known: nil) == "JG_JMC-B034")
    }

    @Test func spacesInsideTheNameStay() {
        #expect(FoundBox.cleanName(advertised: "Power Box 2 ", known: nil) == "Power Box 2")
    }

    @Test func blankAdvertisedNameGivesWayToTheKnownOne() {
        #expect(FoundBox.cleanName(advertised: "   ", known: "powerbox ") == "powerbox")
        #expect(FoundBox.cleanName(advertised: nil, known: nil) == "")
    }
}
