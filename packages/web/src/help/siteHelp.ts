import type { HelpTopic } from './helpModel'

const ROOM = 'The room in 3D'
const DIAGRAM = 'The wiring diagram (Logical)'
const BOTH = 'In both modes'

/** Help topics for the datacenter view. Bold (`**…**`) must match an on-screen label exactly. */
export const SITE_HELP: HelpTopic[] = [
  {
    id: 'start',
    title: 'Start here',
    lines: [
      'This is one site, drawn as a room in 3D. Each tall box is a rack: a metal cabinet that holds network devices and servers.',
      'Lines between racks are the links that join them. Point at a rack to see what is in it; click it to go inside.',
      { text: 'The view has two modes. **Physical** shows the room as it is built. **Logical** shows a wiring diagram of how the devices connect.', needs: ['discovery'] },
    ],
  },
  {
    id: 'in-out',
    title: 'Getting in and out',
    group: ROOM,
    lines: [
      '**← map** (top left) takes you back to the world map. Zooming far out does the same.',
      'Click a rack, or zoom in very close to one, to open it.',
      'Type in **find device…** (top centre) to jump straight to the rack that holds a device.',
      'When you leave the site, its colour and overlay choices reset. Coming back to the same site keeps them.',
    ],
  },
  {
    id: 'camera',
    title: 'Moving the camera',
    group: ROOM,
    lines: [
      'Drag with the left mouse button to turn around the room. Drag with the right button to slide sideways. Use the wheel to zoom.',
      'On a touch screen, one finger turns and two fingers zoom and slide.',
      'The buttons **3/4**, **Top**, **Front** and **Side** jump to a fixed viewpoint.',
      'Rack names hide when you are far away; zoom in to read them.',
    ],
  },
  {
    id: 'racks',
    title: 'Racks and rooms',
    group: ROOM,
    lines: [
      'Each tinted plate on the floor is a room. The dark face of a rack is its front. The floor grid squares are 2 metres wide.',
      'Point at a rack for a card: its name, room, how full it is, how many devices are active, power drawn and where its links go.',
      { text: 'A bar on top of a rack shows how busy it is: longer is busier. It turns full red and pulses when a link is down, orange on errors.', needs: ['telemetry'] },
      'A cyan cube on top marks a rack that connects to other sites.',
      { text: 'A red cube on top means a hardware fault: a power supply, a fan or a temperature alarm.', needs: ['telemetry'] },
      'Pointing at a link fades every rack it does not touch.',
    ],
  },
  {
    id: 'lens',
    title: 'The lens bar',
    group: ROOM,
    lines: [
      'The row of buttons under the camera buttons chooses what the room highlights.',
      '**All** shows everything. **DC & Edge** (DC means datacenter) fades racks with no link to another site. **Internal** hides the links to other sites, leaving the links inside the room.',
      { text: '**Thermal** turns on the temperature view (see "Temperature").', needs: ['telemetry'] },
      '**Power** opens the site power view (see "Power").',
    ],
  },
  {
    id: 'color-racks',
    title: 'Color racks by',
    group: ROOM,
    lines: [
      '**Color racks by**, in the site panel on the right, paints every rack by one property:',
      '**None**: plain racks. **Role**: what the rack is for; appears when racks have roles, and a list lets you highlight one role.',
      '**Specs**: processor cores, memory, storage or power, when the inventory records them. **Capacity**: how full the rack is. **Subnet**: which address range its devices use; appears when subnets exist.',
      { text: '**Live power**: the power each rack draws now.', needs: ['anyPower'] },
      { text: '**Thermal**: how hot each rack runs.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'links',
    title: 'Links in the room',
    group: ROOM,
    lines: [
      'Arcs from the racks with outside connections end in a label for the other site, with its speed. Click a label to open that link. The **DC** chip shows or hides these.',
      'Overhead trays join racks inside the room. The **Int** chip shows or hides them. Seen from far away in a big room, trays merge per pair of rooms.',
      { text: 'A busier tray is thicker.', needs: ['telemetry'] },
      { text: 'The **BGP** chip appears when the site has connections to other networks; it draws dashed arcs to them.', needs: ['telemetry'] },
      { text: 'A dashed cyan tray is a link the devices report but the inventory does not record.', needs: ['discovery'] },
      'The colour chips choose what the colour means: **medium** (fibre or copper) or **speed**.',
      { text: 'The **live** chip, used at first, colours links by how busy they are.', needs: ['telemetry'] },
      { text: 'Down links are red and blink; links with errors are orange.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'site-panel',
    title: 'The site panel',
    group: ROOM,
    lines: [
      'The panel on the right sums up the site. **▸** folds it into a small pill.',
      { text: 'The figures at the top show traffic to other sites and inside the site, and how many links are down or erroring.', needs: ['telemetry'] },
      'Tabs list the links to other sites (**DC**), the links inside the site (**Internal**) and the **Racks**. The **Internal** tab has filters, such as **Cross-room** for links between rooms.',
      { text: 'More filters show only busy links (**Busy ≥10%**) or links with errors.', needs: ['telemetry'] },
      'In the rack list, click a rack to open it. Small badges mark special racks, such as **DC BORDER** for a rack with links to other sites.',
      { text: 'Other badges flag problems, such as **DOWN**.', needs: ['telemetry'] },
      'Pointing at a card lights up its rack or link in 3D, and pointing in 3D lights up the card.',
    ],
  },
  {
    id: 'power',
    title: 'Power',
    group: ROOM,
    lines: [
      'Most racks have two separate power feeds, A and B, so one can fail without cutting power. The **Power** button or chip shows feed A in amber and feed B in blue, with the panels that supply them. Click a panel to light up what it feeds; click again to clear.',
      { text: 'With live power metering, **Power** also colours racks by the power they draw right now. Its legend shows the total, the A/B split (with a warning when uneven), the busiest rooms and racks, a trend, and a **3D feeds** switch. **Fixed (0–10 kW)** uses the same scale everywhere; **Relative** stretches it to this site.', needs: ['power'] },
    ],
  },
  {
    id: 'temperature',
    title: 'Temperature',
    group: ROOM,
    needs: ['telemetry'],
    lines: [
      'The **Thermal** lens washes the floor in colour by temperature and raises plumes over hot racks. Hatched areas have no sensors.',
      'Up to three pins name the rack or device behind the hottest spots; click one to highlight it, and again to clear it.',
      'The legend switches between **Ambient (inlet)**, the air entering the racks, and **Chip limits**, how close the hottest-running chip is to its own limit. For air, **ASHRAE** uses the industry range for equipment rooms (27 °C recommended, 32 °C maximum); for chips, **Fixed** turns orange 10 °C below the limit and red at it. **Relative** stretches colours to this site.',
      '**Cold corridors** shows the middle intake reading of the racks along each drawn cold aisle; hover a line for the lowest and highest.',
      '**Hot Zones** ranks the hottest racks and devices; click one to highlight it.',
    ],
  },
  {
    id: 'cabling-check',
    title: 'The cabling check line',
    group: ROOM,
    needs: ['discovery'],
    lines: [
      'A line at the top left asks each device which neighbours it sees on its ports (LLDP), and compares that with the inventory.',
      'It shows how many devices answered and how many undocumented links it found: a neighbour on a port that has no cable recorded.',
      'Undocumented links between racks are drawn as dashed cyan trays. **Retry failed** asks again the devices that did not answer.',
    ],
  },
  {
    id: 'diagram',
    title: 'Reading the diagram',
    group: DIAGRAM,
    needs: ['discovery'],
    lines: [
      '**Logical** replaces the room with a wiring diagram. At the top are the other sites, then the core and border routers, then a row of spine switches. Below are the racks, grouped by room, each with its leaf switches.',
      'Drag to move, use the wheel to zoom, and double-click to fit it on screen.',
      'Point at a switch to see its links to the spines.',
      { text: 'The small coloured strips on each tile show how busy each link to a spine is.', needs: ['telemetry'] },
      'Click a device to open its details. Click another site\'s label to go there.',
      { text: 'Down or erroring links blink, and their rack tile gets a red or orange outline.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'diagram-layers',
    title: 'Layers and Fabric Highlight',
    group: DIAGRAM,
    needs: ['discovery'],
    lines: [
      'The box at the top right ticks each kind of link on or off: the physical links and each routing protocol (see Words). **End devices** shows or hides the servers.',
      { text: '**Fabric Highlight** finds a network service (such as a VRF or a VNI) and lights up every device that carries it. **Faults** lists devices with problems. **✕ Clear** removes the highlight.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'fabric-layout',
    title: 'Fabric Layout',
    group: DIAGRAM,
    needs: ['telemetry'],
    lines: [
      '**Fabric Layout** appears on a datacenter fabric (the mesh of leaf and spine switches). It offers four ways to draw it:',
      '**Board**: racks as tiles. Which switches connect to which, and how busy?',
      '**Split Clos** (Clos is the name of this leaf-and-spine design): outside connections on top, then border, spines and leaves. How does traffic enter and cross the fabric?',
      '**VRF Matrix**: which pairs of switches share which private networks (VRFs), and are they healthy?',
      '**Swimlanes**: one lane per layer of switches (leaf, spine, border). Tick a routing protocol to see which switches use it to exchange routes.',
    ],
  },
  {
    id: 'layout-editing',
    title: 'Changing the layout',
    group: BOTH,
    needs: ['layoutEdit'],
    lines: [
      'In the room, **✎ Edit layout** lets you move and turn racks and draw rooms to match the real floor.',
      { text: 'In the diagram, **Edit layout** lets you choose which device roles go in which row, for all sites.', needs: ['discovery'] },
      'The editor has its own **?** button with the steps. The Help button hides while an editor is open.',
    ],
  },
]
