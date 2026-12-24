package state_test

import (
	"fmt"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/api"
	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

var perfCounterFields = []semantic.Field{
	semantic.RxOctets, semantic.TxOctets,
	semantic.RxPkts, semantic.TxPkts,
	semantic.RxErrors, semantic.TxErrors,
	semantic.RxDiscards, semantic.TxDiscards,
	semantic.RxFCSErrors,
	semantic.RxUnicastPkts, semantic.TxUnicastPkts,
	semantic.RxMulticastPkts, semantic.TxMulticastPkts,
	semantic.RxBroadcastPkts, semantic.TxBroadcastPkts,
	semantic.RxPausePkts, semantic.TxPausePkts,
}

func populateApplyInventory(s *state.Store, devices, ifaces int, ts time.Time) [][]semantic.Observation {
	out := make([][]semantic.Observation, 0, devices*ifaces)
	fields := perfCounterFields[:8]
	for d := range devices {
		name := fmt.Sprintf("dev%03d", d)
		s.AddDevice(state.Device{Name: name, Platform: "arista-eos", PerInterfaceStaleness: true})
		for i := range ifaces {
			ifName := fmt.Sprintf("Ethernet%d", i+1)
			obs := make([]semantic.Observation, 0, len(fields))
			for _, f := range fields {
				obs = append(obs, semantic.Observation{
					Device:    name,
					Domain:    semantic.DomainInterface,
					Interface: ifName,
					Field:     f,
					Uint:      100,
					DeviceTS:  ts,
					RecvTS:    ts,
				})
			}
			s.Apply(obs)
			out = append(out, obs)
		}
	}
	return out
}

func populateInventoryStore(devices, ifacesPerDev, counters int) *state.Store {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	t1 := now.Add(time.Second)
	s := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	fields := perfCounterFields[:counters]
	obs := make([]semantic.Observation, 0, 2+counters)

	for d := range devices {
		dev := fmt.Sprintf("dev%03d", d)
		s.AddDevice(state.Device{Name: dev, Platform: "arista-eos", PerInterfaceStaleness: true})
		for i := range ifacesPerDev {
			ifName := fmt.Sprintf("Ethernet%d", i+1)
			obs = append(obs[:0],
				semantic.Observation{Device: dev, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.OperStatus, Str: "UP", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: dev, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: now, RecvTS: now},
			)
			for _, f := range fields {
				obs = append(obs, semantic.Observation{
					Device:    dev,
					Domain:    semantic.DomainInterface,
					Interface: ifName,
					Field:     f,
					Uint:      100,
					DeviceTS:  now,
					RecvTS:    now,
				})
			}
			s.Apply(obs)
			if counters > 0 {
				obs = obs[:0]
				for _, f := range fields {
					obs = append(obs, semantic.Observation{
						Device:    dev,
						Domain:    semantic.DomainInterface,
						Interface: ifName,
						Field:     f,
						Uint:      200,
						DeviceTS:  t1,
						RecvTS:    t1,
					})
				}
				s.Apply(obs)
			}
		}
	}
	return s
}

func TestStoreInventoryRetainedHeap_smokeAssertions(t *testing.T) {
	const (
		devices      = 2
		ifacesPerDev = 10
	)
	for _, counters := range []int{0, 2, 8, 17} {
		s := populateInventoryStore(devices, ifacesPerDev, counters)
		devs := s.Devices()
		if len(devs) != devices {
			t.Fatalf("counters=%d: len(Devices) = %d; want %d", counters, len(devs), devices)
		}
		ifs, ok := s.Interfaces("dev000")
		if !ok || len(ifs) != ifacesPerDev {
			t.Fatalf("counters=%d: Interfaces(dev000) len=%d ok=%v; want %d, true", counters, len(ifs), ok, ifacesPerDev)
		}
		first := ifs[0]
		switch counters {
		case 0:
			if first.RateState != state.RateInitializing || first.RxOctets != nil || first.RxBps != nil {
				t.Fatalf("counters=0: got rate=%s rxOctets=%v rxBps=%v", first.RateState, first.RxOctets, first.RxBps)
			}
		case 2:
			if first.RateState != state.RateOK || first.RxBps == nil || first.TxBps == nil || first.RxPps != nil {
				t.Fatalf("counters=2: got rate=%s rxBps=%v txBps=%v rxPps=%v", first.RateState, first.RxBps, first.TxBps, first.RxPps)
			}
		case 8:
			if first.RateState != state.RateOK ||
				first.RxBps == nil || first.TxBps == nil ||
				first.RxPps == nil || first.TxPps == nil ||
				first.RxErrorsRate == nil || first.TxErrorsRate == nil ||
				first.RxDiscardsRate == nil || first.TxDiscardsRate == nil {
				t.Fatalf("counters=8: expected all 8 rates populated, got %+v", first)
			}
		case 17:
			if first.RateState != state.RateOK ||
				first.RxBps == nil || first.TxBps == nil ||
				first.RxPps == nil || first.TxPps == nil ||
				first.RxErrorsRate == nil || first.TxErrorsRate == nil ||
				first.RxDiscardsRate == nil || first.TxDiscardsRate == nil ||
				first.RxFCSErrorsRate == nil ||
				first.RxUnicastPps == nil || first.TxUnicastPps == nil ||
				first.RxMulticastPps == nil || first.TxMulticastPps == nil ||
				first.RxBroadcastPps == nil || first.TxBroadcastPps == nil ||
				first.RxPausePps == nil || first.TxPausePps == nil {
				t.Fatalf("counters=17: expected all 17 rates populated, got %+v", first)
			}
		}
	}
}

func BenchmarkStoreApplyEight(b *testing.B) {
	for _, mode := range []string{"no_sink", "journal", "journal+empty_hub"} {
		b.Run(mode, func(b *testing.B) {
			var sink state.Sink
			var hub *api.Hub
			if mode != "no_sink" {
				j := api.NewJournal(1000)
				sink = state.SinkFunc(func(ev state.Event) {
					j.Publish(ev)
					if hub != nil {
						hub.Publish(ev)
					}
				})
			}
			s := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, sink)
			if mode == "journal+empty_hub" {
				hub = api.NewHub(s, nil)
			}
			now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
			rows := populateApplyInventory(s, 20, 100, now)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				row := rows[i%len(rows)]
				round := i/len(rows) + 1
				ts := now.Add(time.Duration(round) * time.Second)
				v := uint64(round+1) * 100
				for k := range row {
					row[k].Uint = v
					row[k].RecvTS = ts
					row[k].DeviceTS = ts
				}
				s.Apply(row)
			}
		})
	}
}

func measureStoreRetainedHeap(s **state.Store) (live, released uint64) {
	var m runtime.MemStats
	runtime.GC()
	runtime.GC()
	runtime.ReadMemStats(&m)
	live = m.HeapAlloc
	runtime.KeepAlive(*s)
	*s = nil
	runtime.GC()
	runtime.GC()
	runtime.ReadMemStats(&m)
	released = m.HeapAlloc
	return live, released
}

func BenchmarkStoreInventoryRetainedHeap(b *testing.B) {
	const ifacesPerDev = 100
	for _, totalIfaces := range []int{2000, 10000} {
		devices := totalIfaces / ifacesPerDev
		for _, counters := range []int{0, 2, 8, 17} {
			name := fmt.Sprintf("ifaces=%d/counters=%d", totalIfaces, counters)
			b.Run(name, func(b *testing.B) {
				b.ReportAllocs()
				b.ResetTimer()
				var s *state.Store
				for i := 0; i < b.N; i++ {
					s = populateInventoryStore(devices, ifacesPerDev, counters)
				}
				b.StopTimer()

				live, released := measureStoreRetainedHeap(&s)
				if live <= released {
					b.Fatalf("retained heap delta non-positive: live=%d released=%d", live, released)
				}
				b.ReportMetric(float64(live-released)/float64(totalIfaces), "heap_bytes/iface")
			})
		}
	}
}

func populateJunosOpticsFixture(numOptics, numIfaces int) *state.Store {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	ad, ok := platform.Lookup("juniper-junos")
	if !ok {
		panic("juniper-junos adapter missing")
	}
	s := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: 2 * time.Second}, nil)
	s.AddDevice(state.Device{
		Name:            "ptx01",
		Platform:        "juniper-junos",
		TransceiverPort: ad.TransceiverPort,
		Domains:         []semantic.Domain{semantic.DomainInterface, semantic.DomainOptics},
	})
	s.SetStream("ptx01", semantic.DomainInterface, gnmi.StreamConnected, nil, now)
	s.SetStream("ptx01", semantic.DomainOptics, gnmi.StreamConnected, nil, now)

	var obs []semantic.Observation
	// Physical ethernet ports matching optics, logical units, PFE host ports (disambiguation), and aggregates.
	for i := range numOptics {
		ifName := fmt.Sprintf("et-0/0/%d", i)
		obs = append(obs,
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.IfType, Str: "ethernetCsmacd", RecvTS: now},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.OperStatus, Str: "UP", RecvTS: now},
		)
	}
	remaining := numIfaces - numOptics
	if remaining > 0 {
		subCount := min(numOptics, remaining)
		for i := range subCount {
			sub := fmt.Sprintf("et-0/0/%d.0", i)
			obs = append(obs,
				semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: sub, Field: semantic.IfType, Str: "l2vlan", RecvTS: now},
				semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: sub, Field: semantic.OperStatus, Str: "UP", RecvTS: now},
			)
		}
		remaining -= subCount
	}
	for i := 0; i < remaining; i++ {
		name := fmt.Sprintf("ae%d", i)
		typ := "ieee8023adLag"
		if i < 2 {
			name = fmt.Sprintf("pfh-0/0/%d", i)
			typ = "other"
		}
		obs = append(obs,
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: name, Field: semantic.IfType, Str: typ, RecvTS: now},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainInterface, Interface: name, Field: semantic.OperStatus, Str: "UP", RecvTS: now},
		)
	}
	s.Apply(obs)
	s.SetStream("ptx01", semantic.DomainInterface, gnmi.StreamSynced, nil, now)

	obs = obs[:0]
	for i := range numOptics {
		comp := fmt.Sprintf("FPC0:PIC0:PORT%d:Xcvr0", i)
		ifName := fmt.Sprintf("et-0/0/%d", i)
		obs = append(obs,
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticPresent, Str: "PRESENT", RecvTS: now},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticFormFactor, Str: "QSFP28", RecvTS: now},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticVendor, Str: "ACME", RecvTS: now},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticSerial, Str: fmt.Sprintf("SN%05d", i), RecvTS: now},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: ifName, Field: semantic.OpticRxHighAlarmThreshold, Float: 4.5, RecvTS: now, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: ifName, Field: semantic.OpticRxLowAlarmThreshold, Float: -14.0, RecvTS: now, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: ifName, Field: semantic.OpticTxHighAlarmThreshold, Float: 4.5, RecvTS: now, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
			semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: ifName, Field: semantic.OpticTxLowAlarmThreshold, Float: -8.0, RecvTS: now, Extra: &semantic.Scope{Channel: -1, ByInterface: true}},
		)
		for lane := range 4 {
			obs = append(obs,
				semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticRxPower, Float: -2.5 - float64(lane)*0.1, RecvTS: now, Extra: &semantic.Scope{Channel: lane}},
				semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticTxPower, Float: -1.2 + float64(lane)*0.1, RecvTS: now, Extra: &semantic.Scope{Channel: lane}},
				semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: comp, Field: semantic.OpticBias, Float: 42.0 + float64(lane), RecvTS: now, Extra: &semantic.Scope{Channel: lane}},
				semantic.Observation{Device: "ptx01", Domain: semantic.DomainOptics, Interface: ifName, Field: semantic.OpticRxLOS, Bool: false, RecvTS: now, Extra: &semantic.Scope{Channel: lane, ByInterface: true}},
			)
		}
	}
	s.Apply(obs)
	s.SetStream("ptx01", semantic.DomainOptics, gnmi.StreamSynced, nil, now)
	return s
}

func populateHardwareFixture(totalComponents int) *state.Store {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	s := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	s.AddDevice(state.Device{
		Name:     "xr01",
		Platform: "cisco-iosxr",
		Domains:  []semantic.Domain{semantic.DomainHardware},
	})
	s.SetStream("xr01", semantic.DomainHardware, gnmi.StreamConnected, nil, now)

	var obs []semantic.Observation
	count := 0
	// 1 CHASSIS
	obs = append(obs,
		semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS", RecvTS: now},
		semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: "Chassis", Field: semantic.CompUsedPower, Uint: 850, RecvTS: now},
	)
	count++
	// 4 PSUs + 16 child PSU sensors (4 each)
	for p := range 4 {
		psu := fmt.Sprintf("0/PM%d", p)
		obs = append(obs,
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: psu, Field: semantic.CompType, Str: "POWER_SUPPLY", RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: psu, Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: psu, Field: semantic.PSUEnabled, Bool: true, RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: psu, Field: semantic.PSUCapacity, Float: 3000, RecvTS: now},
		)
		count++
		for _, child := range []struct {
			suffix string
			field  semantic.Field
			val    float64
		}{
			{"-Input Power", semantic.PSUInputPower, 240.5 + float64(p)},
			{"-Output Power", semantic.PSUOutputPower, 220.0 + float64(p)},
			{"-Input Voltage", semantic.PSUInputVoltage, 230.0},
			{"-Output Voltage", semantic.PSUOutputVoltage, 54.0},
		} {
			name := psu + child.suffix
			obs = append(obs,
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompType, Str: "SENSOR", RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompParent, Str: psu, RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: child.field, Float: child.val, RecvTS: now},
			)
			count++
		}
	}
	// 3 FAN_TRAYs + 12 FANs + 12 child fan speed sensors
	for t := range 3 {
		tray := fmt.Sprintf("0/FT%d", t)
		obs = append(obs,
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: tray, Field: semantic.CompType, Str: "FAN_TRAY", RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: tray, Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: now},
		)
		count++
		for f := range 4 {
			fan := fmt.Sprintf("%s-FAN_%d", tray, f)
			obs = append(obs,
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: fan, Field: semantic.CompType, Str: "FAN", RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: fan, Field: semantic.CompParent, Str: tray, RecvTS: now},
			)
			count++
			sensor := fan + " speed"
			obs = append(obs,
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: sensor, Field: semantic.CompType, Str: "SENSOR", RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: sensor, Field: semantic.CompParent, Str: fan, RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: sensor, Field: semantic.FanSpeedRPM, Uint: uint64(8200 + t*100 + f*50), RecvTS: now},
			)
			count++
		}
	}
	// 24 chassis temperature sensors
	for i := range 24 {
		name := fmt.Sprintf("TempSensor%02d", i)
		obs = append(obs,
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompType, Str: "SENSOR", RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompTempInstant, Float: 35.0 + float64(i)*0.75, RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompTempAvg, Float: 34.5 + float64(i)*0.75, RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompTempMax, Float: 40.0 + float64(i)*0.75, RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompTempAlarm, Bool: false, RecvTS: now},
			semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompTempAlarmThreshold, Float: 75.0, RecvTS: now},
		)
		count++
	}
	// Fill remaining components with excluded transceiver/port DOM temps and linecards up to totalComponents.
	for i := 0; count < totalComponents; i++ {
		if i%6 == 0 {
			name := fmt.Sprintf("0/LC%d", i/6)
			obs = append(obs,
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompType, Str: "LINECARD", RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompOperStatus, Str: "ACTIVE", RecvTS: now},
			)
		} else {
			name := fmt.Sprintf("Optics0/0/0/%d", i)
			obs = append(obs,
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompType, Str: "TRANSCEIVER", RecvTS: now},
				semantic.Observation{Device: "xr01", Domain: semantic.DomainHardware, Interface: name, Field: semantic.CompTempInstant, Float: 42.0, RecvTS: now},
			)
		}
		count++
	}
	s.Apply(obs)
	s.SetStream("xr01", semantic.DomainHardware, gnmi.StreamSynced, nil, now)
	return s
}

func populateLinksFixture(devices, neighborsPerDev int) *state.Store {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	s := state.New(state.Options{StaleAfter: 5 * time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute}, nil)
	chassis := make([]string, devices)
	for d := range devices {
		name := fmt.Sprintf("dev%03d", d)
		if d%2 == 0 {
			chassis[d] = fmt.Sprintf("aa:bb:cc:00:00:%02x", d)
		} else {
			chassis[d] = fmt.Sprintf("aabb.cc00.00%02x", d)
		}
		s.AddDevice(state.Device{
			Name:     name,
			Platform: "arista-eos",
			Domains:  []semantic.Domain{semantic.DomainLLDP},
		})
		s.SetStream(name, semantic.DomainLLDP, gnmi.StreamConnected, nil, now)
		s.Apply([]semantic.Observation{
			{Device: name, Domain: semantic.DomainLLDP, Field: semantic.LLDPLocalChassisID, Str: chassis[d], RecvTS: now},
			{Device: name, Domain: semantic.DomainLLDP, Field: semantic.LLDPLocalSystemName, Str: name, RecvTS: now},
		})
	}

	// Build bidirectional monitored links for pairs (1..pairsPerSide) and unmonitored edge links for the remainder.
	pairsPerSide := (neighborsPerDev - 2) / 2
	addNbr := func(dev, iface, ocID, farChassis, portType, farPort, farSys string) {
		s.Apply([]semantic.Observation{
			{Device: dev, Domain: semantic.DomainLLDP, Interface: iface, NeighborKey: ocID, Field: semantic.LLDPChassisID, Str: farChassis, DeviceTS: now, RecvTS: now},
			{Device: dev, Domain: semantic.DomainLLDP, Interface: iface, NeighborKey: ocID, Field: semantic.LLDPPortID, Str: farPort, DeviceTS: now, RecvTS: now},
			{Device: dev, Domain: semantic.DomainLLDP, Interface: iface, NeighborKey: ocID, Field: semantic.LLDPPortIDType, Str: portType, DeviceTS: now, RecvTS: now},
			{Device: dev, Domain: semantic.DomainLLDP, Interface: iface, NeighborKey: ocID, Field: semantic.LLDPSystemName, Str: farSys, DeviceTS: now, RecvTS: now},
		})
	}
	for d := range devices {
		devName := fmt.Sprintf("dev%03d", d)
		for k := 1; k <= pairsPerSide; k++ {
			far := (d + k) % devices
			farName := fmt.Sprintf("dev%03d", far)
			localPort := fmt.Sprintf("Ethernet%d", 2*k-1)
			remotePort := fmt.Sprintf("Ethernet%d", 2*k)
			addNbr(devName, localPort, fmt.Sprintf("%d", 2*k-1), strings.ToUpper(chassis[far]), "INTERFACE_NAME", remotePort, farName)
			farPortType, farPortVal := "INTERFACE_NAME", localPort
			if k == pairsPerSide {
				// Exercise reverse-walk MAC port ID resolution on one link per device.
				farPortType = "MAC_ADDRESS"
				farPortVal = fmt.Sprintf("00:11:22:%02x:%02x:%02x", far, d, k)
			}
			addNbr(farName, remotePort, fmt.Sprintf("%d", 2*k), chassis[d], farPortType, farPortVal, devName)
		}
		for u := 2*pairsPerSide + 1; u <= neighborsPerDev; u++ {
			addNbr(devName, fmt.Sprintf("Ethernet%d", u), fmt.Sprintf("%d", u), fmt.Sprintf("ff:ee:dd:%02x:%02x:%02x", d, u, 1), "INTERFACE_NAME", fmt.Sprintf("eth%d", u), fmt.Sprintf("host-%03d-%d", d, u))
		}
		s.SetStream(devName, semantic.DomainLLDP, gnmi.StreamSynced, nil, now)
	}
	return s
}

func populateTopologyFixture(numSources, lspsPerSource int) *state.Store {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	s := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	const fragsPerNode = 2
	numNodes := lspsPerSource / fragsPerNode

	sysID := func(n int) string {
		return fmt.Sprintf("0000.0000.%04d", n+1)
	}

	for src := range numSources {
		devName := fmt.Sprintf("src%02d", src)
		s.AddDevice(state.Device{
			Name:     devName,
			Platform: "juniper-junos",
			Domains:  []semantic.Domain{semantic.DomainLSDB},
		})
		s.SetStream(devName, semantic.DomainLSDB, gnmi.StreamConnected, nil, now)

		obs := make([]semantic.Observation, 0, lspsPerSource*24)
		for n := range numNodes {
			sys := sysID(n)
			seqBase := uint64(100 + (src+n)%3)

			// Fragment 0: identity, SRGB, 4 neighbors, 2 prefixes.
			f0 := fmt.Sprintf("%s.00-00", sys)
			obs = append(obs,
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBSequence, Uint: seqBase, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBHostname, Strs: []string{fmt.Sprintf("core-%03d", n+1)}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBRouterID, Str: fmt.Sprintf("10.0.%d.%d", (n+1)/254, (n+1)%254+1), RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBSRGBLabel, Uint: 16000, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Key: "8000", Channel: -1}},
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBSRFlags, Strs: []string{"IPV4_MPLS", "IPV6_MPLS"}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBSRAlgorithms, Strs: []string{"SPF"}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
			)
			for _, delta := range []int{1, 2, -1, -2} {
				nbrIdx := (n + delta + numNodes) % numNodes
				nbr := sysID(nbrIdx)
				sidVal := fmt.Sprintf("%d", 24000+n*10+((delta+4)%5))
				obs = append(obs,
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBMetric, Uint: 100, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBLocalAddrs, Strs: []string{fmt.Sprintf("172.16.%d.%d", n%250, nbrIdx%250)}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBNeighborAddrs, Strs: []string{fmt.Sprintf("172.16.%d.%d", nbrIdx%250, n%250)}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBAdjSIDFlags, Strs: []string{"VALUE", "LOCAL"}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Key: sidVal, Channel: -1}},
				)
			}
			for p := range 2 {
				pfx := fmt.Sprintf("10.%d.%d.0/24", p+1, n)
				sidVal := fmt.Sprintf("%d", n*2+p+1)
				obs = append(obs,
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBPrefixSIDFlags, Strs: []string{"NODE"}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Prefix: pfx, Key: sidVal, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBPrefixSIDAlgorithm, Uint: 0, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f0, Prefix: pfx, Key: sidVal, Channel: -1}},
				)
			}

			// Fragment 1: 2 additional neighbors + 2 additional prefixes.
			f1 := fmt.Sprintf("%s.00-01", sys)
			obs = append(obs,
				semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBSequence, Uint: seqBase, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Channel: -1}},
			)
			for _, delta := range []int{3, -3} {
				nbrIdx := (n + delta + numNodes) % numNodes
				nbr := sysID(nbrIdx)
				sidVal := fmt.Sprintf("%d", 25000+n*10+((delta+4)%5))
				obs = append(obs,
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBMetric, Uint: 200, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBLocalAddrs, Strs: []string{fmt.Sprintf("172.17.%d.%d", n%250, nbrIdx%250)}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBNeighborAddrs, Strs: []string{fmt.Sprintf("172.17.%d.%d", nbrIdx%250, n%250)}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, NeighborKey: nbr, Field: semantic.LSDBAdjSIDFlags, Strs: []string{"VALUE", "LOCAL"}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Key: sidVal, Channel: -1}},
				)
			}
			for p := range 2 {
				pfx := fmt.Sprintf("10.%d.%d.0/24", p+3, n)
				sidVal := fmt.Sprintf("%d", 1000+n*2+p+1)
				obs = append(obs,
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBPrefixSIDFlags, Strs: []string{"NODE"}, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Prefix: pfx, Key: sidVal, Channel: -1}},
					semantic.Observation{Device: devName, Domain: semantic.DomainLSDB, Field: semantic.LSDBPrefixSIDAlgorithm, Uint: 0, RecvTS: now, Extra: &semantic.Scope{Level: 2, LSP: f1, Prefix: pfx, Key: sidVal, Channel: -1}},
				)
			}
		}
		s.Apply(obs)
		s.SetStream(devName, semantic.DomainLSDB, gnmi.StreamSynced, nil, now)
	}
	return s
}

func TestFeatureHeavyScanFixtures_smokeAssertions(t *testing.T) {
	// 1. Optics Junos port resolve (40 optics x 100 interfaces).
	opticsStore := populateJunosOpticsFixture(40, 100)
	optics, ok := opticsStore.Optics("ptx01")
	if !ok || len(optics) != 40 {
		t.Fatalf("Optics(ptx01) = (%d, %v); want (40, true)", len(optics), ok)
	}
	for _, op := range optics {
		if !strings.HasPrefix(op.Interface, "et-0/0/") {
			t.Fatalf("optic %s unresolved: Interface=%q", op.Component, op.Interface)
		}
		if len(op.Channels) != 4 || op.Thresholds == nil {
			t.Fatalf("optic %s incomplete: channels=%d thresholds=%v", op.Interface, len(op.Channels), op.Thresholds)
		}
	}

	// 2. Hardware rollup (120 components).
	hwStore := populateHardwareFixture(120)
	hw, ok := hwStore.Hardware("xr01")
	if !ok || len(hw.PSUs) != 4 || len(hw.Fans) != 12 || len(hw.TempSensors) != 24 {
		t.Fatalf("Hardware(xr01) = ok:%v psus:%d fans:%d temps:%d; want true, 4, 12, 24", ok, len(hw.PSUs), len(hw.Fans), len(hw.TempSensors))
	}
	if hw.TotalPowerW == nil || hw.PowerCapacityW == nil || hw.MaxTempC == nil {
		t.Fatalf("Hardware(xr01) rollups missing: power=%v cap=%v maxTemp=%v", hw.TotalPowerW, hw.PowerCapacityW, hw.MaxTempC)
	}

	// 3. Links join (50 devices x 20 LLDP neighbors = 450 confirmed + 100 unmonitored).
	linksStore := populateLinksFixture(50, 20)
	links := linksStore.Links()
	if len(links) != 550 {
		t.Fatalf("len(Links()) = %d; want 550", len(links))
	}
	confirmed := 0
	for _, l := range links {
		if l.Confirmed {
			confirmed++
		}
	}
	if confirmed != 450 {
		t.Fatalf("confirmed links = %d; want 450", confirmed)
	}

	// 4. Topology join (5 LSDB sources x 200 LSPs = 100 nodes, 300 two-way links).
	topoStore := populateTopologyFixture(5, 200)
	topo := topoStore.Topology()
	if len(topo.Sources) != 5 || len(topo.Nodes) != 100 || len(topo.Links) != 300 {
		t.Fatalf("Topology() = sources:%d nodes:%d links:%d; want 5, 100, 300", len(topo.Sources), len(topo.Nodes), len(topo.Links))
	}
	for _, l := range topo.Links {
		if !l.TwoWay {
			t.Fatalf("expected two-way link, got %+v", l)
		}
	}
}

func BenchmarkOpticsSnapshot_JunosPortResolve(b *testing.B) {
	s := populateJunosOpticsFixture(40, 100)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		optics, ok := s.Optics("ptx01")
		if !ok || len(optics) != 40 {
			b.Fatalf("Optics(ptx01) = (%d, %v); want (40, true)", len(optics), ok)
		}
	}
}

func BenchmarkHardwareRollup(b *testing.B) {
	s := populateHardwareFixture(120)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		hw, ok := s.Hardware("xr01")
		if !ok || len(hw.PSUs) != 4 || len(hw.Fans) != 12 || len(hw.TempSensors) != 24 {
			b.Fatalf("Hardware(xr01) unexpected: ok=%v psus=%d fans=%d temps=%d", ok, len(hw.PSUs), len(hw.Fans), len(hw.TempSensors))
		}
	}
}

func BenchmarkLinksJoin(b *testing.B) {
	s := populateLinksFixture(50, 20)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		links := s.Links()
		if len(links) != 550 {
			b.Fatalf("len(Links()) = %d; want 550", len(links))
		}
	}
}

func BenchmarkTopologyJoin(b *testing.B) {
	s := populateTopologyFixture(5, 200)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		topo := s.Topology()
		if len(topo.Sources) != 5 || len(topo.Nodes) != 100 || len(topo.Links) != 300 {
			b.Fatalf("Topology() = sources:%d nodes:%d links:%d; want 5, 100, 300", len(topo.Sources), len(topo.Nodes), len(topo.Links))
		}
	}
}
