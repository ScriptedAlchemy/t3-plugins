// One observed window and the clicks an agent asks for. The driver's daemon can die or lose its
// reply at any step, and an agent can ask twice with the same frame. This checks that a frame
// clicks at most once and that a click which may have landed is never reported as not sent.
// Each switch is one rule; false is the gap it closes.

// driver.ts recovering: a failed click is reported, never sent again after a restart.
const CLICK_IS_NEVER_RESENT: boolean = true;
// cua.ts click: the click names its capture, which the driver spends together with the input.
const CAPTURE_IS_SPENT_WITH_THE_CLICK: boolean = true;
// cua.ts click: only the driver's own refusal is reported as not sent.
const ONLY_A_REFUSAL_IS_NOT_SENT: boolean = true;

let daemon: "up" | "down" = "up";
// The driver's capture behind the agent's newest frame.
let capture: "none" | "live" | "spent" = "none";
// Clicks the app received for that frame.
let delivered = 0;
// A click the app received was reported to the agent as not sent.
let sentButCalledNotSent = false;

// driver.ts recovering: a read restarts a dead daemon, which forgets its captures.
export function observe() {
  daemon = "up";
  capture = "live";
  delivered = 0;
}
export function daemonDies() {
  daemon = "down";
  if (capture === "live") capture = "none";
}

function send(): "delivered" | "refused" | "no-answer" {
  if (daemon === "down") return "no-answer";
  if (capture !== "live") return "refused";
  if (delivered < 2) delivered += 1;
  if (CAPTURE_IS_SPENT_WITH_THE_CLICK) capture = "spent";
  return "delivered";
}

// cua.ts click. The reply can be lost after the app got the click, and the daemon can die with it.
export function click(replyLost: boolean, diesAfter: boolean) {
  if (capture === "none" && daemon === "up") return;
  const before = delivered;
  let outcome = send();
  if (outcome === "delivered" && diesAfter) daemonDies();
  const unanswered = outcome === "no-answer" || (outcome === "delivered" && replyLost);
  if (unanswered && !CLICK_IS_NEVER_RESENT) {
    daemon = "up";
    if (capture === "live") capture = "none";
    outcome = send();
  } else if (unanswered) {
    outcome = "no-answer";
  }
  const notSent = outcome === "refused" || (outcome === "no-answer" && !ONLY_A_REFUSAL_IS_NOT_SENT);
  if (notSent && delivered > before) sentButCalledNotSent = true;
}

export function aFrameClicksAtMostOnce() {
  return delivered <= 1;
}
export function aSentClickIsNeverCalledNotSent() {
  return !sentButCalledNotSent;
}
