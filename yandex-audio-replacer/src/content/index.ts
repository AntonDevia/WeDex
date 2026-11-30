import { observePlayer } from "./track-observer";
import { createMenuIntegration } from "./menu-injector";
import { request } from "../shared/messaging";
const integration = createMenuIntegration();
let connected = true;
let latestSequence = 0;
const dispose = observePlayer((snapshot) => {
  if (!connected) return;
  latestSequence = snapshot.sequence;
  integration.update(snapshot, false);
  void request<{ mapped: boolean }>({
    target: "worker",
    type: "SNAPSHOT",
    snapshot,
  })
    .then((result) => {
      if (snapshot.sequence === latestSequence)
        integration.update(snapshot, result.mapped);
    })
    .catch(() => {
      if (!chrome.runtime?.id) {
        connected = false;
        dispose();
        integration.dispose();
      }
    });
});
window.addEventListener(
  "pagehide",
  () => {
    dispose();
    integration.dispose();
  },
  { once: true },
);
