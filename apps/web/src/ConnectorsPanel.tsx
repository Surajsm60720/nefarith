import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  accountDetail,
  accountInitials,
  accountTitle,
  askFirstAgain,
  CATEGORY_TITLES,
  SETUP_STEPS,
  changeActions,
  checkConnector,
  groupConnectors,
  connectorErrorText,
  lastErrorLine,
  loadConnectors,
  lockedField,
  readActions,
  wordsSentLines,
  removeConnector,
  removeFolder,
  saveConnectorConfig,
  setConnectorEnabled,
  setConnectorsMaster,
  setMcpTool,
  statusLine,
  testMcpServer,
  statusTone,
  syncLines,
  tokenState,
  type CheckResult,
  type Connector,
  type ConnectorAccount,
  type ConnectorCategory,
  type ConnectorConfigField,
  type ConnectorFolder,
  type ConnectorList,
  type McpTool,
} from "./connectors.ts";
import { ConfirmButton } from "./ConfirmButton.tsx";
import { ConnectorLogo } from "./ConnectorLogo.tsx";
import { postNative } from "./nativeBridge.ts";
import { noteWhen } from "./notes.ts";

type Props = {
  /** Bumped when connectors changed anywhere (a `connectors` event) or Settings opened. */
  refreshKey?: number;
  /** Inside the Mac app: tokens, and the addresses they're sent to, are set in its Settings › Connections. */
  native: boolean;
};

/** The Mac app's Settings section for connector tokens (`{ type: "open", view }` to the host). */
export const MAC_CONNECTORS_VIEW = "settings.connectors";

const fieldKey = (id: string, key: string) => `${id}.${key}`;

type CheckState = { busy: boolean; result: CheckResult | null };

export type ConnectorsViewProps = {
  list: ConnectorList | null;
  loadError: string;
  native: boolean;
  drafts?: Readonly<Record<string, string>>;
  fieldErrors?: Readonly<Record<string, string>>;
  fieldBusy?: ReadonlySet<string>;
  pending?: ReadonlySet<string>;
  rowErrors?: Readonly<Record<string, string>>;
  checks?: Readonly<Record<string, CheckState>>;
  masterBusy?: boolean;
  masterError?: string;
  said?: string;
  now?: number;
  onRetry?: () => void;
  onToggle?: (connector: Connector) => void;
  onDraft?: (connector: Connector, field: ConnectorConfigField, value: string) => void;
  onSave?: (connector: Connector, field: ConnectorConfigField) => void;
  onRevert?: (connector: Connector, field: ConnectorConfigField) => void;
  onCheck?: (connector: Connector) => void;
  onAskFirst?: (connector: Connector) => void;
  /** Removes a connector added from a file. */
  onRemove?: (connector: Connector) => void;
  /** Files: she can't reach this folder any more. */
  onRemoveFolder?: (folder: ConnectorFolder) => void;
  /** An MCP server: run it and list its tools again. */
  onMcpTest?: (connector: Connector) => void;
  /** An MCP server's tool on or off, or how it asks. */
  onMcpTool?: (connector: Connector, tool: McpTool, body: { enabled?: boolean; ask?: "auto" | "always" }) => void;
  onAddToken?: () => void;
  onMasterOn?: () => void;
};

const noop = () => undefined;

/** A signed-in account: its picture (initials until it loads, or if it doesn't), name and handle or email. */
function AccountChip({ account }: { account: ConnectorAccount }) {
  const [failed, setFailed] = useState(false);
  const detail = accountDetail(account);
  return (
    <li className="connector-account">
      <span className="connector-avatar" aria-hidden="true">
        <span className="connector-initials">{accountInitials(account)}</span>
        {account.avatarUrl && !failed ? (
          <img src={account.avatarUrl} alt="" width={28} height={28} loading="lazy" referrerPolicy="no-referrer" decoding="async" onError={() => setFailed(true)} />
        ) : null}
      </span>
      <span className="connector-account-text">
        <span className="connector-account-name">{accountTitle(account)}</span>
        {detail ? <span className="connector-account-detail">{detail}</span> : null}
      </span>
      {account.status === "needs_refresh" ? <span className="connector-account-state">Renewing</span> : null}
    </li>
  );
}
const EMPTY: Readonly<Record<string, never>> = {};
const NONE: ReadonlySet<string> = new Set();

/**
 * Connections: what the companions can read from, one row each, as a section of the
 * page's Settings tab (browsers only; the Mac app has Settings › Connections). State lives in ConnectorsPanel.
 */
export function ConnectorsView({
  list,
  loadError,
  native,
  drafts = EMPTY,
  fieldErrors = EMPTY,
  fieldBusy = NONE,
  pending = NONE,
  rowErrors = EMPTY,
  checks = EMPTY,
  masterBusy = false,
  masterError = "",
  said = "",
  now = Date.now(),
  onRetry = noop,
  onToggle = noop,
  onDraft = noop,
  onSave = noop,
  onRevert = noop,
  onCheck = noop,
  onAskFirst = noop,
  onRemove = noop,
  onRemoveFolder = noop,
  onMcpTest = noop,
  onMcpTool = noop,
  onAddToken = noop,
  onMasterOn = noop,
}: ConnectorsViewProps) {
  function field(connector: Connector, f: ConnectorConfigField) {
    const k = fieldKey(connector.id, f.key);
    const id = `connector-${connector.id}-${f.key}`;
    const error = fieldErrors[k];
    const busy = fieldBusy.has(k) || undefined;
    const value = drafts[k] ?? f.value;
    return (
      <div key={f.key} className="connector-field">
        <label htmlFor={id} className="connector-label">
          {f.label}
          {f.required && !f.value ? <span className="connector-needed"> · needed</span> : null}
        </label>
        <input
          id={id}
          type={f.type === "url" ? "url" : "text"}
          inputMode={f.type === "url" ? "url" : undefined}
          value={value}
          placeholder={f.placeholder || undefined}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          aria-required={f.required || undefined}
          aria-invalid={Boolean(error) || undefined}
          aria-busy={busy}
          aria-describedby={error ? `${id}-error` : `${id}-hint`}
          onChange={(event) => onDraft(connector, f, event.target.value)}
          onBlur={() => onSave(connector, f)}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onSave(connector, f);
            } else if (event.key === "Escape" && drafts[k] !== undefined && drafts[k] !== f.value) {
              // Escape puts back what was saved; the menu closes on the next one.
              event.preventDefault();
              event.stopPropagation();
              onRevert(connector, f);
            }
          }}
        />
        <p className="sr-only" id={`${id}-hint`}>
          Saves when you press Return or leave the field.
        </p>
        {error ? (
          <p className="logs-error connector-field-error" id={`${id}-error`} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  /** An address that only the Mac app (or the hub's environment) sets: a page could send the token elsewhere. */
  function locked(connector: Connector, f: ConnectorConfigField) {
    const state = lockedField(f, native, connector.plugin !== null);
    return (
      <div key={f.key} className="connector-field connector-field-locked">
        <div className="connector-secret-line">
          <span className="connector-label">
            {f.label}
            {f.required && !f.value ? <span className="connector-needed"> · needed</span> : null}
          </span>
          <span className="connector-token connector-value">{state.text}</span>
          {state.action === "mac" ? (
            <button type="button" className="btn connector-add-token" aria-label={`Change ${connector.name} ${f.label} in Settings`} onClick={onAddToken}>
              Change it in the Mac app
            </button>
          ) : null}
        </div>
        {state.note ? <p className="logs-note">{state.note}</p> : null}
        {state.env ? (
          <p className="logs-note">
            Set <code className="connector-env">{state.env}</code> where the hub runs, then restart the hub.
          </p>
        ) : null}
      </div>
    );
  }

  /** An MCP server: what runs (or where), Refresh tools, each tool with its switch and how it asks, and Remove. */
  function mcpBlock(connector: Connector) {
    const mcp = connector.mcp!;
    const test = checks[`${connector.id}:mcp`];
    const on = mcp.tools.filter((tool) => tool.enabled).length;
    return (
      <div className="connector-mcp">
        <div className="connector-file">
          <p className="logs-note">
            MCP server. {mcp.transport === "stdio" ? "Runs " : "Connects to "}
            <code className="connector-env">{mcp.transport === "stdio" ? mcp.commandLine : mcp.url}</code>
            {mcp.transport === "stdio" ? " on the Mac." : "."}
          </p>
          <ConfirmButton
            label="Remove"
            confirmLabel="Remove?"
            hint={`Press again to remove ${connector.name}. You can add it again in the Mac app.`}
            confirmAriaLabel={`Remove ${connector.name}?`}
            busy={pending.has(`${connector.id}:remove`)}
            baseClass="btn btn-quiet btn-danger"
            onConfirm={() => onRemove(connector)}
          />
        </div>
        <div className="connector-mcp-test">
          <p className="logs-note">
            {mcp.testedAt
              ? `${mcp.server ? `${mcp.server.name}${mcp.server.version ? ` ${mcp.server.version}` : ""}: ` : ""}${on} of ${mcp.tools.length} tool${mcp.tools.length === 1 ? "" : "s"} on.`
              : "Not tested yet. Test it in the Mac app first, where you can see what it runs."}
          </p>
          {mcp.testedAt ? (
            <button type="button" className="btn" data-action="mcp-refresh" aria-busy={test?.busy || undefined} aria-disabled={test?.busy || undefined} onClick={() => onMcpTest(connector)}>
              {test?.busy ? "Refreshing…" : "Refresh tools"}
            </button>
          ) : null}
        </div>
        {test?.result ? (
          <p className={test.result.ok ? "logs-note" : "logs-error"} role="status">
            {test.result.ok ? test.result.detail : test.result.error}
          </p>
        ) : null}
        {mcp.tools.length ? (
          <ul className="connector-mcp-tools" aria-label={`${connector.name} tools`}>
            {mcp.tools.map((tool) => {
              const label = tool.title || tool.name;
              const nameId = `mcp-tool-${connector.id}-${tool.name}`;
              const busy = pending.has(`${connector.id}:tool:${tool.name}`) || undefined;
              return (
                <li key={tool.name} className={`connector-mcp-tool${tool.enabled ? " on" : ""}`}>
                  <span className="connector-mcp-tool-text">
                    <span className="connector-mcp-tool-name" id={nameId}>
                      {label} <span className={`connector-mcp-kind kind-${tool.kind}`}>{tool.kind === "read" ? "Reads" : "Changes"}</span>
                    </span>
                    {tool.description ? (
                      <span className="connector-mcp-tool-about" title={tool.description}>
                        {tool.description}
                      </span>
                    ) : null}
                  </span>
                  <select
                    className="connector-mcp-ask"
                    aria-label={`When ${label} asks first`}
                    value={tool.ask}
                    disabled={!tool.enabled || busy}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === "auto" || value === "always") onMcpTool(connector, tool, { ask: value });
                    }}
                  >
                    {/* Asking less than "Always asks" is the Mac app's: from here a tool can only ask more. */}
                    <option value="auto" disabled={tool.ask === "always"}>
                      {tool.kind === "read" ? "Doesn't ask" : "Asks first"}
                      {tool.ask === "always" ? " (Mac app)" : ""}
                    </option>
                    <option value="always">Always asks</option>
                    <option value="never" disabled>
                      Never asks (Mac app)
                    </option>
                  </select>
                  <button
                    type="button"
                    role="switch"
                    className="switch"
                    aria-checked={tool.enabled}
                    aria-labelledby={nameId}
                    aria-disabled={busy || !tool.enabled || undefined}
                    title={tool.enabled ? undefined : "Turned on in the Mac app"}
                    data-action="mcp-tool"
                    onClick={() => {
                      // A tool is turned on only in the Mac app; here it can only be turned off.
                      if (tool.enabled) onMcpTool(connector, tool, { enabled: false });
                    }}
                  >
                    <span className="switch-thumb" aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        <p className={`connector-changes${connector.allowChanges ? " on" : ""}`}>
          {connector.allowChanges ? "Changes are on: she reads each one back and waits for your yes." : "Changes are off."} Adding a server, turning a tool on and letting it ask less are set in the Mac app.
        </p>
      </div>
    );
  }

  function row(connector: Connector) {
    const nameId = `connector-name-${connector.id}`;
    const statusId = `connector-status-${connector.id}`;
    const busy = pending.has(connector.id) || undefined;
    const check = checks[connector.id];
    const actions = readActions(connector);
    const changes = changeActions(connector);
    const lastError = lastErrorLine(connector);
    const used = connector.lastUsedAt ? noteWhen(connector.lastUsedAt, now) : "";
    const tone = statusTone(connector.status);
    const signIn = connector.auth.kind === "oauth";
    // A sign-in connector's secrets are its client secret: set and kept in the Mac app.
    const secrets = signIn ? [] : connector.secrets;
    const typed = connector.config.filter((f) => f.type !== "folder");
    return (
      <li key={connector.id} className={`memory-item connector-item${connector.enabled ? " on" : ""}`} data-connector={connector.id} aria-labelledby={nameId}>
        <div className="connector-head">
          {/* A file's connector never borrows a service's logo by picking its id. */}
          <ConnectorLogo id={connector.plugin ? "" : connector.id} category={connector.category} />
          <div className="connector-title">
            <p className="connector-name" id={nameId}>
              {connector.name}
            </p>
            {connector.blurb ? <p className="connector-blurb">{connector.blurb}</p> : null}
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={connector.enabled}
            aria-labelledby={nameId}
            aria-describedby={statusId}
            aria-disabled={busy}
            data-action="toggle"
            onClick={() => onToggle(connector)}
          >
            <span className="switch-thumb" aria-hidden="true" />
          </button>
        </div>
        <p className={`connector-status tone-${tone}`} id={statusId}>
          <span className="connector-dot" aria-hidden="true" />
          {statusLine(connector)}
        </p>
        {connector.mcp ? mcpBlock(connector) : null}
        {connector.plugin && !connector.mcp ? (
          <div className="connector-file">
            <p className="logs-note">
              From a file. Connects to{" "}
              {connector.plugin.host ? <code className="connector-env">{connector.plugin.host}</code> : connector.plugin.ownerTyped ? "an address you type in the Mac app" : "its own address"}{" "}
              only, and only reads.
            </p>
            {wordsSentLines(connector).length ? (
              <p className="logs-note connector-file-words">
                {wordsSentLines(connector).join(" ")} In a reply that has already read your other data, it won't send them.
              </p>
            ) : null}
            <ConfirmButton
              label="Remove"
              confirmLabel="Remove?"
              hint={`Press again to remove ${connector.name}. You can add the file again in the Mac app.`}
              confirmAriaLabel={`Remove ${connector.name}?`}
              busy={pending.has(`${connector.id}:remove`)}
              baseClass="btn btn-quiet btn-danger"
              onConfirm={() => onRemove(connector)}
            />
          </div>
        ) : null}
        {connector.folders ? (
          <div className="connector-folders">
            {connector.folders.length ? (
              <ul aria-label={`${connector.name} folders`}>
                {connector.folders.map((folder) => (
                  <li key={folder.id} className="connector-folder">
                    <span className="connector-folder-text">
                      <span className="connector-folder-name">
                        {folder.name} <span className="connector-folder-mode">{folder.mode === "write" ? "Can write" : "Read only"}</span>
                      </span>
                      <span className={folder.problem ? "connector-folder-path connector-folder-problem" : "connector-folder-path"} title={folder.path}>
                        {folder.problem ?? folder.path}
                      </span>
                    </span>
                    <ConfirmButton
                      label="Remove"
                      confirmLabel="Remove?"
                      hint={`Press again so she can't reach ${folder.name}. The folder and its files stay as they are.`}
                      confirmAriaLabel={`Remove ${folder.name}?`}
                      busy={pending.has(`folder:${folder.id}`)}
                      baseClass="btn btn-quiet btn-danger"
                      onConfirm={() => onRemoveFolder(folder)}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="logs-note">
              {connector.folders.length
                ? "Folders are added in the Mac app, in Settings › Connections › Files."
                : "No folders yet. Add one in the Mac app, in Settings › Connections › Files: she can't see any of your files until you do."}
            </p>
          </div>
        ) : null}
        {connector.sync ? (
          <div className="connector-folders connector-sync" aria-label={`${connector.name} sync`}>
            {syncLines(connector.sync, (iso) => noteWhen(iso, now)).map((line) => (
              <p key={line.text} className={line.warn ? "connector-folder-path connector-folder-problem" : "logs-note"}>
                {line.text}
              </p>
            ))}
          </div>
        ) : null}
        {lastError && !(check?.result && !check.result.ok) ? <p className="connector-last-error">Last error: {lastError}</p> : null}
        {rowErrors[connector.id] ? (
          <p className="logs-error" role="alert">
            {rowErrors[connector.id]}
          </p>
        ) : null}

        {signIn ? (
          <div className="connector-accounts">
            {connector.accounts.length ? (
              <ul aria-label={`${connector.name} accounts`}>
                {connector.accounts.map((account) => (
                  <AccountChip key={account.account} account={account} />
                ))}
              </ul>
            ) : null}
            <p className="logs-note">
              {connector.accounts.length
                ? connector.auth.kind === "oauth" && connector.auth.multiAccount
                  ? "Add or remove accounts in the Mac app, in Settings › Connections."
                  : "Sign out in the Mac app, in Settings › Connections."
                : "Sign in from the Mac app, in Settings › Connections."}
            </p>
          </div>
        ) : null}

        {SETUP_STEPS[connector.id] ? (
          <ol className="connector-steps" aria-label={`Setting up ${connector.name}`}>
            {SETUP_STEPS[connector.id]!.map((step) => (
              <li key={step} className="logs-note">
                {step}
              </li>
            ))}
          </ol>
        ) : null}

        {/* A folder (LifeOS's) is picked in the Mac app and shown in its own lines above. */}
        {typed.length && !signIn ? <div className="connector-fields">{typed.map((f) => (connector.configNativeOnly ? locked(connector, f) : field(connector, f)))}</div> : null}

        {secrets.length ? (
          <ul className="connector-secrets" aria-label={`${connector.name} tokens`}>
            {secrets.map((secret) => {
              const state = tokenState(secret, native, connector.plugin !== null);
              return (
                <li key={secret.key} className={`connector-secret${secret.set ? " set" : ""}`}>
                  <div className="connector-secret-line">
                    <span className="connector-label">{secret.label}</span>
                    <span className="connector-token">{state.text}</span>
                    {state.action === "add" ? (
                      <button type="button" className="btn connector-add-token" aria-label={`Add ${secret.label} in Settings`} onClick={onAddToken}>
                        Add token
                      </button>
                    ) : null}
                  </div>
                  {state.env ? (
                    <p className="logs-note">
                      Set <code className="connector-env">{state.env}</code> where the hub runs, then restart the hub.
                    </p>
                  ) : null}
                  {secret.help && !secret.set ? <p className="logs-note">{secret.help}</p> : null}
                </li>
              );
            })}
          </ul>
        ) : null}

        {actions.length && !connector.mcp ? (
          <div className="connector-actions">
            <p className="connector-label" id={`connector-reads-${connector.id}`}>
              What she can look up
            </p>
            <ul aria-labelledby={`connector-reads-${connector.id}`}>
              {actions.map((action) => (
                <li key={action.id}>{action.summary || action.description || action.id}</li>
              ))}
            </ul>
          </div>
        ) : null}

        {changes.length && !connector.mcp ? (
          <div className="connector-actions">
            <p className="connector-label" id={`connector-changes-${connector.id}`}>
              What she can change
            </p>
            <ul aria-labelledby={`connector-changes-${connector.id}`}>
              {changes.map((action) => (
                <li key={action.id}>
                  {action.summary || action.description || action.id}
                  {action.tier === "write" ? <span className="connector-tier">{connector.askFirst ? " · asks first" : " · runs when asked"}</span> : null}
                </li>
              ))}
            </ul>
            <p className={`connector-changes${connector.allowChanges ? " on" : ""}`}>
              {connector.allowChanges ? "Changes are on." : "Changes are off."} {native ? "Set in Settings › Connections." : "Set in the Mac app."}
            </p>
            {connector.allowChanges && changes.some((a) => a.tier === "write") ? (
              connector.askFirst ? (
                <p className="connector-changes">Ask me first is on: she reads each change back and waits for your yes.</p>
              ) : (
                <p className="connector-changes on">
                  Ask me first is off: changes you ask for run straight away, and “undo” puts them back.{" "}
                  <button
                    type="button"
                    className="btn"
                    data-action="ask-first"
                    aria-busy={pending.has(`${connector.id}:ask`) || undefined}
                    aria-disabled={pending.has(`${connector.id}:ask`) || undefined}
                    onClick={() => onAskFirst(connector)}
                  >
                    Ask me first again
                  </button>
                </p>
              )
            ) : null}
          </div>
        ) : null}

        <div className="memory-meta connector-meta">
          <span className="memory-source">
            {used ? (
              <>
                Last used{" "}
                <time className="memory-date" dateTime={connector.lastUsedAt ?? undefined}>
                  {used}
                </time>
              </>
            ) : (
              "Not used yet"
            )}
          </span>
          <span className="memory-actions">
            <button
              type="button"
              className="btn"
              data-action="check"
              aria-busy={check?.busy || undefined}
              aria-disabled={check?.busy || undefined}
              aria-label={`Check ${connector.name}`}
              onClick={() => onCheck(connector)}
            >
              {check?.busy ? "Checking…" : "Check"}
            </button>
          </span>
        </div>
        <p className={check?.result ? `connector-check ${check.result.ok ? "ok" : "bad"}` : "sr-only"} aria-live="polite">
          {check?.result ? (check.result.ok ? (check.result.detail ? `Works. ${check.result.detail}` : "Works.") : check.result.error) : ""}
        </p>
      </li>
    );
  }

  const master = list?.master;
  return (
    <section className="settings-group connections-section" id="settings-connections" aria-labelledby="settings-connections-title" tabIndex={-1}>
      <div>
        <h3 className="settings-legend" id="settings-connections-title">
          Connections
        </h3>
        <p className="logs-note">Services the companions can use. Each stays off until you turn it on. Signing in, allowing changes and adding connectors from a file happen in the Mac app.</p>
      </div>

      {master && !master.enabled ? (
        <div className="connector-master" role="status">
          <p className="connector-master-title">Connectors are turned off.</p>
          {master.source === "env" ? (
            <p className="logs-note">
              <code className="connector-env">NEF_CONNECTORS=0</code> is set for this hub. Remove it and restart the hub to turn them back on.
            </p>
          ) : (
            <>
              <p className="logs-note">None of them can be used until you turn them back on.</p>
              <button type="button" className="btn btn-primary" aria-busy={masterBusy || undefined} aria-disabled={masterBusy || undefined} onClick={onMasterOn}>
                Turn on connectors
              </button>
            </>
          )}
          {masterError ? (
            <p className="logs-error" role="alert">
              {masterError}
            </p>
          ) : null}
        </div>
      ) : null}

      <p className={said ? "logs-note memory-said" : "sr-only"} aria-live="polite">
        {said}
      </p>

      {list === null ? (
        loadError ? (
          <p className="logs-empty">
            <span className="logs-error">Couldn't load connectors. {loadError}</span>{" "}
            <button type="button" className="btn btn-quiet" onClick={onRetry}>
              Try again
            </button>
          </p>
        ) : (
          <p className="logs-empty">Loading…</p>
        )
      ) : (
        <>
          {loadError ? <p className="logs-error">Couldn't refresh. {loadError}</p> : null}
          {list.connectors.length ? (
            groupConnectors(list.connectors).map((group) => (
              <div key={group.category} className="connector-group">
                <h4 className="connector-group-title" id={`connector-group-${group.category}`}>
                  {CATEGORY_TITLES[group.category]}
                </h4>
                <ul className="memory-list connector-list" aria-labelledby={`connector-group-${group.category}`}>
                  {group.connectors.map(row)}
                </ul>
              </div>
            ))
          ) : (
            <p className="logs-empty">No connectors yet.</p>
          )}
        </>
      )}
    </section>
  );
}

/** Settings' Connections: loads the list, keeps it live, and carries out what the rows ask. */
export function ConnectorsPanel({ refreshKey = 0, native }: Props) {
  const [list, setList] = useState<ConnectorList | null>(null);
  const [loadError, setLoadError] = useState("");
  const [drafts, setDraftState] = useState<Record<string, string>>({});
  /** What's typed, readable at once: a blur can come before the render that typing caused. */
  const draftsRef = useRef<Record<string, string>>({});
  const setDrafts = useCallback((next: (current: Record<string, string>) => Record<string, string>) => {
    draftsRef.current = next(draftsRef.current);
    setDraftState(draftsRef.current);
  }, []);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [fieldBusy, setFieldBusy] = useState<ReadonlySet<string>>(new Set());
  const fieldBusyRef = useRef(new Set<string>());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const pendingRef = useRef(new Set<string>());
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [masterBusy, setMasterBusy] = useState(false);
  const [masterError, setMasterError] = useState("");
  const [said, setSaid] = useState("");
  /** Only the newest list request may land, and none started before a change made here. */
  const loadSeq = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++loadSeq.current;
    try {
      const fresh = await loadConnectors();
      if (mine !== loadSeq.current) return;
      setList(fresh);
      setLoadError("");
    } catch (err) {
      if (mine !== loadSeq.current) return;
      setLoadError(connectorErrorText(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, refreshKey]);

  const saidTimer = useRef<number | null>(null);
  function say(text: string) {
    setSaid(text);
    if (saidTimer.current) window.clearTimeout(saidTimer.current);
    saidTimer.current = window.setTimeout(() => setSaid(""), 6000);
  }
  useEffect(
    () => () => {
      if (saidTimer.current) window.clearTimeout(saidTimer.current);
    },
    [],
  );

  function mark(ref: { current: Set<string> }, set: (next: ReadonlySet<string>) => void, key: string, on: boolean) {
    if (on) ref.current.add(key);
    else ref.current.delete(key);
    set(new Set(ref.current));
  }

  function replace(saved: Connector | null) {
    if (!saved) return;
    setList((current) => (current ? { ...current, connectors: current.connectors.map((c) => (c.id === saved.id ? saved : c)) } : current));
  }

  async function toggle(connector: Connector) {
    if (pendingRef.current.has(connector.id)) return;
    const enabled = !connector.enabled;
    mark(pendingRef, setPending, connector.id, true);
    setRowErrors(({ [connector.id]: _, ...rest }) => rest);
    loadSeq.current++;
    // The switch moves at once; back if the hub says no.
    setList((current) =>
      current ? { ...current, connectors: current.connectors.map((c) => (c.id === connector.id ? { ...c, enabled } : c)) } : current,
    );
    try {
      replace(await setConnectorEnabled(connector.id, enabled));
      say(`${connector.name} ${enabled ? "on" : "off"}.`);
    } catch (err) {
      setRowErrors((current) => ({ ...current, [connector.id]: connectorErrorText(err) }));
    } finally {
      mark(pendingRef, setPending, connector.id, false);
      void refresh();
    }
  }

  function draft(connector: Connector, field: ConnectorConfigField, value: string) {
    const k = fieldKey(connector.id, field.key);
    setDrafts((current) => ({ ...current, [k]: value }));
    setFieldErrors(({ [k]: _, ...rest }) => rest);
  }

  function revert(connector: Connector, field: ConnectorConfigField) {
    const k = fieldKey(connector.id, field.key);
    setDrafts(({ [k]: _, ...rest }) => rest);
    setFieldErrors(({ [k]: _, ...rest }) => rest);
  }

  async function save(connector: Connector, field: ConnectorConfigField) {
    const k = fieldKey(connector.id, field.key);
    const value = draftsRef.current[k];
    if (value === undefined || fieldBusyRef.current.has(k)) return;
    const trimmed = value.trim();
    if (trimmed === field.value) {
      revert(connector, field);
      return;
    }
    mark(fieldBusyRef, setFieldBusy, k, true);
    loadSeq.current++;
    try {
      replace(await saveConnectorConfig(connector.id, field.key, trimmed));
      // Cleared only if nothing new was typed while it saved.
      setDrafts((current) => {
        if (current[k] !== value) return current;
        const { [k]: _, ...rest } = current;
        return rest;
      });
      say(`${field.label} saved.`);
    } catch (err) {
      setFieldErrors((current) => ({ ...current, [k]: connectorErrorText(err) }));
    } finally {
      mark(fieldBusyRef, setFieldBusy, k, false);
      void refresh();
    }
  }

  async function askFirst(connector: Connector) {
    const key = `${connector.id}:ask`;
    if (pendingRef.current.has(key)) return;
    mark(pendingRef, setPending, key, true);
    setRowErrors(({ [connector.id]: _, ...rest }) => rest);
    loadSeq.current++;
    try {
      replace(await askFirstAgain(connector.id));
      say(`${connector.name} asks first again.`);
    } catch (err) {
      setRowErrors((current) => ({ ...current, [connector.id]: connectorErrorText(err) }));
    } finally {
      mark(pendingRef, setPending, key, false);
      void refresh();
    }
  }

  async function remove(connector: Connector) {
    const key = `${connector.id}:remove`;
    if (pendingRef.current.has(key)) return;
    mark(pendingRef, setPending, key, true);
    setRowErrors(({ [connector.id]: _, ...rest }) => rest);
    loadSeq.current++;
    try {
      await removeConnector(connector.id);
      setList((current) => (current ? { ...current, connectors: current.connectors.filter((c) => c.id !== connector.id) } : current));
      say(`${connector.name} removed.`);
    } catch (err) {
      setRowErrors((current) => ({ ...current, [connector.id]: connectorErrorText(err) }));
    } finally {
      mark(pendingRef, setPending, key, false);
      void refresh();
    }
  }

  async function dropFolder(folder: ConnectorFolder) {
    const key = `folder:${folder.id}`;
    if (pendingRef.current.has(key)) return;
    mark(pendingRef, setPending, key, true);
    setRowErrors(({ files: _, ...rest }) => rest);
    loadSeq.current++;
    try {
      await removeFolder(folder.id);
      setList((current) =>
        current
          ? { ...current, connectors: current.connectors.map((c) => (c.folders ? { ...c, folders: c.folders.filter((f) => f.id !== folder.id) } : c)) }
          : current,
      );
      say(`${folder.name} removed. She can't reach it now.`);
    } catch (err) {
      setRowErrors((current) => ({ ...current, files: connectorErrorText(err) }));
    } finally {
      mark(pendingRef, setPending, key, false);
      void refresh();
    }
  }

  async function mcpTest(connector: Connector) {
    const key = `${connector.id}:mcp`;
    if (checks[key]?.busy) return;
    setChecks((current) => ({ ...current, [key]: { busy: true, result: null } }));
    const result = await testMcpServer(connector.id);
    setChecks((current) => ({ ...current, [key]: { busy: false, result } }));
    void refresh();
  }

  async function mcpTool(connector: Connector, tool: McpTool, body: { enabled?: boolean; ask?: "auto" | "always" }) {
    const key = `${connector.id}:tool:${tool.name}`;
    if (pendingRef.current.has(key)) return;
    mark(pendingRef, setPending, key, true);
    setRowErrors(({ [connector.id]: _, ...rest }) => rest);
    loadSeq.current++;
    try {
      replace(await setMcpTool(connector.id, tool.name, body));
      const label = tool.title || tool.name;
      say(body.enabled === undefined ? `${label} ${body.ask === "always" ? "always asks first" : "asks as its kind says"}.` : `${label} ${body.enabled ? "on" : "off"}.`);
    } catch (err) {
      setRowErrors((current) => ({ ...current, [connector.id]: connectorErrorText(err) }));
    } finally {
      mark(pendingRef, setPending, key, false);
      void refresh();
    }
  }

  async function check(connector: Connector) {
    if (checks[connector.id]?.busy) return;
    setChecks((current) => ({ ...current, [connector.id]: { busy: true, result: null } }));
    const result = await checkConnector(connector.id);
    setChecks((current) => ({ ...current, [connector.id]: { busy: false, result } }));
    void refresh();
  }

  async function masterOn() {
    if (masterBusy) return;
    setMasterBusy(true);
    setMasterError("");
    loadSeq.current++;
    try {
      await setConnectorsMaster(true);
      say("Connectors are on.");
    } catch (err) {
      setMasterError(connectorErrorText(err));
    } finally {
      setMasterBusy(false);
      void refresh();
    }
  }

  return (
    <ConnectorsView
      list={list}
      loadError={loadError}
      native={native}
      drafts={drafts}
      fieldErrors={fieldErrors}
      fieldBusy={fieldBusy}
      pending={pending}
      rowErrors={rowErrors}
      checks={checks}
      masterBusy={masterBusy}
      masterError={masterError}
      said={said}
      onRetry={() => void refresh()}
      onToggle={(connector) => void toggle(connector)}
      onDraft={draft}
      onSave={(connector, field) => void save(connector, field)}
      onRevert={revert}
      onCheck={(connector) => void check(connector)}
      onAskFirst={(connector) => void askFirst(connector)}
      onRemove={(connector) => void remove(connector)}
      onRemoveFolder={(folder) => void dropFolder(folder)}
      onMcpTest={(connector) => void mcpTest(connector)}
      onMcpTool={(connector, tool, body) => void mcpTool(connector, tool, body)}
      onAddToken={() => postNative({ type: "open", view: MAC_CONNECTORS_VIEW })}
      onMasterOn={() => void masterOn()}
    />
  );
}
