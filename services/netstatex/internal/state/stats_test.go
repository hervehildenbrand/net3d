package state

import (
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
)

func TestStore_StatsRollup_aggregatesInterfacesLAGsAndOptics(t *testing.T) {
	base := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	tPrev0 := base.Add(-10 * time.Second)
	tPrev1 := base.Add(-9 * time.Second)
	t0 := base
	t1 := base.Add(time.Second)

	portMap := map[string]string{
		"FPC0:PIC0:PORT1:Xcvr0": "0/0/1",
		"FPC0:PIC0:PORT2:Xcvr0": "0/0/2",
		"FPC0:PIC0:PORT3:Xcvr0": "0/0/3",
	}

	st := New(Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, nil)
	st.AddDevice(Device{
		Name:                  "junos-01",
		Platform:              "juniper-junos",
		PerInterfaceStaleness: true,
		Domains:               semantic.AllDomains(),
		Capacity: func(speed string) (uint64, bool) {
			switch speed {
			case "SPEED_100GB":
				return 100_000_000_000, true
			case "SPEED_400GB":
				return 400_000_000_000, true
			default:
				return 0, false
			}
		},
		TransceiverPort: func(comp string) (string, bool) {
			p, ok := portMap[comp]
			return p, ok
		},
	})

	// Stale interface sampled at t0-10s / t0-9s; newer samples on et-0/0/1..2 keep domain live.
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.OperStatus, Str: "UP", DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.PortSpeed, Str: "SPEED_400GB", DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxOctets, Uint: 100, DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxErrors, Uint: 5, DeviceTS: tPrev0, RecvTS: tPrev0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.TxDiscards, Uint: 6, DeviceTS: tPrev0, RecvTS: tPrev0},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxOctets, Uint: 200, DeviceTS: tPrev1, RecvTS: tPrev1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.RxErrors, Uint: 5, DeviceTS: tPrev1, RecvTS: tPrev1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/3", Field: semantic.TxDiscards, Uint: 6, DeviceTS: tPrev1, RecvTS: tPrev1},
	})

	// Live UP interface (et-0/0/1, member of healthy ae0), live DOWN interface (et-0/0/2, member of degraded ae1), and 2 LAGs.
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.LagType, Str: "LACP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.AdminStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae0", Field: semantic.LagSpeed, Uint: 100_000, DeviceTS: t0, RecvTS: t0},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.LagType, Str: "LACP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.AdminStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "ae1", Field: semantic.LagSpeed, Uint: 100_000, DeviceTS: t0, RecvTS: t0},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.PortSpeed, Str: "SPEED_100GB", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.AggregateID, Str: "ae0", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 500, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxPkts, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxPkts, Uint: 5, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxFCSErrors, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxErrors, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxErrors, Uint: 4, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxDiscards, Uint: 20, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxDiscards, Uint: 8, DeviceTS: t0, RecvTS: t0},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.PortSpeed, Str: "SPEED_100GB", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.AggregateID, Str: "ae1", DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxOctets, Uint: 100, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxOctets, Uint: 50, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxPkts, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxPkts, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxFCSErrors, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxErrors, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxErrors, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxDiscards, Uint: 3, DeviceTS: t0, RecvTS: t0},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxDiscards, Uint: 4, DeviceTS: t0, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxOctets, Uint: 2000, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxOctets, Uint: 1000, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxPkts, Uint: 30, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxPkts, Uint: 15, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxFCSErrors, Uint: 3, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxErrors, Uint: 12, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxErrors, Uint: 5, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.RxDiscards, Uint: 22, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/1", Field: semantic.TxDiscards, Uint: 9, DeviceTS: t1, RecvTS: t1},

		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxOctets, Uint: 200, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxOctets, Uint: 150, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxPkts, Uint: 6, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxPkts, Uint: 3, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxFCSErrors, Uint: 0, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxErrors, Uint: 1, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxErrors, Uint: 2, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.RxDiscards, Uint: 3, DeviceTS: t1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainInterface, Interface: "et-0/0/2", Field: semantic.TxDiscards, Uint: 4, DeviceTS: t1, RecvTS: t1},
	})
	st.Tick(t1)

	// Optics: 2 present (et-0/0/1 with opticDOM overlay, et-0/0/2 direct) + 1 hidden (Present=false).
	st.Apply([]semantic.Observation{
		// Optic 1 component leaves
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticTemperatureC, Float: 35.0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 7, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxLOS, Bool: false, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticRxLowAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticTxHighWarn, Bool: false, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT1:Xcvr0", Field: semantic.OpticTxFault, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1}},
		// Junos opticDOM overlay on et-0/0/1
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTemperatureC, Float: 42.5, RecvTS: t1, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLOS, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0, ByInterface: true}},      // component false wins
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTxHighWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0, ByInterface: true}}, // overlay overrides false
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLOS, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1, ByInterface: true}},      // fills nil RxLOS
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxHighAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLowWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 1, ByInterface: true}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTxLowAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 2, ByInterface: true}}, // overlay-only lane
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTxLowWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 2, ByInterface: true}},

		// Optic 2
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticTemperatureC, Float: 39.0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT2:Xcvr0", Field: semantic.OpticRxHighWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},

		// Optic 3 hidden (Present=false) — must be excluded from all counts and max temp
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticFormFactor, Str: "QSFP-DD", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticTemperatureC, Float: 99.0, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticFECUncorrectableBlocks, Uint: 99, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticRxLOS, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticTxFault, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticRxLowAlarm, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
		{Device: "junos-01", Domain: semantic.DomainOptics, Interface: "FPC0:PIC0:PORT3:Xcvr0", Field: semantic.OpticTxHighWarn, Bool: true, RecvTS: t1, Extra: &semantic.Scope{Channel: 0}},
	})

	// Remaining entity domains:
	// LLDP: 2 present + 1 removed
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/1", NeighborKey: "n1", Field: semantic.LLDPChassisID, Str: "00:00:00:00:00:01", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/1", NeighborKey: "n1", Field: semantic.LLDPPortID, Str: "Ethernet1", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/2", NeighborKey: "n2", Field: semantic.LLDPChassisID, Str: "00:00:00:00:00:02", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/2", NeighborKey: "n2", Field: semantic.LLDPPortID, Str: "Ethernet2", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/3", NeighborKey: "n3", Field: semantic.LLDPChassisID, Str: "00:00:00:00:00:03", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/3", NeighborKey: "n3", Field: semantic.LLDPPortID, Str: "Ethernet3", RecvTS: t1},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainLLDP, Interface: "et-0/0/3", NeighborKey: "n3", Delete: true, RecvTS: t1},
	})

	// IS-IS: 1 visible + 1 removed + 1 hidden
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainISIS, Interface: "et-0/0/1", NeighborKey: "0000.0000.0002", Field: semantic.ISISAdjState, Str: "UP", RecvTS: t1, Extra: &semantic.Scope{Level: 2}},
		{Device: "junos-01", Domain: semantic.DomainISIS, Interface: "et-0/0/2", NeighborKey: "0000.0000.0003", Field: semantic.ISISAdjState, Str: "UP", RecvTS: t1, Extra: &semantic.Scope{Level: 2}},
		{Device: "junos-01", Domain: semantic.DomainISIS, Interface: "et-0/0/3", NeighborKey: "0000.0000.0004", Field: semantic.ISISAdjType, Str: "L2", RecvTS: t1, Extra: &semantic.Scope{Level: 2}},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainISIS, Interface: "et-0/0/2", NeighborKey: "0000.0000.0003", Delete: true, RecvTS: t1, Extra: &semantic.Scope{Level: 2}},
	})

	// LSDB: 2 LSPs committed
	st.SetStream("junos-01", semantic.DomainLSDB, gnmi.StreamConnected, nil, t0)
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainLSDB, Field: semantic.LSDBSequence, Uint: 1, RecvTS: t1, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0001.00-00", Channel: -1}},
		{Device: "junos-01", Domain: semantic.DomainLSDB, Field: semantic.LSDBSequence, Uint: 1, RecvTS: t1, Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0002.00-00", Channel: -1}},
	})
	st.SetStream("junos-01", semantic.DomainLSDB, gnmi.StreamSynced, nil, t1)

	// BGP: 3 neighbors
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainBGP, NeighborKey: "10.0.0.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "default"}},
		{Device: "junos-01", Domain: semantic.DomainBGP, NeighborKey: "10.0.0.2", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "default"}},
		{Device: "junos-01", Domain: semantic.DomainBGP, NeighborKey: "10.0.0.3", Field: semantic.BGPSessionState, Str: "ACTIVE", RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "vrf-a"}},
	})

	// BFD: 2 visible + 1 removed
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainBFD, Interface: "et-0/0/1", NeighborKey: "1", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainBFD, Interface: "et-0/0/2", NeighborKey: "2", Field: semantic.BFDSessionState, Str: "DOWN", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainBFD, Interface: "et-0/0/3", NeighborKey: "3", Field: semantic.BFDSessionState, Str: "UP", RecvTS: t1},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainBFD, Interface: "et-0/0/3", NeighborKey: "3", Delete: true, RecvTS: t1},
	})

	// OSPF: 1 visible + 1 removed
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainOSPF, Interface: "et-0/0/1", NeighborKey: "1.1.1.1", Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "default", Area: "0.0.0.0"}},
		{Device: "junos-01", Domain: semantic.DomainOSPF, Interface: "et-0/0/2", NeighborKey: "2.2.2.2", Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "default", Area: "0.0.0.0"}},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainOSPF, Interface: "et-0/0/2", NeighborKey: "2.2.2.2", Delete: true, RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "default", Area: "0.0.0.0"}},
	})

	// Hardware: 2 components
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainHardware, Interface: "PSU0", Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainHardware, Interface: "FAN0", Field: semantic.CompType, Str: "FAN", RecvTS: t1},
	})

	// Alarms: 2 active + 1 cleared
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainAlarms, NeighborKey: "ALM-1", Field: semantic.AlarmSeverity, Str: "CRITICAL", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainAlarms, NeighborKey: "ALM-2", Field: semantic.AlarmSeverity, Str: "MAJOR", RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainAlarms, NeighborKey: "ALM-3", Field: semantic.AlarmSeverity, Str: "WARNING", RecvTS: t1},
	})
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainAlarms, NeighborKey: "ALM-3", Delete: true, RecvTS: t1},
	})

	// NTP: 2 servers
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainNTP, NeighborKey: "192.0.2.1", Field: semantic.NTPStratum, Uint: 2, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainNTP, NeighborKey: "192.0.2.2", Field: semantic.NTPStratum, Uint: 3, RecvTS: t1},
	})

	// QoS: 3 queues
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainQoS, Interface: "et-0/0/1", NeighborKey: "q0", Field: semantic.QoSQueueTransmitPkts, Uint: 100, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainQoS, Interface: "et-0/0/1", NeighborKey: "q1", Field: semantic.QoSQueueTransmitPkts, Uint: 200, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainQoS, Interface: "et-0/0/2", NeighborKey: "q0", Field: semantic.QoSQueueDroppedPkts, Uint: 5, RecvTS: t1},
	})

	// Pipeline: 1 component with 2 drops + 1 error + 1 resource = 4 entries
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainPipeline, Interface: "FPC0", NeighborKey: "drop-1", Field: semantic.PipelineDropCounter, Uint: 10, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainPipeline, Interface: "FPC0", NeighborKey: "drop-2", Field: semantic.PipelineDropCounter, Uint: 20, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainPipeline, Interface: "FPC0", NeighborKey: "err-1", Field: semantic.PipelineErrorCounter, Uint: 1, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainPipeline, Interface: "FPC0", NeighborKey: "lpm", Field: semantic.PipelineResourceUsed, Uint: 500, RecvTS: t1},
	})

	// Forwarding: 2 VRFs
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainForwarding, Interface: "default", Field: semantic.FwdIPv4UnicastEntries, Uint: 1000, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainForwarding, Interface: "vrf-a", Field: semantic.FwdIPv4UnicastEntries, Uint: 200, RecvTS: t1},
	})

	// EVPN: 2 EVIs
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainEVPN, Interface: "evi-100", Field: semantic.EVPNVNI, Uint: 10100, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainEVPN, Interface: "evi-200", Field: semantic.EVPNVNI, Uint: 10200, RecvTS: t1},
	})

	// VXLAN: 1 tunnel with 2 L2 VNIs + 1 L3 VNI = 3 distinct VNIs
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIVlan, Uint: 10100, RecvTS: t1, Extra: &semantic.Scope{Key: "100"}},
		{Device: "junos-01", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIVlan, Uint: 10200, RecvTS: t1, Extra: &semantic.Scope{Key: "200"}},
		{Device: "junos-01", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIVrf, Uint: 50001, RecvTS: t1, Extra: &semantic.Scope{NetworkInstance: "vrf-a"}},
	})

	// Resources: CPU + memory on junos-01 -> counts as 1 reporting device
	st.Apply([]semantic.Observation{
		{Device: "junos-01", Domain: semantic.DomainResources, NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 14.5, RecvTS: t1},
		{Device: "junos-01", Domain: semantic.DomainResources, Field: semantic.MemPhysical, Uint: 8_000_000_000, RecvTS: t1},
	})

	got := st.StatsRollup()

	if len(got.ByDevice) != 1 {
		t.Fatalf("len(ByDevice) = %d, want 1", len(got.ByDevice))
	}
	d, ok := got.ByDevice["junos-01"]
	if !ok {
		t.Fatal("missing junos-01 in ByDevice")
	}

	if d.IfTotal != 5 {
		t.Errorf("IfTotal = %d, want 5", d.IfTotal)
	}
	if d.IfOperUp != 3 {
		t.Errorf("IfOperUp = %d, want 3", d.IfOperUp)
	}
	if d.IfStale != 1 {
		t.Errorf("IfStale = %d, want 1", d.IfStale)
	}
	if d.RxBps != 8800 {
		t.Errorf("RxBps = %v, want 8800", d.RxBps)
	}
	if d.TxBps != 4800 {
		t.Errorf("TxBps = %v, want 4800", d.TxBps)
	}
	if d.CapacityBps != 800_000_000_000 {
		t.Errorf("CapacityBps = %d, want 800000000000", d.CapacityBps)
	}
	if d.RxPps != 24 {
		t.Errorf("RxPps = %v, want 24", d.RxPps)
	}
	if d.TxPps != 12 {
		t.Errorf("TxPps = %v, want 12", d.TxPps)
	}
	if d.LagTotal != 2 {
		t.Errorf("LagTotal = %d, want 2", d.LagTotal)
	}
	if d.LagDegraded != 1 {
		t.Errorf("LagDegraded = %d, want 1", d.LagDegraded)
	}
	if d.FCSActivePorts != 1 {
		t.Errorf("FCSActivePorts = %d, want 1", d.FCSActivePorts)
	}
	// Errors: et-0/0/1 (12+5=17) + et-0/0/2 (1+2=3) + et-0/0/3 (5+0=5) = 25
	if d.ErrorSum != 25 {
		t.Errorf("ErrorSum = %d, want 25", d.ErrorSum)
	}
	// Discards: et-0/0/1 (22+9=31) + et-0/0/2 (3+4=7) + et-0/0/3 (0+6=6) = 44
	if d.DiscardSum != 44 {
		t.Errorf("DiscardSum = %d, want 44", d.DiscardSum)
	}
	if d.OpticsPresent != 2 {
		t.Errorf("OpticsPresent = %d, want 2", d.OpticsPresent)
	}
	if d.OpticsRxLOS != 1 {
		t.Errorf("OpticsRxLOS = %d, want 1", d.OpticsRxLOS)
	}
	if d.OpticsTxFault != 1 {
		t.Errorf("OpticsTxFault = %d, want 1", d.OpticsTxFault)
	}
	if d.OpticsDOMAlarms != 3 {
		t.Errorf("OpticsDOMAlarms = %d, want 3", d.OpticsDOMAlarms)
	}
	if d.OpticsDOMWarnings != 4 {
		t.Errorf("OpticsDOMWarnings = %d, want 4", d.OpticsDOMWarnings)
	}
	if d.OpticsMaxTempC == nil || *d.OpticsMaxTempC != 42.5 {
		t.Errorf("OpticsMaxTempC = %v, want 42.5", d.OpticsMaxTempC)
	}
	if d.OpticsFECUncorrectable != 1 {
		t.Errorf("OpticsFECUncorrectable = %d, want 1", d.OpticsFECUncorrectable)
	}

	wantCounts := map[semantic.Domain]int{
		semantic.DomainInterface:  5,
		semantic.DomainLLDP:       2,
		semantic.DomainOptics:     2,
		semantic.DomainISIS:       1,
		semantic.DomainLSDB:       2,
		semantic.DomainBGP:        3,
		semantic.DomainBFD:        2,
		semantic.DomainOSPF:       1,
		semantic.DomainHardware:   2,
		semantic.DomainAlarms:     2,
		semantic.DomainResources:  1,
		semantic.DomainNTP:        2,
		semantic.DomainQoS:        3,
		semantic.DomainPipeline:   4,
		semantic.DomainForwarding: 2,
		semantic.DomainEVPN:       2,
		semantic.DomainVXLAN:      3,
	}
	if len(got.EntityCounts) != len(wantCounts) {
		t.Errorf("len(EntityCounts) = %d, want %d (got=%v)", len(got.EntityCounts), len(wantCounts), got.EntityCounts)
	}
	wantTotal := 0
	for dom, want := range wantCounts {
		wantTotal += want
		if got.EntityCounts[dom] != want {
			t.Errorf("EntityCounts[%s] = %d, want %d", dom, got.EntityCounts[dom], want)
		}
	}
	if got.TotalEntities != wantTotal {
		t.Errorf("TotalEntities = %d, want %d", got.TotalEntities, wantTotal)
	}
}

func TestStore_StatsRollup_emptyAndRemovedDevices_omittedCleanly(t *testing.T) {
	now := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	var nilStore *Store
	nilRollup := nilStore.StatsRollup()
	if nilRollup.ByDevice == nil || nilRollup.EntityCounts == nil || len(nilRollup.ByDevice) != 0 || len(nilRollup.EntityCounts) != 0 || nilRollup.TotalEntities != 0 {
		t.Fatalf("nil store rollup = %+v, want empty maps and TotalEntities=0", nilRollup)
	}

	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)

	empty := st.StatsRollup()
	if empty.ByDevice == nil {
		t.Fatal("empty store ByDevice must be initialized non-nil map")
	}
	if empty.EntityCounts == nil {
		t.Fatal("empty store EntityCounts must be initialized non-nil map")
	}
	if len(empty.ByDevice) != 0 || len(empty.EntityCounts) != 0 || empty.TotalEntities != 0 {
		t.Fatalf("empty store rollup = %+v, want empty maps and TotalEntities=0", empty)
	}

	// Register dev-removed, populate, then remove.
	st.AddDevice(Device{Name: "dev-removed", Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics, semantic.DomainBGP}})
	st.Apply([]semantic.Observation{
		{Device: "dev-removed", Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", RecvTS: now},
		{Device: "dev-removed", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: now},
		{Device: "dev-removed", Domain: semantic.DomainBGP, NeighborKey: "10.0.0.1", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "default"}},
	})
	st.RemoveDevice("dev-removed", now.Add(time.Second))

	// Register empty device + empty-resources device + hidden-optic-only device + BGP-only device.
	st.AddDevice(Device{Name: "dev-empty"})
	st.AddDevice(Device{Name: "dev-empty-resources", Domains: []semantic.Domain{semantic.DomainResources}})
	st.AddDevice(Device{Name: "dev-hidden-optic", Domains: []semantic.Domain{semantic.DomainOptics}})
	st.Apply([]semantic.Observation{
		{Device: "dev-hidden-optic", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticFormFactor, Str: "QSFP28", RecvTS: now},
	})
	st.AddDevice(Device{Name: "dev-bgp-only", Domains: []semantic.Domain{semantic.DomainBGP}})
	st.Apply([]semantic.Observation{
		{Device: "dev-bgp-only", Domain: semantic.DomainBGP, NeighborKey: "10.0.0.2", Field: semantic.BGPSessionState, Str: "ESTABLISHED", RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "default"}},
	})

	got := st.StatsRollup()
	if len(got.ByDevice) != 0 {
		t.Errorf("ByDevice = %+v, want empty when only removed/empty/hidden-optic/bgp-only devices exist", got.ByDevice)
	}
	if _, ok := got.ByDevice["dev-removed"]; ok {
		t.Error("removed device appeared in ByDevice")
	}
	if _, ok := got.EntityCounts[semantic.DomainResources]; ok {
		t.Errorf("empty resources inserted zero-count key in EntityCounts: %v", got.EntityCounts)
	}
	if len(got.EntityCounts) != 1 || got.EntityCounts[semantic.DomainBGP] != 1 {
		t.Errorf("EntityCounts = %v, want only bgp=1", got.EntityCounts)
	}
	if got.TotalEntities != 1 {
		t.Errorf("TotalEntities = %d, want 1", got.TotalEntities)
	}
}

func TestStore_StatsRollup_resourcesEntityCount_matchesAllResourcesIncludingControllerCardFallback(t *testing.T) {
	now := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)

	// Junos MX with only CONTROLLER_CARD hardware memory (no DomainResources obs).
	st.AddDevice(Device{Name: "mx-re", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainResources, semantic.DomainHardware}})
	// Junos MX with only LINECARD hardware memory (must not count as resources).
	st.AddDevice(Device{Name: "mx-linecard", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainResources, semantic.DomainHardware}})
	// Junos MX with CONTROLLER_CARD memory but DomainResources disabled (must not count).
	st.AddDevice(Device{Name: "mx-no-res", Platform: "juniper-junos", Domains: []semantic.Domain{semantic.DomainHardware}})
	// EOS with normal CPU core telemetry.
	st.AddDevice(Device{Name: "eos-cpu", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainResources}})
	// Empty resources store (must not count).
	st.AddDevice(Device{Name: "eos-empty", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainResources}})

	st.Apply([]semantic.Observation{
		{Device: "mx-re", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: now},
		{Device: "mx-re", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: now},
		{Device: "mx-re", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompMemoryAvailable, Uint: 17_179_869_184, RecvTS: now},
		{Device: "mx-re", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompMemoryUtilized, Uint: 3_435_973_836, RecvTS: now},

		{Device: "mx-linecard", Domain: semantic.DomainHardware, Interface: "FPC0", Field: semantic.CompType, Str: "LINECARD", RecvTS: now},
		{Device: "mx-linecard", Domain: semantic.DomainHardware, Interface: "FPC0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: now},
		{Device: "mx-linecard", Domain: semantic.DomainHardware, Interface: "FPC0", Field: semantic.CompMemoryAvailable, Uint: 3_321_888_768, RecvTS: now},
		{Device: "mx-linecard", Domain: semantic.DomainHardware, Interface: "FPC0", Field: semantic.CompMemoryUtilized, Uint: 630_194_176, RecvTS: now},

		{Device: "mx-no-res", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompType, Str: "CONTROLLER_CARD", RecvTS: now},
		{Device: "mx-no-res", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: now},
		{Device: "mx-no-res", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompMemoryAvailable, Uint: 17_179_869_184, RecvTS: now},
		{Device: "mx-no-res", Domain: semantic.DomainHardware, Interface: "Routing Engine0", Field: semantic.CompMemoryUtilized, Uint: 3_435_973_836, RecvTS: now},

		{Device: "eos-cpu", Domain: semantic.DomainResources, NeighborKey: "0", Field: semantic.CPUTotalInstant, Float: 22.0, RecvTS: now},
	})

	got := st.StatsRollup()
	wantResources := len(st.AllResources())
	if wantResources != 2 {
		t.Fatalf("len(AllResources()) = %d, want 2", wantResources)
	}
	if got.EntityCounts[semantic.DomainResources] != wantResources {
		t.Errorf("EntityCounts[resources] = %d, want %d (matching AllResources)", got.EntityCounts[semantic.DomainResources], wantResources)
	}

	// Deleting eos-cpu's sole core leaves only mx-re reporting resources.
	st.Apply([]semantic.Observation{
		{Device: "eos-cpu", Domain: semantic.DomainResources, NeighborKey: "0", Delete: true, RecvTS: now.Add(time.Second)},
	})
	gotAfter := st.StatsRollup()
	if gotAfter.EntityCounts[semantic.DomainResources] != 1 {
		t.Errorf("EntityCounts[resources] after delete = %d, want 1", gotAfter.EntityCounts[semantic.DomainResources])
	}
}

func TestStore_StatsRollup_noOpticsTempAndZeroTempAndConcurrentReads(t *testing.T) {
	now := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	st.AddDevice(Device{Name: "no-temp", Domains: []semantic.Domain{semantic.DomainOptics}})
	st.AddDevice(Device{Name: "zero-temp", Domains: []semantic.Domain{semantic.DomainOptics}})
	st.AddDevice(Device{Name: "node-ntp", Domains: []semantic.Domain{semantic.DomainNTP}})

	st.Apply([]semantic.Observation{
		{Device: "no-temp", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: now},
		{Device: "zero-temp", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: now},
		{Device: "zero-temp", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticTemperatureC, Float: 0.0, RecvTS: now},
		{Device: "zero-temp", Domain: semantic.DomainOptics, Interface: "Ethernet2", Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: now},
		{Device: "zero-temp", Domain: semantic.DomainOptics, Interface: "Ethernet2", Field: semantic.OpticTemperatureC, Float: -5.0, RecvTS: now},
		// IOS-XR node-scoped NTP peers (active RP node preferred over linecard)
		{Device: "node-ntp", Domain: semantic.DomainNTP, Field: semantic.NTPEnabled, Bool: true, RecvTS: now, Extra: &semantic.Scope{Key: "0/RP0/CPU0"}},
		{Device: "node-ntp", Domain: semantic.DomainNTP, NeighborKey: "192.0.2.10", Field: semantic.NTPStratum, Uint: 2, RecvTS: now, Extra: &semantic.Scope{Key: "0/RP0/CPU0"}},
		{Device: "node-ntp", Domain: semantic.DomainNTP, NeighborKey: "192.0.2.11", Field: semantic.NTPStratum, Uint: 2, RecvTS: now, Extra: &semantic.Scope{Key: "0/RP0/CPU0"}},
		{Device: "node-ntp", Domain: semantic.DomainNTP, Field: semantic.NTPEnabled, Bool: false, RecvTS: now, Extra: &semantic.Scope{Key: "0/0/CPU0"}},
		{Device: "node-ntp", Domain: semantic.DomainNTP, NeighborKey: "192.0.2.99", Field: semantic.NTPStratum, Uint: 3, RecvTS: now, Extra: &semantic.Scope{Key: "0/0/CPU0"}},
	})

	got := st.StatsRollup()
	if got.ByDevice["no-temp"].OpticsMaxTempC != nil {
		t.Errorf("no-temp OpticsMaxTempC = %v, want nil", got.ByDevice["no-temp"].OpticsMaxTempC)
	}
	if z := got.ByDevice["zero-temp"].OpticsMaxTempC; z == nil || *z != 0.0 {
		t.Errorf("zero-temp OpticsMaxTempC = %v, want 0.0", z)
	}
	if got.EntityCounts[semantic.DomainNTP] != 2 {
		t.Errorf("EntityCounts[ntp] = %d, want 2 (active RP node peers)", got.EntityCounts[semantic.DomainNTP])
	}

	// Concurrent Apply + StatsRollup under -race
	var wg sync.WaitGroup
	wg.Go(func() {
		for i := range 100 {
			ts := now.Add(time.Duration(i+1) * time.Second)
			st.Apply([]semantic.Observation{
				{Device: "zero-temp", Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticTemperatureC, Float: float64(30 + i%10), RecvTS: ts},
			})
		}
	})
	wg.Go(func() {
		for range 100 {
			r := st.StatsRollup()
			if r.ByDevice["zero-temp"].OpticsPresent != 2 {
				t.Errorf("concurrent OpticsPresent = %d, want 2", r.ByDevice["zero-temp"].OpticsPresent)
				return
			}
		}
	})
	wg.Wait()
}

func TestStore_StatsRollup_eosForwardingAndVXLANEdgeCases(t *testing.T) {
	now := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	st.AddDevice(Device{Name: "eos-fwd", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainForwarding}})
	st.AddDevice(Device{Name: "vxlan-empty-vni", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainVXLAN}})
	st.AddDevice(Device{Name: "vxlan-extras-1", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainVXLAN}})
	st.AddDevice(Device{Name: "vxlan-extras-2", Platform: "arista-eos", Domains: []semantic.Domain{semantic.DomainVXLAN}})

	st.Apply([]semantic.Observation{
		// DEFAULT instance + EOS summary 0 ("default" -> folds into DEFAULT) + EOS summary 1 ("vrf-blue") + unmapped summary 99 (skipped)
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "DEFAULT", Field: semantic.FwdAFTStateSynced, Bool: true, RecvTS: now},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "Ethernet1", Field: semantic.FwdIntfVRFName, Str: "vrf-blue", RecvTS: now},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "Ethernet1", Field: semantic.FwdIntfVRFID, Uint: 1, RecvTS: now},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "Ethernet2", Field: semantic.FwdIntfVRFName, Str: "vrf-blue", RecvTS: now},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "Ethernet2", Field: semantic.FwdIntfVRFID, Uint: 2, RecvTS: now},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "0", Field: semantic.FwdEOSRouteBucket, Uint: 100, RecvTS: now, Extra: &semantic.Scope{AFI: "ipv4", Key: "connected|1"}},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "1", Field: semantic.FwdEOSRouteBucket, Uint: 50, RecvTS: now, Extra: &semantic.Scope{AFI: "ipv4", Key: "bgp|1"}},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "2", Field: semantic.FwdEOSRouteBucket, Uint: 25, RecvTS: now, Extra: &semantic.Scope{AFI: "ipv4", Key: "bgp|2"}},
		{Device: "eos-fwd", Domain: semantic.DomainForwarding, Interface: "99", Field: semantic.FwdEOSRouteBucket, Uint: 10, RecvTS: now, Extra: &semantic.Scope{AFI: "ipv4", Key: "bgp|99"}},

		// VXLAN tunnel with zero VNIs (totalCap == 0)
		{Device: "vxlan-empty-vni", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP", RecvTS: now},
		// Two VXLAN devices with VNIs & vniExtras so scratch map reuse (clear) is exercised
		{Device: "vxlan-extras-1", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIVlan, Uint: 10100, RecvTS: now, Extra: &semantic.Scope{Key: "100"}},
		{Device: "vxlan-extras-1", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIOperState, Str: "UP", RecvTS: now, Extra: &semantic.Scope{Key: "10100"}},
		{Device: "vxlan-extras-1", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIOperState, Str: "DOWN", RecvTS: now, Extra: &semantic.Scope{Key: "10200"}},
		{Device: "vxlan-extras-2", Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANVNIVrf, Uint: 50001, RecvTS: now, Extra: &semantic.Scope{NetworkInstance: "vrf-a"}},
	})

	fwd, _ := st.Forwarding("eos-fwd")
	vx1, _ := st.VXLAN("vxlan-extras-1")
	vx2, _ := st.VXLAN("vxlan-extras-2")
	got := st.StatsRollup()

	if got.EntityCounts[semantic.DomainForwarding] != fwd.VRFCount || fwd.VRFCount != 2 {
		t.Errorf("EntityCounts[forwarding] = %d (snapshot VRFCount=%d), want 2", got.EntityCounts[semantic.DomainForwarding], fwd.VRFCount)
	}
	wantVNIs := vx1.L2VNICount + vx1.L3VNICount + vx2.L2VNICount + vx2.L3VNICount
	if got.EntityCounts[semantic.DomainVXLAN] != wantVNIs || wantVNIs != 3 {
		t.Errorf("EntityCounts[vxlan] = %d, want %d (3)", got.EntityCounts[semantic.DomainVXLAN], wantVNIs)
	}
}

var benchStatsRollupSink StatsRollup

func BenchmarkStoreStatsRollup_largeNetwork(b *testing.B) {
	const (
		numDevices = 487
		numIfaces  = 75
		numOptics  = 20
	)
	now := time.Date(2026, 12, 9, 14, 0, 0, 0, time.UTC)
	t1 := now.Add(time.Second)

	st := New(Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	portMap := make(map[string]string, numOptics)
	for o := range numOptics {
		portMap[fmt.Sprintf("FPC0:PIC0:PORT%d:Xcvr0", o+1)] = fmt.Sprintf("0/0/%d", o+1)
	}
	junosPort := func(comp string) (string, bool) {
		p, ok := portMap[comp]
		return p, ok
	}
	capFn := func(speed string) (uint64, bool) {
		if speed == "SPEED_100GB" {
			return 100_000_000_000, true
		}
		return 0, false
	}

	for d := range numDevices {
		devName := fmt.Sprintf("dev%03d", d)
		isJunos := d%6 == 0 // one in six Junos/port-named, the rest EOS-style
		dev := Device{
			Name:                  devName,
			Platform:              "arista-eos",
			PerInterfaceStaleness: true,
			Capacity:              capFn,
			Domains:               []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics, semantic.DomainBGP},
		}
		if isJunos {
			dev.Platform = "juniper-junos"
			dev.TransceiverPort = junosPort
		}
		st.AddDevice(dev)

		obs0 := make([]semantic.Observation, 0, numIfaces*8+numOptics*4)
		obs1 := make([]semantic.Observation, 0, numIfaces*6)
		for i := range numIfaces {
			ifName := fmt.Sprintf("Ethernet%d", i+1)
			if isJunos {
				ifName = fmt.Sprintf("et-0/0/%d", i+1)
			}
			obs0 = append(obs0,
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.OperStatus, Str: "UP", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.PortSpeed, Str: "SPEED_100GB", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxOctets, Uint: 1000, DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.TxOctets, Uint: 1000, DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxPkts, Uint: 100, DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.TxPkts, Uint: 100, DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxErrors, Uint: 1, DeviceTS: now, RecvTS: now},
			)
			obs1 = append(obs1,
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxOctets, Uint: 2000, DeviceTS: t1, RecvTS: t1},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.TxOctets, Uint: 2000, DeviceTS: t1, RecvTS: t1},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxPkts, Uint: 200, DeviceTS: t1, RecvTS: t1},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.TxPkts, Uint: 200, DeviceTS: t1, RecvTS: t1},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxErrors, Uint: 1, DeviceTS: t1, RecvTS: t1},
				semantic.Observation{Device: devName, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxDiscards, Uint: 2, DeviceTS: t1, RecvTS: t1},
			)
		}
		for o := range numOptics {
			comp := fmt.Sprintf("Ethernet%d", o+1)
			if isJunos {
				comp = fmt.Sprintf("FPC0:PIC0:PORT%d:Xcvr0", o+1)
			}
			obs0 = append(obs0,
				semantic.Observation{Device: devName, Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticTemperatureC, Float: 40.5, RecvTS: now},
				semantic.Observation{Device: devName, Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticRxLOS, Bool: false, RecvTS: now, Extra: &semantic.Scope{Channel: 0}},
				semantic.Observation{Device: devName, Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticRxHighWarn, Bool: false, RecvTS: now, Extra: &semantic.Scope{Channel: 0}},
			)
			if isJunos && o == 0 {
				obs0 = append(obs0,
					semantic.Observation{Device: devName, Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticTemperatureC, Float: 42.0, RecvTS: now, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
					semantic.Observation{Device: devName, Domain: semantic.DomainOptics, Interface: "et-0/0/1", Field: semantic.OpticRxLowWarn, Bool: true, RecvTS: now, Extra: &semantic.Scope{Channel: 0, ByInterface: true}},
				)
			}
		}
		st.Apply(obs0)
		st.Apply(obs1)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		benchStatsRollupSink = st.StatsRollup()
	}
}
