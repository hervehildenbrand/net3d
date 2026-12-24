package state_test

import (
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/api"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// BenchmarkStoreApply_largeNetwork approximates a large network:
// a few hundred devices with tens of thousands of interfaces and thousands of LAGs, with the
// Journal + Hub sink of `serve` wired in.
func BenchmarkStoreApply_largeNetwork(b *testing.B) {
	const (
		numEOSLeaf  = 150 // 110 ifaces, 24 LAGs, 27 members each
		numEOSEdge  = 20  // 250 ifaces, 0 LAGs
		numEOSSpine = 10  // 115 ifaces, 0 LAGs
		numEOSOther = 100 // 45 ifaces, 0 LAGs
		numJunos    = 50  // 35 ifaces, 0 LAGs
	)
	var journal *api.Journal
	var hub *api.Hub
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    2 * time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, state.SinkFunc(func(ev state.Event) {
		if journal != nil {
			journal.Publish(ev)
		}
		if hub != nil {
			hub.Publish(ev)
		}
	}))
	journal = api.NewJournal(1000)
	hub = api.NewHub(st, nil)

	type target struct {
		dev   string
		iface string
	}
	var hotTargets []target
	now := time.Now()

	addDev := func(name string, nEth, nLag, nVlan int) {
		st.AddDevice(state.Device{
			Name:                  name,
			Platform:              "arista-eos",
			PerInterfaceStaleness: true,
			Domains:               []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics, semantic.DomainHardware},
		})
		var initObs []semantic.Observation
		for i := 1; i <= nEth; i++ {
			ifName := fmt.Sprintf("Ethernet%d", i)
			initObs = append(initObs,
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.OperStatus, Str: "UP", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.RxOctets, Uint: 1000, DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.TxOctets, Uint: 1000, DeviceTS: now, RecvTS: now},
			)
			if i <= nLag {
				initObs = append(initObs,
					semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: ifName, Field: semantic.AggregateID, Str: fmt.Sprintf("Port-Channel%d", i), DeviceTS: now, RecvTS: now},
				)
			}
			hotTargets = append(hotTargets, target{dev: name, iface: ifName})
		}
		for i := 1; i <= nLag; i++ {
			po := fmt.Sprintf("Port-Channel%d", i)
			initObs = append(initObs,
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: po, Field: semantic.LagType, Str: "LACP", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: po, Field: semantic.OperStatus, Str: "UP", DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: po, Field: semantic.RxOctets, Uint: 1000, DeviceTS: now, RecvTS: now},
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: po, Field: semantic.TxOctets, Uint: 1000, DeviceTS: now, RecvTS: now},
			)
			hotTargets = append(hotTargets, target{dev: name, iface: po})
		}
		for i := 1; i <= nVlan; i++ {
			vl := fmt.Sprintf("Vlan%d", i)
			initObs = append(initObs,
				semantic.Observation{Device: name, Domain: semantic.DomainInterface, Interface: vl, Field: semantic.IfType, Str: "l3ipvlan", DeviceTS: now, RecvTS: now},
			)
		}
		st.Apply(initObs)
	}

	for d := 0; d < numEOSLeaf; d++ {
		addDev(fmt.Sprintf("lf%04d", d), 56, 24, 30)
	}
	for d := 0; d < numEOSEdge; d++ {
		addDev(fmt.Sprintf("blf%04d", d), 57, 0, 213)
	}
	for d := 0; d < numEOSSpine; d++ {
		addDev(fmt.Sprintf("sp%04d", d), 115, 0, 0)
	}
	for d := 0; d < numEOSOther; d++ {
		addDev(fmt.Sprintf("swo%04d", d), 45, 0, 0)
	}
	for d := 0; d < numJunos; d++ {
		addDev(fmt.Sprintf("rt%04d", d), 35, 0, 0)
	}

	var workerSeq atomic.Uint64
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		wid := workerSeq.Add(1) - 1
		// Assign each worker a stride across distinct devices, matching real gNMI
		// sessions where each device has its own stream goroutine.
		const stride = 7919
		n := uint64(len(hotTargets))
		idx := (wid * (n / 4)) % n
		var localSeq uint64
		for pb.Next() {
			localSeq++
			t := hotTargets[idx]
			idx = (idx + stride) % n
			ts := now.Add(time.Duration(localSeq) * time.Millisecond)
			st.Apply([]semantic.Observation{
				{Device: t.dev, Domain: semantic.DomainInterface, Interface: t.iface, Field: semantic.RxOctets, Uint: 1000 + localSeq*100, DeviceTS: ts, RecvTS: ts},
				{Device: t.dev, Domain: semantic.DomainInterface, Interface: t.iface, Field: semantic.TxOctets, Uint: 1000 + localSeq*100, DeviceTS: ts, RecvTS: ts},
			})
		}
	})
}
