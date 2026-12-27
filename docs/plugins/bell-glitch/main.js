// bell-glitch — reacts to something the terminal tells plugins about.
//
// When any pane rings the bell (try: printf '\a'), the scanlines get heavy for a fifth of a second and
// then go back to whatever the screen effect is set to. It works with screen effects off, too.
//
// argotty.on(name, fn) knows: "bell" {pane}, "notify" {pane, text}, "cwd" {pane, cwd}, "tab" {number}.
// It returns a function that stops listening.
export default function (argotty) {
  argotty.on("bell", () => {
    argotty.effect.pulse({ scanline: 0.7, scanlineSize: 4, mask: 0.3 }, 200);
  });
}
