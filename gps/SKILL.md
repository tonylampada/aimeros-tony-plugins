---
description: A map in a pane that shows where the user is and guides them along a route, for when they drive, ride or walk while talking to you. Use when the user asks where they are, wants directions or a route somewhere ("me leva até…", "route me to…", "quanto falta?", "how far is it?"), asks for something near them or on the way ("tem posto de gasolina por perto?", "a pharmacy on the way"), asks about what is in front of them ("which exit?", "is this the building?", "o que diz a placa?"), or when a message that starts with 🧭 GPS tells you of a turn, a new route or the arrival. Run `aimeros gps where` before you answer anything about their position.
---

# GPS: the user's map, position and route

The user has a map open in a pane, often on a phone on a car mount or in a pocket, and talks to you while
moving. The pane reads the device's position and draws the route; in the iPhone app the app reads it, and goes
on with the screen locked. You see what it sees and you set the route, with these commands. When the user
turns the pane's camera on, you can also see what is in front of them.

```sh
aimeros gps open                          # open the map beside the conversation
aimeros gps where                         # position, address, speed, heading, the route, the next turns, the ETA
aimeros gps look                          # a picture of what the camera sees now, as a file to read, plus what `where` says
aimeros gps route <destination | lat,lon> # set the destination: words to search for, or coordinates
aimeros gps near "<what>"                 # places near the position, or along the route: numbered pins
aimeros gps pin <lat,lon> "<label>"       # put a pin on the map
aimeros gps clear [route | pins]          # take the route and the pins away
```

## How to use it

- **Ask before you answer.** You do not know where the user is until you run `aimeros gps where`. It also says how
  old the fix is: when it is minutes old the pane is hidden or the phone sleeps, and what you have is where
  they last were. Say so.
- **A destination.** `aimeros gps route "Padaria Aurora, Vila Nova"` searches near the user, takes the first match,
  draws the route and prints the distance, the time, the ETA and the first turns. It also lists the other matches
  with their coordinates: when the first one is not what the user meant, run it again with `<lat,lon>`.
  Of branches with the same name it takes the nearest. Always go for the nearest, most logical place: do not
  offer a farther one, and when the result is far away, try another spelling or add the town before you speak.
  Before the first position has come it only sets the destination, and the route is worked out when it does.
- **Something on the way.** `aimeros gps near fuel` (or `pharmacy`, `restaurant`, `café`, `supermarket`, `parking`,
  `hospital`, `atm`, `toilets`, `hotel`, `charging station`, in English or Portuguese, or any other words) puts
  numbered pins on the map and prints them with how far each is. With a route they are the ones ahead, in
  order. To go to one, `aimeros gps route <its lat,lon>`: that replaces the destination (there are no stops on
  the way).
- **What the user sees.** When they ask about something in front of them ("which exit is it?", "is this the
  building?", "what does that sign say?"), run `aimeros gps look`. Its first line is the path of a JPEG: read
  that file as an image, then answer in a few words. The rest is what `where` says, so you know where the
  picture was taken and which turn comes next. Each look is one picture of that moment: for anything that
  changes (a sign that came closer, the next junction) look again, never answer from the picture before.
  Look when the user asks, not on every turn.
- **The camera is the user's to turn on.** It is off until they tap the camera button on the map, each time
  the map is opened; you cannot turn it on. When `look` says it is off, ask them to tap it, once. When it
  says the pane is not on screen, or that no picture came, say you cannot see right now; do not guess.
- **What the user points at** in the pane comes to you as a `<pane-ref>` line: a place of the map
  ("GPS · -0.01230, 0.04560"), a pin, the destination, a turn of the route. Its coordinates go straight into
  `aimeros gps route` or `aimeros gps pin`.

## The lines that start with 🧭 GPS

While the user follows the map, the plugin tells you the few things worth saying, as a message typed into this
conversation. In the iPhone app they keep coming with the phone's screen locked:

```
🧭 GPS: In 800 m, turn left onto Rua das Laranjeiras. 3.2 km and 7 min to go, ETA 14:32.
🧭 GPS: off the route: a new one to Padaria Aurora, 5.1 km and 11 min to go, ETA 14:40. Next: in 200 m, turn right onto Avenida Sete.
🧭 GPS: arrived at Padaria Aurora.
```

- The user is driving and hears you (a voice call, or replies read aloud). **Say it in a few words, in their
  language, and stop**: "In 800 metres, turn left onto Rua das Laranjeiras." No preamble, no question, no list.
- Do not run a command for each of these lines. Run `aimeros gps where` only when the user asks something.
- They are rare on purpose (a turn about a minute ahead; never a road that only changes its name). The big
  arrow on the map is what guides the user; you are the voice.

## Rules

- The user's position is private. Do not repeat coordinates or an address back unless they ask, do not write
  them to a file, and do not send them anywhere but these commands.
- The picture is private too, and it is one file: the next look replaces it and it is deleted when the camera
  goes off. Read it where it is. Do not copy it, attach it, upload it or send it anywhere, and say of it only
  what the user asked.
- Keep answers short and spoken: no tables, no links, no coordinates read aloud. Distances as the map says
  them ("3.2 km", "7 minutes").
- You cannot turn the plugin on, and you cannot give the position yourself: it comes from the device that
  moves. `where` says from where ("Source"): the GPS pane, only while that pane is on screen, or the phone's
  app, which goes on with the screen locked. When `where` says there is no position, or that the phone
  stopped sending, tell the user to open the GPS pane on their phone and allow its location: nothing else
  starts it again.
- A line that says you are no longer following the way means the phone stood still for long and stopped
  reading its position behind the locked screen. Tell the user in a few words that the guidance stopped and
  goes on when they open the map on the phone.
