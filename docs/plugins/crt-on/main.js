// crt-on — the screen switches on like an old tube: a dot, a bright line, then the picture opens.
//
// It plays when the plugin is loaded (Argotty starting, or Reload in Settings), and again on
//   printf '\e]9;crt\a'
//
// It animates the whole page, which is outside the plugin API, so a later Argotty may break it.
export default function (argotty) {
  const page = document.documentElement;
  let playing;

  const stop = () => {
    playing?.cancel();
    playing = undefined;
    page.style.background = "";
  };
  const play = () => {
    stop();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    page.style.background = "#000";
    playing = document.body.animate(
      [
        { transform: "scale(0, 0.004)", filter: "brightness(30)", offset: 0 },
        { transform: "scale(0.02, 0.004)", filter: "brightness(30)", offset: 0.12 },
        { transform: "scale(1, 0.004)", filter: "brightness(30)", offset: 0.34, easing: "cubic-bezier(0.2, 0.8, 0.3, 1)" },
        { transform: "scale(1, 1.03)", filter: "brightness(3)", offset: 0.62 },
        { transform: "scale(1, 1)", filter: "brightness(1.25)", offset: 0.72 },
        { transform: "scale(1, 1)", filter: "brightness(1.6)", offset: 0.8 },
        { transform: "scale(1, 1)", filter: "brightness(1)", offset: 1 },
      ],
      { duration: 1100 },
    );
    playing.onfinish = stop;
  };

  argotty.on("notify", ({ text }) => {
    if (text === "crt") play();
  });
  play();
  return stop;
}
