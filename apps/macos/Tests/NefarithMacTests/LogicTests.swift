import Carbon.HIToolbox
import Foundation
import Testing
@testable import NefarithMac

@Suite struct VersionParsing {
    @Test func readsNodeAndPython() {
        #expect(MachineFacts.parseVersion("v24.1.0") == [24, 1, 0])
        #expect(MachineFacts.parseVersion("Python 3.11.16\n") == [3, 11, 16])
        #expect(MachineFacts.parseVersion("nothing here") == nil)
    }

    @Test func comparesLikeVersions() {
        #expect([24, 1] >= [24])
        #expect([26, 14, 0] >= [24])
        #expect(!([23, 9, 9] >= [24]))
        #expect([3, 11] >= [3, 11])
    }
}

@Suite struct DotEnvParsing {
    @Test func handlesQuotesCommentsAndExport() {
        let env = DotEnv.parse("""
        # comment
        ANTHROPIC_API_KEY=sk-ant-abc
        export NEF_SPEECH="qwen"
        NEF_PORT=8787 # trailing
        EMPTY=
        """)
        #expect(env["ANTHROPIC_API_KEY"] == "sk-ant-abc")
        #expect(env["NEF_SPEECH"] == "qwen")
        #expect(env["NEF_PORT"] == "8787")
        #expect(env["EMPTY"] == "")
        #expect(env["# comment"] == nil)
    }
}

@Suite struct Shortcuts {
    @Test func defaultIsOptionSpace() {
        #expect(KeyShortcut.defaultTalk.displayString == "⌥Space")
        #expect(KeyShortcut.defaultTalk.isUsableGlobally)
    }

    @Test func plainKeysAreRefusedButFunctionKeysAllowed() {
        #expect(!KeyShortcut(keyCode: UInt32(kVK_ANSI_A), modifiers: 0).isUsableGlobally)
        #expect(!KeyShortcut(keyCode: UInt32(kVK_ANSI_A), modifiers: UInt32(shiftKey)).isUsableGlobally)
        #expect(KeyShortcut(keyCode: UInt32(kVK_F5), modifiers: 0).isUsableGlobally)
    }

    @Test func warnsAboutSpotlight() {
        #expect(KeyShortcut(keyCode: UInt32(kVK_Space), modifiers: UInt32(cmdKey)).knownConflict != nil)
        #expect(KeyShortcut.defaultTalk.knownConflict == nil)
    }
}

@Suite struct Providers {
    @Test func readsBothModelListShapes() {
        let openai = Data(#"{"data":[{"id":"gpt-x"},{"id":"gpt-y"}]}"#.utf8)
        let ollama = Data(#"{"models":[{"name":"llama3:8b"}]}"#.utf8)
        let gemini = Data(#"{"models":[{"name":"models/gemini-pro"}]}"#.utf8)
        #expect(ProviderProbe.modelIDs(openai) == ["gpt-x", "gpt-y"])
        #expect(ProviderProbe.modelIDs(ollama) == ["llama3:8b"])
        #expect(ProviderProbe.modelIDs(gemini) == ["gemini-pro"])
    }

    @Test func everyProviderCanChat() {
        #expect(LLMProvider.allCases.allSatisfy { $0.hubSupported })
    }

    @Test func keyNamesMatchTheHub() {
        #expect(LLMProvider.anthropic.hubKeyEnv == "ANTHROPIC_API_KEY")
        #expect(LLMProvider.openai.hubKeyEnv == "OPENAI_API_KEY")
        #expect(LLMProvider.openrouter.hubKeyEnv == "OPENROUTER_API_KEY")
        #expect(LLMProvider.gemini.hubKeyEnv == "GEMINI_API_KEY")
        #expect(LLMProvider.custom.hubKeyEnv == "NEF_CUSTOM_LLM_KEY")
        #expect(LLMProvider.ollama.hubKeyEnv == nil && LLMProvider.lmstudio.hubKeyEnv == nil)
        #expect(!LLMProvider.custom.needsKey && LLMProvider.custom.takesKey)
    }

    @Test func chatChoiceEncodesWithoutEmptyFields() throws {
        let json = try JSONEncoder().encode(["chat": ChatChoice(provider: "ollama", model: "qwen3:8b")])
        let decoded = try JSONSerialization.jsonObject(with: json) as? [String: [String: String]]
        #expect(decoded == ["chat": ["provider": "ollama", "model": "qwen3:8b"]])
    }

    @Test func masksKeys() {
        #expect(Keychain.masked("sk-ant-1234567890abcd") == "sk-ant…abcd")
    }
}

@Suite struct Listening {
    @Test func energyStaysInRange() {
        for phase in [PresencePhase.idle, .listening, .thinking, .speaking] {
            for t in stride(from: 0.0, to: 10, by: 0.37) {
                let e = ListeningAnimation.energy(phase: phase, level: 2, t: t)
                #expect(e >= 0 && e <= 1.01)
            }
        }
    }
}
