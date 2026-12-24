import type { HelpTopic } from './helpModel'

/** Help topics for the world map. Bold (`**…**`) must match an on-screen label exactly. */
export const MAP_HELP: HelpTopic[] = [
  {
    id: 'start',
    title: 'Start here',
    lines: [
      'The map shows every site as a dot. Blue dots are compute sites (datacenters with servers), orange dots are PoPs (points of presence, where the network meets other networks), grey dots are other sites.',
      'Each line joins two sites that have a network link between them.',
      { text: 'Line colours show how busy each link is right now, from blue (nearly idle) through yellow to red (close to full).', needs: ['telemetry'] },
      { text: 'A thick blinking red line is a link that is down. A pulsing orange line works but reports errors.', needs: ['telemetry'] },
      'The legend in the bottom-left corner names every colour and line style on the map.',
    ],
  },
  {
    id: 'moving',
    title: 'Moving around',
    lines: [
      'Drag to move the map. Use the mouse wheel, or double-click, to zoom in.',
      'Click a dot to open that site.',
      { text: 'Zooming far in on a site opens it too.', needs: ['physicalMap'] },
      { text: 'In the **Logical** view, zooming never opens a site: click it instead.', needs: ['telemetry', 'physicalMap'] },
      'Type in **find device…** (top centre) to jump to the rack that holds a device. Type in **find site…** (top right) to fly to a site by name or region.',
      'The **☰** button on the left opens the list of all sites, grouped by region. Click a name to open that site.',
    ],
  },
  {
    id: 'sites',
    title: 'Sites (the dots)',
    lines: [
      'Blue is a compute site, orange is a PoP, grey is any other site.',
      'Point at a dot to see its name, its type, its region, the building and address, and how many racks and devices it holds.',
      'Where two sites share one spot, clicking the dot lists them: pick one to open it.',
      { text: 'In the **Logical** view, a dashed ring marks a site with several routers. Zoom in closer and small squares replace the dot, one per router: dark navy for core routers, teal for edge routers. Point at a square to light up its links; click it to keep them lit. Sites in one group each have their name on the tag above it: click a name to open that site.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'links',
    title: 'Links (the lines)',
    lines: [
      'Each line is a link between two sites. A thicker line can carry more traffic: thin is 10 Gb/s, medium is 100 Gb/s, thick is 400 Gb/s.',
      { text: 'Each half of a line shows the traffic leaving the site at its end. Blue is nearly idle, yellow is moderate, red is close to full. Green means the link is up but its load is unknown. Dark grey means the data is old (stale).', needs: ['telemetry'] },
      { text: 'Small labels show the traffic rate in each direction; the arrowheads point the way the traffic flows.', needs: ['telemetry'] },
      { text: 'A dashed line means the routers at the two ends have stopped exchanging routes over part of that link.', needs: ['telemetry'] },
      { text: 'A thick blinking red line with a "⚠ DOWN" label is down. A pulsing orange line with a label reports errors. Click a label to select its link.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'one-link',
    title: 'Reading one link',
    lines: [
      'Point at a line: it gets thicker, the others fade, and a card lists each circuit on it: its id, provider, size and status, and the router ports when they are known.',
      { text: 'The card also shows the live rate each way and how reliable the link has been.', needs: ['telemetry'] },
      'Click a line to select it and open the link panel on the right. The router and port names then appear at both ends of the line.',
      'Hold **Shift** (or **Cmd** or **Ctrl**) and click more lines to compare several side by side. Click empty map to clear the selection.',
      { text: 'In the link panel, **Traffic History** charts past traffic over 1 hour to 30 days. **Err/Disc** adds errors and discards (data the device threw away, see Words).', needs: ['history'] },
    ],
  },
  {
    id: 'stacked',
    title: 'Links on top of each other',
    needs: ['physicalMap'],
    lines: [
      'Several links often share the same path, so their lines sit on top of each other.',
      'Rest the pointer for a moment where lines overlap. A list appears: "N links here", worst first.',
      { text: 'This works in the **Physical** view only.', needs: ['telemetry'] },
      'Point at a row to light up that link. Click a row to select it; **Shift**-click to add it to a comparison.',
      'You can also use **↑** **↓** and **Enter**. **Esc** closes the list. From 8 rows on, a filter box lets you type a site, circuit or provider.',
      'Click the stack itself to keep the list open. Moving or zooming the map closes it.',
    ],
  },
  {
    id: 'view-switch',
    title: 'Physical and Logical',
    needs: ['telemetry', 'physicalMap'],
    lines: [
      'The switch at the top left changes how the network is drawn.',
      'The map opens in **Physical** view, which draws each link along its real cable route where known.',
      '**Logical** draws how the routers see each other: one straight line per link, with routers shown as squares when you zoom in.',
      'The choice follows you into a site. There, **Logical** shows a wiring diagram instead of the 3D room.',
    ],
  },
  {
    id: 'layers',
    title: 'The view toolbar',
    needs: ['telemetry'],
    lines: [
      'Use **Links** at the top left to choose what the lines show. Your choice lasts until you reload or log out.',
      '**Traffic** is the default. It colours lines by how busy they are and shows the rates.',
      '**Plain** hides the colours and rate labels. Down and error alerts still show.',
      '**IS-IS metric**: every link has a cost, called its metric (IS-IS is a rule set routers use to find paths). Traffic takes the path with the lowest total cost. This view shows each link\'s cost.',
      '**Reliability** colours links by how much of the time they stayed up, from green (best) to red, over **24h**, **7d** or **30d**.',
      '**Layers** opens **Draw links**: tick or untick each kind of link. Only the kinds present in your network appear. It also shows how many kinds are hidden.',
    ],
  },
  {
    id: 'internet',
    title: 'Internet connections',
    needs: ['telemetry'],
    lines: [
      '**BGP external** under **Layers** shows links to other networks (BGP is how networks share reachable routes). It starts off.',
      'Ticked, each PoP fans out labels with the peer name, traffic, port and prefix counts. Amber dots mark partial downs; red dots mark all sessions down.',
      'Sub-ticks filter **Transit**, **Peering** and **Scrub** (attack cleaning). An orange **SCRUB** mark next to **Layers** means cleaning is active.',
      'The **External Traffic** panel replaces **Alarms** on the right, totalling live Transit and IX traffic, graphing top upstreams, and opening any upstream on click.',
      'Point at a label to light up the same network at other PoPs, or click it for details.',
    ],
  },
  {
    id: 'alarms',
    title: 'Alarms',
    needs: ['telemetry'],
    lines: [
      'The alarm list sits on the right. "✓ All clear" means nothing needs attention.',
      'Filter by **All**, **Down**, **Crit** (critical; the filter used at first), **Warn** (warning) or **Devices**. Under **Down**, smaller filters split outages by kind, and **Dashboard ⤢** opens a full page of down links and their history.',
      'Each card shows what is wrong, for how long, and how often it went up and down in the last 24 hours.',
      'Click a card, or **Zoom**, to fly to it. **Inspect** opens its details; **← Alarms** brings you back.',
      'The list hides while a link is selected, the trace tool is open, or **BGP external** is on.',
    ],
  },
  {
    id: 'status',
    title: 'Status',
    lines: [
      'The **Status** pill at the top right says whether the app\'s data sources are working: how many devices report live data, or which source is down.',
      { text: 'The **NetBox** and **Infrahub** buttons beside it choose which inventory the app shows.', needs: ['sourceSwitch'] },
      'Click it to open the status page. It lists each data source and its health, with tabs for device numbers and recent events. **↻ Refresh** reloads it now; **Auto 15s** reloads it every 15 seconds. **Esc** closes it.',
    ],
  },
  {
    id: 'signing-out',
    title: 'Signing out',
    needs: ['signIn'],
    lines: [
      'Your name and role are at the top left, with the time left in your session. It turns amber 10 minutes before the end and red 2 minutes before.',
      'Click **Logout** to end your session now.',
    ],
  },
]
