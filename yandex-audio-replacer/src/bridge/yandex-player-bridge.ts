// Optional Scripting API MAIN-world diagnostic. No private player APIs or wrappers.
// This function is self-contained because Chrome serializes its source.
export function inspectMainMedia() {
  return [...document.querySelectorAll("audio,video")].map((element) => {
    const media = element as HTMLMediaElement;
    return {
      tag: media.tagName,
      paused: media.paused,
      position: media.currentTime,
      duration: Number.isFinite(media.duration) ? media.duration : null,
      readyState: media.readyState,
    };
  });
}
