import Testing
@testable import NefarithMac

/// Settings › Appearance › Reply box: the glass behind her replies on the stage.
struct ReplyBoxTests {
    @Test func theGlassStaysReadable() {
        #expect(Preferences.clampedGlass(0) == Preferences.replyBoxGlassRange.lowerBound)
        #expect(Preferences.clampedGlass(2) == 1)
        #expect(Preferences.clampedGlass(.nan) == Preferences.replyBoxGlassDefault)
        #expect(Preferences.clampedGlass(0.75) == 0.75)
    }

    @Test func thePageGetsTheGlassAndAShadowOnlyWhenThin() {
        let usual = TheatreWindowController.replyBoxScript(0.6)
        #expect(usual.contains(#""--dialogue-glass", "60%""#))
        #expect(usual.contains(#""--dialogue-text-shadow", "none""#))
        let thin = TheatreWindowController.replyBoxScript(0.4)
        #expect(thin.contains(#""--dialogue-glass", "40%""#))
        #expect(thin.contains("rgb(0 0 0 / 0.55)"))
        #expect(TheatreWindowController.replyBoxScript(0.1).contains(#""40%""#))
        #expect(TheatreWindowController.replyBoxScript(1).contains(#""100%""#))
    }
}
