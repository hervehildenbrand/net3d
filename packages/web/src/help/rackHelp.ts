import type { HelpTopic } from './helpModel'

/** Help topics for the rack view. Bold (`**…**`) must match an on-screen label exactly. */
export const RACK_HELP: HelpTopic[] = [
  {
    id: 'start',
    title: 'Start here',
    lines: [
      'This is one rack: a metal cabinet that holds network devices and servers.',
      'Each box is a device, drawn at its real height and position. The numbers on the posts count rack units (U), the standard slot height.',
      'The lines are cables between devices. Point at a device or a cable to see what it is; click a device to open its details.',
    ],
  },
  {
    id: 'in-out',
    title: 'Getting in and out',
    lines: [
      '**← site** (top left) takes you back to the room. Zooming far out does the same.',
      'The path at the top left shows the site and the rack you are in.',
      'Drag to turn around the rack, right-drag to slide, and use the wheel to zoom.',
      'The buttons **3/4**, **Front**, **Rear**, **Left** and **Right** jump to a fixed viewpoint. From the front or the rear, devices mounted on the other face fade out.',
    ],
  },
  {
    id: 'devices',
    title: 'Devices',
    lines: [
      'Each device carries a label with its name and its slot (for example "U12").',
      'Point at a device for a card: its name, slot, role, model and address.',
      { text: 'The card also shows live power, temperature, faults and traffic. A label marked "stale" means its live data is old.', needs: ['telemetry'] },
      { text: 'Red strips on the front of a device mean a hardware fault or a serious alarm. The thin bar under each device shows its busiest port: longer is busier.', needs: ['telemetry'] },
      'The upright strips at the back corners are the power distribution units (PDUs). Click one to open it.',
      'Click a device to open the device panel.',
    ],
  },
  {
    id: 'color-devices',
    title: 'Color devices by',
    lines: [
      '**Color devices by**, in the rack panel on the right, paints every device by one property:',
      '**Role**: what the device is for, with a list to highlight one role. **Capacity**: green boxes mark free slots.',
      '**Status**: green active, blue planned, red failed, grey offline, and more; chips hide or show each status.',
      '**Specs**: from blue (smallest) to red (largest) for the chosen figure. **Subnet**: one colour per address range.',
      'Some choices appear only when the inventory has that data.',
      { text: '**Live power**: blue to red by the power each device draws now.', needs: ['anyPower'] },
      { text: '**Thermal**: blue below 30 °C, then green, yellow, orange, and red from 75 °C. Grey means no sensor.', needs: ['telemetry'] },
    ],
  },
  {
    id: 'cables',
    title: 'Cables',
    lines: [
      'The colour chips choose what a cable\'s colour means: **medium** (fibre, copper or direct-attach) or **speed**.',
      { text: 'The **live** chip, used at first, colours cables by how busy they are.', needs: ['telemetry'] },
      { text: 'A thicker cable is busier. Red dashed is down, orange has errors, amber drops traffic.', needs: ['telemetry'] },
      'Amber dashed cables are management cables.',
      { text: 'Down links blink fast; links with errors pulse slowly.', needs: ['telemetry'] },
      'Point at a cable to light its whole path and see both ends and its speed. Click it to open the device at this end.',
      { text: 'The card also shows the cable\'s live rate.', needs: ['telemetry'] },
      'Badges on the left show cables to other racks; click one to go to that rack.',
      { text: 'Dashed cyan lines are links the devices report but the inventory does not record. Dotted cyan lines are server links read from the switch port descriptions.', needs: ['discovery'] },
    ],
  },
  {
    id: 'rack-panel',
    title: 'The rack panel',
    lines: [
      'The panel on the right sums up the rack: devices, slots used and power. **▸** folds it away. It hides while a device is open.',
      { text: 'A live line shows the traffic in and out, and how many links are down or erroring.', needs: ['telemetry'] },
      '**Cables** shows or hides the data cables. **Power** draws the power cords in the feed colours. **IPs** shows each device\'s address in 3D.',
      { text: 'The **Live Links** tab lists every link, with filters such as **Uplinks** (links that leave the rack) and **Busy ≥10%**. Point at a row to light up its cable.', needs: ['telemetry'] },
      'The **Devices** tab lists the devices from top to bottom; click one to open it.',
      { text: 'Small badges flag problems, such as **STALE** (old data) or **REBOOT** (restarted recently).', needs: ['telemetry'] },
    ],
  },
  {
    id: 'power',
    title: 'Power in the rack',
    lines: [
      'Most devices take power from two separate feeds, A and B, so one can fail without cutting power. With **Power** on, feed A is amber and feed B is blue.',
      { text: 'A power card in the rack panel shows the power drawn now, the split between A and B ("balanced" or a warning when uneven), the current on each PDU, and a history chart.', needs: ['anyPower'] },
    ],
  },
  {
    id: 'device-panel',
    title: 'The device panel',
    lines: [
      'Clicking a device opens its panel on the right. **← rack** goes back to the rack; **✕** closes it.',
      'The first section, named after your inventory system, is the inventory record: role, model, position, addresses, serial number.',
      { text: 'Live sections appear when there is data: **Active Alarms**, **Live Facts** (with recent restarts), **Live Hardware** (power supplies, fans, temperature), **CPU & Memory**, and the routing and fabric state.', needs: ['telemetry'] },
      'The **Hardware** and **Power** sections show what the inventory says, such as whether the device has two power feeds or one.',
    ],
  },
  {
    id: 'ports',
    title: 'Ports and light levels',
    lines: [
      '**Port allocation** lists each port: its speed, the optic (the small light module in fibre ports), the traffic, and what is at the other end. Point at a row to light up its cable.',
      { text: 'The **↯** button on a port row follows its cable (see "Following a cable").', needs: ['netbox'] },
      { text: '**Optics** shows the light each optic receives. Too little light causes errors: red is critical, amber is a warning.', needs: ['telemetry'] },
      { text: '**Interfaces** lists every port as up, down or disabled.', needs: ['discovery'] },
      { text: 'The chart icon on a row opens its traffic over 1 hour to 30 days. **Err/Disc** adds errors and discards (see Words).', needs: ['history'] },
    ],
  },
  {
    id: 'cable-trace',
    title: 'Following a cable',
    needs: ['netbox'],
    lines: [
      'Cables often pass through patch panels (rows of sockets that join cables) before they reach the far device.',
      'Click **↯** on a port row, or click a cable, to follow it. The traced cables turn amber and everything else fades.',
      'The **Cable trace** section draws the path: dots are ends, squares are patch panels. It counts the cables and panels, and warns when the path is incomplete.',
      'Click a device name in the path to go to it. **view in site** shows the path in the room. **clear** ends the trace.',
    ],
  },
  {
    id: 'lldp-audit',
    title: 'Inventory against reality',
    needs: ['discovery'],
    lines: [
      'The **LLDP audit** section compares the cables in the inventory with the neighbours the device actually sees on its ports (LLDP).',
      "✓ means they match. ⚠ means a cable is recorded but the neighbour is not seen. A warning with 'documented port' means the right device answers, but on another port than the inventory says. ＋ means a neighbour is seen but no cable is recorded.",
    ],
  },
]
