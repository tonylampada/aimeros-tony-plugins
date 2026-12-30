# GPS: before you drive

There is no account and no key. With the defaults the plugin uses public OpenStreetMap services run by
volunteers, which is fine for one person's trips.

## 1. Let the map read your position

1. Turn the plugin on, then open the map: the **+** of the panes, **GPS**, or ask an agent ("open the GPS").
2. The browser asks whether AimerOS may know your location. Allow it. On an iPhone, also check
   **Settings → Privacy & Security → Location Services** is on for the browser you use.
3. In a browser the position is read only while the GPS pane is on screen. Keep that pane in front while you
   drive; the screen stays on by itself ("Keep the screen on").

AimerOS must be opened over **https** (or on `localhost`): a browser gives no position to a page on plain http.

### In the iPhone app: also with the screen locked

In the native iPhone app the app reads the position, not the page, so the map goes on with the phone in a
pocket: the screen locked, or another app in front.

1. Open the GPS pane in the app. iOS asks whether AimerOS may use your location: choose **While Using the
   App**. That is enough; it never asks for "Always".
2. Set a route (search on the map, or ask the agent) and put the phone away. The agent goes on being told the
   turns, a new route and the arrival, and says them in a voice call. iOS shows its location mark in the
   status bar while the position is read.
3. A small line at the bottom of the map says where the position comes from: "from the app, also with the
   screen locked", or "from this page, while it shows". `aimeros gps where` says it too ("Source").

The reading stops by itself, so a map you forgot does not empty the battery: when you close the GPS pane;
with the phone locked, about 20 minutes after the map was last used when no route is under way (arriving
ends the route), and with a route under way after 45 minutes without moving (the agent is told once that it
stopped following); and 8 hours after you last had the app open, whatever happens. iOS does not let it start again
behind a locked screen: open the app with the GPS pane, and it goes on.

It needs a version of the app that reads the position (the map's line says "from this page" with an older
one, and then it works as in a browser: only while the pane is on screen).

## 2. What leaves this machine, and to whom

Your position is posted by the pane, or sent by the iPhone app, to your own AimerOS server, which keeps
only the latest one, in memory.
No track is recorded and nothing of it is written to the log. The destination and the pins are kept in the
plugin's data folder until you clear them.

The view itself asks nothing of the internet. Your AimerOS server asks these, each a setting you can change:

| Setting | Default | What it receives |
|---|---|---|
| Tile server | `tile.openstreetmap.org` | Which squares of the map you look at (so, roughly where you are). Kept on this machine for a week. |
| Geocoding server | `nominatim.openstreetmap.org` | The words you search for. Your position, when an agent asks where you are or you hold a finger on the map. |
| Routing server | `routing.openstreetmap.de` | Your position and your destination, each time a route is worked out (also when you leave the route). |
| Places server | `overpass-api.de` | Your position, or the line of the route ahead, when an agent looks for something near you. |

Each call says it comes from `AimerOS-GPS`, as these services require, and nothing else about you. They ask to
be used gently, so the plugin makes at most one call a second to each and keeps the answers.

## 3. If you use it a lot

- Fill in **Contact** (an e-mail or a web address): the services' rules ask for a way to reach whoever sends
  many requests, and block the ones that give none.
- Or run your own: any tile server with `{z}/{x}/{y}` addresses, a Nominatim or Photon, a server that speaks
  OSRM's API (`{profile}` in its address becomes `car`, `bike` or `foot`), an Overpass. A server on your own
  network keeps the position on your own network.
- The public routing server at `router.project-osrm.org` also works, for cars only.

## 4. Talking to the agent while you drive

- Ask in the conversation: "where am I?", "take me to the bakery on Rua Sete", "is there fuel on the way?".
  The agent runs `aimeros gps where`, `route` and `near`, and the map follows.
- **Tell the agent** decides what the map types into that conversation by itself: a turn about a minute
  ahead, a new route after you left the old one, the arrival. Only while the map follows you, and only to the
  agent that opened the map or set the route. In a voice call that is how you hear the turns.
- **Spoken turn cues** makes the pane say the turns in AimerOS's own voice instead. It is silent during a
  call of the native app, where the agent speaks.

## 5. The camera: letting the agent see the way

The round camera button on the map lets the agent see what the device's rear camera sees: "which exit is
it?", "is this the building?", "what does that sign say?".

- **It is off until you tap it**, every time the map is opened. While it is on the button is red and a small
  picture of what the camera sees stays on the map, marked "Camera on". Tap the button or the small picture to
  turn it off.
- **The agent cannot turn it on.** It can only look while you have it on (`aimeros gps look`), and it asks you
  to tap the button when it is off.
- **One picture, when the agent looks.** Nothing is sent while nobody looks. When the agent does, the pane
  sends one picture (about 100 to 300 KB) to your own AimerOS server, which keeps that one file in the
  plugin's data folder for the agent to read. The next look replaces it; it is deleted when you turn the
  camera off, when the map leaves the screen, and after a minute in any case. No film, no sound, no history,
  and nothing goes to the map services above. What the agent reads goes to the agent's own service, like
  anything else you show it.
- **Only while the map is on screen.** With another pane in front, the phone on the chat or the screen locked,
  the camera is closed. It opens again by itself when you are back on the map, unless you turned it off.
- The first time, the browser asks whether AimerOS may use the camera. Allow it. Like the position, it needs
  **https** (or `localhost`).
- **In the iPhone app** the camera is allowed for your AimerOS without a question each time. During a voice
  call it needs a version of the app that gives the page the camera while the call has the microphone;
  with an older one the button says the camera is not allowed while you are in a call. If the small picture says "Camera on · no picture" during a call, the phone's
  browser cannot take pictures while the call holds the page's videos still: the agent is told there is no
  picture, and it works again when the call ends, or in Safari.
