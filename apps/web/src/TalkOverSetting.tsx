import { useId, useState } from "react";
import { setTalkOver, talkOverChosen, talkOverOn } from "./bargeIn.ts";

/**
 * Settings › Talking over her, in a browser. Inside the Mac app the switch is the app's own
 * (it tells the page with a `talkOver` command), so this isn't shown there.
 */
export function TalkOverSetting() {
  const [on, setOn] = useState(talkOverOn);
  const chosen = talkOverChosen();
  const id = useId();
  return (
    <div className="settings-group voice-section">
      <p className="settings-legend">Talking over her</p>
      <div className="phones-card">
        <div className="phones-row">
          <div className="phones-row-text">
            <p className="phones-row-title" id={`${id}-t`}>
              Talk over her to interrupt
            </p>
            <p className="logs-note" id={`${id}-b`}>
              With the mic on, start talking while she speaks: she goes quiet, listens, and answers what you said.
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="switch"
            aria-checked={on}
            aria-labelledby={`${id}-t`}
            aria-describedby={`${id}-b`}
            onClick={() => {
              setTalkOver(!on);
              setOn(!on);
            }}
          >
            <span className="switch-thumb" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="logs-note">
        Best with headphones. On speakers the browser's echo cancelling has to keep her own voice from stopping her; if she stops on her own, turn this off.
        {chosen ? "" : on ? " On because this browser says you're using headphones." : " Browsers can't always tell when you're wearing headphones, so it starts off."}
      </p>
    </div>
  );
}
