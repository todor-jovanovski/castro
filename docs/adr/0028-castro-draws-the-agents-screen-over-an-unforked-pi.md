# Castro draws the agent's screen itself, over an unforked pi

Castro drew its own header, footer and overlays in Rosé Pine, and pi drew everything between them in the terminal's colors, so the agent looked like two programs, and like neither in a terminal with a theme of its own.
pi's extensions can replace the header, the footer, the message editor and a tool's rows, but not what you read all day: your messages, the agent's text and its thoughts.

Castro now draws the whole of the agent's screen, in one look, Lamplight: there is one light, and it is where you should look.
pi stays as it is, and goes on doing everything but the drawing.
Castro takes pi's interactive mode as it starts, gives the containers of its screen a render and a mouse handler of its own, and reads the components pi puts in them, a message or a tool's call, as what they hold.

The colors are the terminal's own: three inks between its text and its background, and its blue, yellow, green, red and magenta for what works, asks, is done, failed and is yours, each moved away from the background until it can be read.

## Considered Options

- A fork of pi with a screen of Castro's: every upgrade of pi would be a merge, against [ADR-0004](0004-own-command-on-pinned-pi.md).
- pi's extension API alone: public, but it leaves the transcript and the thoughts as they are, and those are most of the screen.
- An interactive mode of Castro's own on pi's SDK: the look would be free of pi's, but so would the session tree, the settings, the logins and every other dialog, which Castro would have to build and keep up with pi's.
- A palette of Castro's, as before: it clashes with every terminal but the one it was made for, Casterm included.

## Consequences

- Castro relies on parts of pi that its types keep to themselves.
  They are all named in `src/agent/look/pi-screen.ts`, whose test fails by name when an upgrade of pi changes one, so the upgrade job stops there rather than your screen.
- What Castro does not know is drawn as it draws itself: an extension's own components and messages at the words' edge, its dialogs in the frame every dialog has, and its header, footer or editor in their places.
- A theme you choose in pi by name is kept, and the look takes its colors from it; pi's own dialogs draw in the look's colors while you have pi's system theme.
- In pi's regular mode the page is the terminal's scrollback, where a change above the screen redraws everything, so there the page does not move.
- What pi does not keep, how long each thought took and what a turn came to, Castro keeps in the session with an entry of its own as each turn ends.
