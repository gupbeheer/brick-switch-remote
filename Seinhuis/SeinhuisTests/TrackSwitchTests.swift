import Foundation
import Testing
@testable import Seinhuis

struct TrackSwitchTests {
    @Test func defaultsHaveFourOutputsAndOnlyAInUse() {
        let s = TrackSwitch.defaults
        #expect(s.map(\.id) == [0, 1, 2, 3])
        #expect(s.map(\.inUse) == [true, false, false, false])
        #expect(s.allSatisfy { !$0.name.isEmpty })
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

    @Test func withoutIdCannotBeLoaded() {
        #expect(throws: DecodingError.self) {
            try JSONDecoder().decode(TrackSwitch.self, from: Data(#"{"name":"Yard"}"#.utf8))
        }
    }
}
