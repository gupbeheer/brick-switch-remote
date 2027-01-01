import Foundation
import Testing
@testable import Seinhuis

struct TrackSwitchTests {
    @Test func defaultsHaveFourOutputsAndOnlyAInUse() {
        let s = TrackSwitch.defaults
        #expect(s.map(\.id) == [0, 1, 2, 3])
        #expect(s.map(\.inUse) == [true, false, false, false])
        #expect(s.allSatisfy { !$0.displayName.isEmpty })
    }

    /// A name the user never changed is shown in the current language, so it is stored empty.
    @Test func defaultNameIsStoredEmptyAndShownLocalized() {
        let s = TrackSwitch.defaults[1]
        #expect(s.name.isEmpty)
        #expect(s.displayName == String(localized: "Switch \(2)"))
    }

    @Test func ownNameIsShown() {
        var s = TrackSwitch.defaults[0]
        s.name = "Harbour"
        #expect(s.displayName == "Harbour")
        s.name = "   "
        #expect(s.displayName == String(localized: "Switch \(1)"))
    }

    /// Settings saved before this change hold the default name in one language.
    @Test(arguments: ["Switch 2", "Wissel 2"])
    func savedDefaultNameBecomesDefault(saved: String) throws {
        let json = #"{"id":1,"name":"\#(saved)"}"#
        let s = try JSONDecoder().decode(TrackSwitch.self, from: Data(json.utf8))
        #expect(s.name.isEmpty)
    }

    @Test func defaultNameOfAnotherOutputIsKept() throws {
        let s = try JSONDecoder().decode(TrackSwitch.self, from: Data(#"{"id":1,"name":"Wissel 3"}"#.utf8))
        #expect(s.name == "Wissel 3")
    }

    @Test func defaultPulseIsFiftyMsAtSixtyPercent() {
        for trackSwitch in TrackSwitch.defaults {
            #expect(trackSwitch.duration == 0.05)
            #expect(trackSwitch.power == 60)
            #expect(!trackSwitch.reversed)
            #expect(trackSwitch.position == nil)
        }
    }

    @Test func outputLetters() {
        #expect(TrackSwitch.defaults.map(\.output) == ["A", "B", "C", "D"])
    }

    @Test func saveAndLoadKeepsEverything() throws {
        var s = TrackSwitch.defaults[1]
        s.name = "Harbour"
        s.inUse = true
        s.power = 80
        s.duration = 0.15
        s.reversed = true
        s.position = .diverging
        let back = try JSONDecoder().decode(TrackSwitch.self, from: JSONEncoder().encode(s))
        #expect(back.id == 1)
        #expect(back.name == "Harbour")
        #expect(back.inUse)
        #expect(back.power == 80)
        #expect(back.duration == 0.15)
        #expect(back.reversed)
        #expect(back.position == .diverging)
    }

    @Test func onlyTheOtherWayCanBeChosen() {
        var s = TrackSwitch.defaults[0]
        s.position = .straight
        #expect(!s.canChange(to: .straight))
        #expect(s.canChange(to: .diverging))
        s.position = .diverging
        #expect(s.canChange(to: .straight))
        #expect(!s.canChange(to: .diverging))
    }

    @Test func bothWaysCanBeChosenWhileThePositionIsUnknown() {
        let s = TrackSwitch.defaults[0]
        #expect(s.canChange(to: .straight))
        #expect(s.canChange(to: .diverging))
    }

    /// The motor went the other way than the app thought, so the switch may not be where it says.
    @Test func reversingForgetsThePosition() {
        var s = TrackSwitch.defaults[0]
        s.position = .straight
        s.reversed = false
        #expect(s.position == .straight)
        s.reversed = true
        #expect(s.position == nil)
    }

    @Test func withoutPositionLoadsAsNil() throws {
        let s = TrackSwitch.defaults[0]
        let back = try JSONDecoder().decode(TrackSwitch.self, from: JSONEncoder().encode(s))
        #expect(back.position == nil)
    }

    /// Settings saved before a field existed keep working: the field gets its default.
    @Test func missingFieldsGetDefaults() throws {
        let old = #"{"id":2,"name":"Yard"}"#
        let s = try JSONDecoder().decode(TrackSwitch.self, from: Data(old.utf8))
        #expect(s.id == 2)
        #expect(s.name == "Yard")
        #expect(s.power == 60)
        #expect(s.duration == 0.05)
        #expect(!s.reversed)
        #expect(!s.inUse)
        #expect(s.position == nil)
    }

    @Test func withoutNameGetsTheDefault() throws {
        let s = try JSONDecoder().decode(TrackSwitch.self, from: Data(#"{"id":3}"#.utf8))
        #expect(s.name.isEmpty)
        #expect(s.displayName == String(localized: "Switch \(4)"))
    }

    @Test func withoutIdCannotBeLoaded() {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(TrackSwitch.self, from: Data(#"{"name":"Yard"}"#.utf8))
        }
    }
}
