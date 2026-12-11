import { headphonesLabel, useHeadphones } from "./audioOutput.ts";
import { nativePlatform } from "./nativeBridge.ts";

/**
 * A quiet sign in the top bar, beside Script: AirPods or headphones, while the Mac's sound goes
 * to them. Not a control: no click, no focus stop; the name is in its label and tooltip.
 */
export function HeadphonesSign() {
  const headphones = useHeadphones();
  if (nativePlatform() !== "macos") return null;
  const { label, tip } = headphonesLabel(headphones);
  return (
    <span className="headphones-sign" role="img" aria-label={label} title={tip} hidden={!headphones.on}>
      {headphones.airpods ? (
        <svg className="headphones-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <circle cx="4.6" cy="4.4" r="2.6" fill="currentColor" />
          <rect x="5.45" y="4.4" width="1.8" height="9.6" rx="0.9" fill="currentColor" />
          <circle cx="11.4" cy="4.4" r="2.6" fill="currentColor" />
          <rect x="8.75" y="4.4" width="1.8" height="9.6" rx="0.9" fill="currentColor" />
        </svg>
      ) : (
        <svg className="headphones-glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path d="M2.6 10V8.2a5.4 5.4 0 0 1 10.8 0V10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="1.6" y="8.8" width="3.6" height="5.4" rx="1.3" fill="currentColor" />
          <rect x="10.8" y="8.8" width="3.6" height="5.4" rx="1.3" fill="currentColor" />
        </svg>
      )}
    </span>
  );
}
