import Foundation
import Testing
@testable import NefarithMac

/// LifeOS in Settings: what the hub sends about its sync folder, and what the card says about it.
@Suite struct LifeOSCardTests {
    private func decode(_ json: String) throws -> HubConnector {
        try JSONDecoder().decode(HubConnector.self, from: Data(json.utf8))
    }

    @Test func decodesTheSyncStatusAndActionsThatAlwaysAsk() throws {
        let connector = try decode("""
        {"id":"lifeos","name":"LifeOS","blurb":"Reads your LifeOS events.","enabled":true,"status":"ready","statusText":"Ready.","secrets":[],
         "config":[{"key":"folder","label":"LifeOS folder","type":"folder","required":true,"value":"/Users/me/Sync","source":"saved","envName":"NEF_CONNECTOR_LIFEOS_FOLDER"}],
         "actions":[{"id":"pity","tier":"read","description":"Pity.","summary":"Pity."},
                    {"id":"add_event","tier":"write","description":"Adds.","summary":"Adds.","alwaysAsk":true},
                    {"id":"edit_event","tier":"write","description":"Edits.","summary":"Edits.","alwaysAsk":true}],
         "sync":{"state":"ready","folderName":"Sync","folder":"/Users/me/Sync","problem":null,"exportedAt":"2026-12-08T05:00:00Z","stale":false,"pending":2,
                 "lastRejection":{"intentId":"A1","status":"rejected","reason":"Title is empty.","at":"2026-12-08T05:10:00Z","change":null},
                 "receipts":[{"intentId":"A1","status":"rejected","reason":"Title is empty.","at":"2026-12-08T05:10:00Z","change":null}]}}
        """)
        #expect(connector.alwaysAsks)
        #expect(!connector.configHere)
        let sync = try #require(connector.sync)
        #expect(sync.pending == 2)
        #expect(sync.exported != nil)
        #expect(sync.lastRejection?.reason == "Title is empty.")
        #expect(sync.receipts.count == 1)
        // Other connectors have none, and a write without alwaysAsk keeps Ask me first.
        let files = try decode(#"{"id":"files","name":"Files","blurb":"","enabled":false,"status":"off","statusText":"Off.","secrets":[],"actions":[{"id":"add","tier":"write","description":"Adds."},{"id":"edit","tier":"write","description":"Edits.","alwaysAsk":true}]}"#)
        #expect(files.sync == nil)
        #expect(!files.alwaysAsks)
    }

    @Test func saysWhatToDoWithNoFolderAndBeforeTheFirstSnapshot() {
        let none = LifeOSWords(sync: .init(state: "no_folder"))
        #expect(none.folderLine == "Pick the folder LifeOS syncs to.")
        #expect(none.folderWarns)
        let waiting = LifeOSWords(sync: .init(state: "waiting", folderName: "Sync", folder: "/Users/me/Sync"))
        #expect(waiting.folderLine == "/Users/me/Sync")
        #expect(waiting.snapshotLine == "Waiting for the first snapshot. Open LifeOS with sync on.")
        #expect(waiting.snapshotBadge.text == "Waiting")
        #expect(waiting.pendingLine == "None waiting for LifeOS.")
    }

    @Test func saysWhenTheSnapshotIsOldOrNewerAndWhatLifeOSRejected() throws {
        let now = try #require(ConnectorTime.date("2026-12-20T06:00:00Z"))
        let stale = LifeOSWords(sync: .init(state: "ready", folder: "/x", exportedAt: "2026-12-08T05:00:00Z", stale: true, pending: 1,
                                            lastRejection: .init(intentId: "A1", status: "rejected", reason: "Start is missing.")), now: now)
        #expect(stale.snapshotLine?.hasSuffix("That's over a week old: open LifeOS to send a fresh one.") == true)
        #expect(stale.snapshotWarns)
        #expect(stale.snapshotBadge.text == "Old")
        #expect(stale.pendingLine == "1 waiting for LifeOS to open.")
        #expect(stale.rejectionLine == "LifeOS rejected the last change: Start is missing.")
        let newer = LifeOSWords(sync: .init(state: "newer", folder: "/x"))
        #expect(newer.snapshotLine == "LifeOS's snapshot is a newer format than this Nefarith. Update Nefarith to read it.")
        #expect(LifeOSWords.receiptLine(.init(intentId: "B", status: "applied")) == "LifeOS made it.")
        #expect(LifeOSWords.receiptLine(.init(intentId: "C", status: "rejected", reason: "No title.")) == "LifeOS turned it down: No title.")
    }
}
