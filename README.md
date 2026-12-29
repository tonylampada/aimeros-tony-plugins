# aimeros-tony-plugins

My own plugins for [AimerOS](https://github.com/tonylampada/aimeros).

- **chess**: a board in a pane, to play against the agent.
- **gps**: a map that shows where I am and guides me along a route.
- **radar**: a round map of what must not drop.

## Install

AimerOS reads the plugins in `~/.aimeros/plugins`:

```
git clone https://github.com/tonylampada/aimeros-tony-plugins ~/.aimeros/plugins
```

Then turn on the ones you want in Settings → Plugins.

No data lives here. Each plugin keeps its files in AimerOS's state folder or in the space's own folder.
