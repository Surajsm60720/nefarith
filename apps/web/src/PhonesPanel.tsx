import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ConfirmButton } from "./ConfirmButton.tsx";
import {
  type AccessStatus,
  type LinkedDevice,
  type PairingOffer,
  LAN_NOTE,
  LOCAL_ONLY,
  NO_TAILSCALE,
  accessLine,
  addressHost,
  codeIsLive,
  failureLine,
  formatCountdown,
  groupCode,
  deviceDetail,
  phoneAddresses,
  qrPath,
} from "./phones.ts";

async function call<T>(path: string, init: RequestInit | undefined, fallback: string): Promise<{ ok: true; body: T } | { ok: false; status: number; error: string }> {
  let res: Response;
  try {
    res = await fetch(path, { cache: "no-store", ...init, headers: init?.body ? { "content-type": "application/json" } : undefined });
  } catch {
    return { ok: false, status: 0, error: "Can't reach the hub." };
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string; reason?: string }) | null;
  if (!res.ok || !body) return { ok: false, status: res.status, error: failureLine(res.status, body, fallback) };
  return { ok: true, body };
}

/**
 * Settings › iPhone in a browser on the hub's machine: let the iPhone app connect, pair one
 * with a QR code or 6-digit code, and see or remove linked devices. Mirrors the Mac app's
 * Settings › iPhone (Settings/PhonesPane.swift).
 */
export function PhonesPanel() {
  const [access, setAccess] = useState<AccessStatus | null>(null);
  const [devices, setDevices] = useState<LinkedDevice[] | null>(null);
  const [offer, setOffer] = useState<PairingOffer | null>(null);
  const [localOnly, setLocalOnly] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const issuing = useRef(false);
  const failedAt = useRef(0);

  const fail = useCallback((result: { status: number; error: string }) => {
    if (result.status === 403) setLocalOnly(true);
    else setError(result.error);
  }, []);

  const loadAccess = useCallback(async () => {
    const result = await call<AccessStatus>("/api/devices/access", undefined, "Phone access didn't load");
    if (result.ok) setAccess(result.body);
    else fail(result);
  }, [fail]);

  const loadDevices = useCallback(async () => {
    const result = await call<{ devices: LinkedDevice[] }>("/api/devices", undefined, "Linked devices didn't load");
    if (result.ok) setDevices(result.body.devices);
    else fail(result);
  }, [fail]);

  const issue = useCallback(async () => {
    if (issuing.current) return;
    issuing.current = true;
    try {
      const result = await call<PairingOffer>("/api/devices/pairing", { method: "POST" }, "Couldn't make a code");
      if (result.ok) {
        setOffer(result.body);
        setNow(Date.now());
        failedAt.current = 0;
      } else {
        failedAt.current = Date.now();
        fail(result);
      }
    } finally {
      issuing.current = false;
    }
  }, [fail]);

  useEffect(() => {
    void loadAccess();
    void loadDevices();
  }, [loadAccess, loadDevices]);

  const on = Boolean(access && (access.tailnet || access.lan));
  const open = on && access?.listening === "network" && !localOnly;

  // Live: a device paired, was renamed or removed, or access changed on another surface.
  // A pairing uses up the code on screen, so a fresh one follows at once.
  useEffect(() => {
    if (localOnly || typeof EventSource === "undefined") return;
    const source = new EventSource("/api/events");
    source.addEventListener("devices", (message) => {
      let change = "";
      try {
        change = String((JSON.parse((message as MessageEvent<string>).data) as { change?: unknown }).change ?? "");
      } catch {
        // A malformed event still means something changed.
      }
      if (change === "access") {
        void loadAccess();
        return;
      }
      void loadDevices();
      if (change === "paired") setOffer(null);
    });
    return () => source.close();
  }, [localOnly, loadAccess, loadDevices]);

  // A code only while this is on screen and the listener is open; a new one when it runs out,
  // and when the networks change (the addresses in the link do). A failed try waits 10 s.
  const accessKey = access ? `${access.tailnet}${access.lan}${access.listening}` : "";
  useEffect(() => {
    setOffer(null);
  }, [open, accessKey]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open || codeIsLive(offer, now) || now - failedAt.current < 10_000) return;
    void issue();
  }, [open, offer, now, issue]);

  async function setNetworks(next: { tailnet: boolean; lan: boolean }) {
    if (saving) return;
    setSaving(true);
    setError("");
    const result = await call<AccessStatus>("/api/devices/access", { method: "PUT", body: JSON.stringify(next) }, "That didn't save");
    if (result.ok) setAccess(result.body);
    else fail(result);
    setSaving(false);
  }

  if (localOnly) {
    return (
      <div className="settings-group" id="settings-iphone">
        <p className="settings-legend">iPhone</p>
        <p className="logs-note">{LOCAL_ONLY}</p>
      </div>
    );
  }

  const status = access ? accessLine(access) : null;

  return (
    <div className="settings-group phones" id="settings-iphone">
      <p className="settings-legend">iPhone</p>
      <p className="logs-note">Talk to them from your iPhone.</p>

      <div className="phones-card">
        <SwitchRow
          title="Let your iPhone connect"
          body="Through Tailscale, at home or away."
          checked={Boolean(access?.tailnet)}
          locked={Boolean(access?.forced.tailnet)}
          busy={saving || !access}
          onChange={(value) => access && void setNetworks({ tailnet: value, lan: value ? access.lan : false })}
        />
        {access?.tailnet || access?.lan ? (
          <SwitchRow
            title="Also on your home Wi‑Fi"
            body={LAN_NOTE}
            checked={access.lan}
            locked={access.forced.lan}
            busy={saving}
            onChange={(value) => void setNetworks({ tailnet: access.tailnet, lan: value })}
          />
        ) : null}
        {status ? (
          <p className={`connector-status${status.tone === "ok" ? " tone-on" : status.tone === "warn" ? " tone-warn" : ""}`} role="status">
            <span className="connector-dot" aria-hidden="true" />
            {status.text}
          </p>
        ) : null}
      </div>

      {error ? (
        <p className="logs-error" role="alert">
          {error}
        </p>
      ) : null}

      {open && offer ? <AddPhone offer={offer} now={now} onNewCode={() => void issue()} /> : null}

      <LinkedDevices devices={devices} now={now} onChanged={loadDevices} onError={fail} />
    </div>
  );
}

function SwitchRow(props: { title: string; body: string; checked: boolean; locked: boolean; busy: boolean; onChange: (value: boolean) => void }) {
  const id = useId();
  return (
    <div className="phones-row">
      <div className="phones-row-text">
        <p className="phones-row-title" id={`${id}-t`}>
          {props.title}
        </p>
        <p className="logs-note" id={`${id}-b`}>
          {props.locked ? "Turned on where the hub was started (NEF_PHONE_ACCESS)." : props.body}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        className="switch"
        aria-checked={props.checked}
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-b`}
        aria-disabled={props.busy || props.locked || undefined}
        onClick={() => {
          if (props.busy || props.locked) return;
          props.onChange(!props.checked);
        }}
      >
        <span className="switch-thumb" aria-hidden="true" />
      </button>
    </div>
  );
}

function AddPhone({ offer, now, onNewCode }: { offer: PairingOffer; now: number; onNewCode: () => void }) {
  const qr = useMemo(() => qrPath(offer.link), [offer.link]);
  const [copied, setCopied] = useState(false);
  const addresses = phoneAddresses(offer.addresses);
  const hasTailscale = addresses.some((address) => address.kind === "tailscale");
  const left = Date.parse(offer.expiresAt) - now;

  async function copy() {
    try {
      await navigator.clipboard.writeText(offer.link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="phones-card phones-add" aria-label="Add an iPhone" role="group">
      <p className="phones-row-title">Add an iPhone</p>
      <div className="phones-pair">
        <svg className="phones-qr" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" role="img" aria-label="QR code to link your iPhone">
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.d} fill="#000" />
        </svg>
        <div className="phones-code-side">
          <p className="logs-note">Scan this with your iPhone's Camera, or type the code in the Nefarith app.</p>
          <p className="phones-code" aria-label={`Code ${offer.code.split("").join(" ")}`}>
            {groupCode(offer.code)}
          </p>
          <p className="logs-note" aria-live="off">
            {left > 0 ? `Works for ${formatCountdown(left)}, once.` : "Making a new code…"}
          </p>
          <div className="phones-actions">
            <button type="button" className="btn" onClick={onNewCode}>
              New code
            </button>
            <button type="button" className="btn" onClick={() => void copy()}>
              {copied ? "Copied" : "Copy link"}
            </button>
          </div>
        </div>
      </div>
      {addresses.length ? (
        <div className="phones-addresses">
          <p className="logs-note">Your iPhone will try:</p>
          <ul>
            {addresses.map((address) => (
              <li key={address.url}>
                <span className="phones-address-kind">{address.kind === "tailscale" ? "Tailscale" : "Home Wi‑Fi"}</span>
                <span className="phones-address-host">{addressHost(address.url)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {hasTailscale ? null : <p className="logs-note">{NO_TAILSCALE}</p>}
    </div>
  );
}

function LinkedDevices(props: {
  devices: LinkedDevice[] | null;
  now: number;
  onChanged: () => Promise<void>;
  onError: (result: { status: number; error: string }) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);

  async function remove(device: LinkedDevice) {
    setBusy(device.id);
    const result = await call<{ removed: string }>(`/api/devices/${encodeURIComponent(device.id)}`, { method: "DELETE" }, "Couldn't remove it");
    if (!result.ok) props.onError(result);
    await props.onChanged();
    setBusy(null);
  }

  async function rename() {
    if (!renaming) return;
    const name = renaming.name.trim();
    if (!name) return;
    setBusy(renaming.id);
    const result = await call<{ device: LinkedDevice }>(
      `/api/devices/${encodeURIComponent(renaming.id)}`,
      { method: "PATCH", body: JSON.stringify({ name }) },
      "Couldn't rename it",
    );
    if (!result.ok) props.onError(result);
    setRenaming(null);
    await props.onChanged();
    setBusy(null);
  }

  return (
    <div className="phones-card" role="group" aria-label="Your iPhones">
      <p className="phones-row-title">Your iPhones</p>
      {props.devices === null ? <p className="logs-note">Looking…</p> : null}
      {props.devices?.length === 0 ? <p className="logs-note">None linked yet.</p> : null}
      {props.devices?.length ? (
        <ul className="phones-devices">
          {props.devices.map((device) => {
            const editing = renaming?.id === device.id;
            const detail = deviceDetail(device, props.now);
            return (
              <li key={device.id} className="phones-device">
                {editing ? (
                  <form
                    className="phones-rename"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void rename();
                    }}
                  >
                    <input
                      className="phones-rename-input"
                      value={renaming.name}
                      maxLength={64}
                      aria-label={`New name for ${device.name}`}
                      autoFocus
                      onChange={(event) => setRenaming({ id: device.id, name: event.currentTarget.value })}
                      onKeyDown={(event) => {
                        if (event.key === "Escape") setRenaming(null);
                      }}
                    />
                    <button type="submit" className="btn btn-primary" disabled={busy === device.id || !renaming.name.trim()}>
                      Save
                    </button>
                    <button type="button" className="btn btn-quiet" onClick={() => setRenaming(null)}>
                      Cancel
                    </button>
                  </form>
                ) : (
                  <>
                    <div className="phones-row-text">
                      <p className="phones-device-name">{device.name}</p>
                      <p className="logs-note">{detail}</p>
                    </div>
                    <div className="phones-actions">
                      <button type="button" className="btn btn-quiet" disabled={busy === device.id} onClick={() => setRenaming({ id: device.id, name: device.name })}>
                        Rename
                      </button>
                      <ConfirmButton
                        label="Remove"
                        confirmLabel="Remove?"
                        hint={`Press again to remove ${device.name}. It stops working at once.`}
                        confirmAriaLabel={`Remove ${device.name}?`}
                        busy={busy === device.id}
                        baseClass="btn btn-quiet btn-danger"
                        onConfirm={() => void remove(device)}
                      />
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
