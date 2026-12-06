import SwiftUI

/// Weather's own cards on its connector page: where this Mac is (CoreLocation, asked for only
/// here), and the saved places, kept as one config value ("Home = Pune, India; Mumbai") that the
/// hub looks up with Open-Meteo.
struct WeatherLocationCard: View {
    let location: MacLocation

    var body: some View {
        let access = location.access
        SettingsCard(
            title: "Location",
            footer: access.granted
                ? "Only a rough position, about a kilometre, goes to the forecast. Change it in System Settings › Privacy & Security › Location Services."
                : "macOS asks you once. Only a rough position, about a kilometre, goes to the forecast."
        ) {
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Where this Mac is")
                    Text(access.line)
                        .font(.caption).foregroundStyle(access.granted ? Color.secondary : Color.orange)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                switch access {
                case .allowed:
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Allowed")
                case .notAsked:
                    Button(location.asking ? "Waiting…" : "Use My Location") { location.requestAccess() }
                        .disabled(location.asking)
                        .help("Shows the macOS prompt for Location Services.")
                case .denied, .restricted, .servicesOff:
                    if let url = MacLocation.privacySettings {
                        Link("Open Privacy Settings", destination: url)
                    }
                }
            }
        }
        .onAppear { location.refreshAccess() }
    }
}

struct WeatherPlacesCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector

    @State private var label = ""
    @State private var town = ""
    @State private var saving = false
    @State private var problem: String?

    private var field: HubConnector.Field? { connector.config.first { $0.key == "places" } }
    private var places: [WeatherPlace] { WeatherPlace.parse(field?.value ?? "") }
    private var full: Bool { places.count >= WeatherPlace.maxCount }

    var body: some View {
        SettingsCard(title: "Places", footer: footer) {
            ForEach(places) { place in
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(place.label)
                        if place.label != place.town {
                            Text(place.town).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                } trailing: {
                    Button("Remove") { save(places.filter { $0 != place }) }
                        .disabled(saving || field?.source == "env")
                        .accessibilityLabel("Remove \(place.label)")
                }
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(places.isEmpty ? "Add a place" : "Add another")
                    if let problem {
                        Text(problem).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                    }
                }
            } trailing: {
                HStack(spacing: 6) {
                    TextField("Name", text: $label, prompt: Text("Home"))
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 90)
                        .accessibilityLabel("Place name")
                    TextField("Town", text: $town, prompt: Text("Pune, India"))
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        .frame(width: 150)
                        .onSubmit(add)
                        .accessibilityLabel("Town")
                    Button("Add", action: add)
                        .disabled(saving || full || town.trimmingCharacters(in: .whitespaces).isEmpty || field == nil || field?.source == "env")
                }
            }
        }
    }

    private var footer: String {
        if field?.source == "env", let env = field?.envName { return "Set by \(env) on the hub." }
        if full { return "That's the most it keeps (\(WeatherPlace.maxCount)). Remove one to add another." }
        return "The first place is used when this Mac's location isn't. She looks each one up with Open-Meteo; Check shows where."
    }

    private func add() {
        guard !saving, !full else { return }
        guard let place = WeatherPlace.make(label: label, town: town) else {
            problem = "Use a town, and leave out = and ;."
            return
        }
        guard !places.contains(where: { $0.id == place.id }) else {
            problem = "There's already a place called \(place.label)."
            return
        }
        save(places + [place]) {
            label = ""
            town = ""
        }
    }

    /// Saves the whole list as the app, then checks so the page shows where each place was found.
    private func save(_ next: [WeatherPlace], then done: @escaping @MainActor () -> Void = {}) {
        guard let field else { return }
        saving = true
        problem = nil
        Task {
            if await connectors.saveConfig(connector, field, WeatherPlace.format(next)) {
                done()
                if connectors.isEnabled(connector) { await connectors.check(connector) }
            }
            saving = false
        }
    }
}
