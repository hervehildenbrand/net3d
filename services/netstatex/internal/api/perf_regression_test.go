package api

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

var promBenchFields = []semantic.Field{
	semantic.RxOctets, semantic.TxOctets,
	semantic.RxPkts, semantic.TxPkts,
	semantic.RxErrors, semantic.TxErrors,
	semantic.RxDiscards, semantic.TxDiscards,
}

func wsTakeFixture(n int) (*wsConn, []string, []queued) {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	ifs := make([]state.InterfaceState, n)
	keys := make([]string, n)
	vals := make([]queued, n)
	for i := range n {
		dev := fmt.Sprintf("dev%03d", i/100)
		ifName := fmt.Sprintf("Ethernet%d", (i%100)+1)
		ifs[i] = state.InterfaceState{
			Device:         dev,
			Name:           ifName,
			OperState:      "UP",
			TelemetryState: state.Live,
			RateState:      state.RateOK,
			LastUpdate:     now,
		}
		ev := state.Event{
			Kind:      state.InterfaceUpdate,
			Device:    dev,
			At:        now,
			Interface: &ifs[i],
		}
		keys[i] = entityKey(ev)
		vals[i] = queued{ev: ev}
	}
	sub := &subscription{
		all:     true,
		domains: map[semantic.Domain]bool{semantic.DomainInterface: true},
		metrics: map[string]bool{"interface.rx_bps": true, "interface.tx_bps": true},
		ifaceFields: []ifaceProjection{
			interfaceProjections["interface.rx_bps"],
			interfaceProjections["interface.tx_bps"],
		},
	}
	c := &wsConn{
		pending: make(map[string]queued, n),
		sub:     sub,
	}
	return c, keys, vals
}

func wsEncodeInterfaceFixture(allMetrics bool) (queued, *subscription, int) {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	mtu := uint64(9214)
	capBps := uint64(10_000_000_000)
	ct := uint64(2)
	rxBps, txBps := 1_250_000_000.0, 980_000_000.0
	rxUtil, txUtil := 0.125, 0.098
	rxPps, txPps := 150_000.0, 120_000.0
	rxErr, txErr := 0.0, 0.0
	rxDisc, txDisc := 0.0, 0.0
	rxFCS := 0.0
	rxUni, txUni := 140_000.0, 110_000.0
	rxMulti, txMulti := 8_000.0, 7_000.0
	rxBcast, txBcast := 2_000.0, 3_000.0
	rxPause, txPause := 0.0, 0.0
	iface := &state.InterfaceState{
		Device:             "dev001",
		Name:               "Ethernet7",
		OperState:          "UP",
		AdminState:         "UP",
		Description:        "uplink-spine01",
		MTU:                &mtu,
		Type:               "ethernetCsmacd",
		CarrierTransitions: &ct,
		AggregateID:        "Port-Channel1",
		CapacityBps:        &capBps,
		RxBps:              &rxBps,
		TxBps:              &txBps,
		RxUtilization:      &rxUtil,
		TxUtilization:      &txUtil,
		RxPps:              &rxPps,
		TxPps:              &txPps,
		RxErrorsRate:       &rxErr,
		TxErrorsRate:       &txErr,
		RxDiscardsRate:     &rxDisc,
		TxDiscardsRate:     &txDisc,
		RxFCSErrorsRate:    &rxFCS,
		RxUnicastPps:       &rxUni,
		TxUnicastPps:       &txUni,
		RxMulticastPps:     &rxMulti,
		TxMulticastPps:     &txMulti,
		RxBroadcastPps:     &rxBcast,
		TxBroadcastPps:     &txBcast,
		RxPausePps:         &rxPause,
		TxPausePps:         &txPause,
		RateState:          state.RateOK,
		TelemetryState:     state.Live,
		LastUpdate:         now,
		DeviceTS:           now,
	}
	names := []string{"interface.rx_bps", "interface.tx_bps"}
	if allMetrics {
		var err error
		names, err = semantic.Expand([]string{"interface.*"})
		if err != nil {
			panic(fmt.Sprintf("wsEncodeInterfaceFixture: %v", err))
		}
	}
	metrics := make(map[string]bool, len(names))
	fields := make([]ifaceProjection, 0, len(names))
	for _, name := range names {
		metrics[name] = true
		if p, ok := interfaceProjections[name]; ok {
			fields = append(fields, p)
		}
	}
	sub := &subscription{
		all:         true,
		domains:     map[semantic.Domain]bool{semantic.DomainInterface: true},
		metrics:     metrics,
		ifaceFields: fields,
	}
	q := queued{
		ev: state.Event{
			Kind:      state.InterfaceUpdate,
			Device:    iface.Device,
			At:        now,
			Interface: iface,
		},
	}
	// Base keys: schema_version, device, timestamp, type, interface, telemetry_state, rate_state.
	return q, sub, 7 + len(metrics)
}

func promGatherFixture(devices, ifaces int) (*prometheus.Registry, int) {
	now := time.Date(2026, 9, 2, 0, 0, 0, 0, time.UTC)
	t1 := now.Add(time.Second)
	s := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	obs := make([]semantic.Observation, 0, len(promBenchFields))
	for d := range devices {
		dev := fmt.Sprintf("dev%03d", d)
		s.AddDevice(state.Device{Name: dev, Platform: "arista-eos", PerInterfaceStaleness: true})
		for i := range ifaces {
			ifName := fmt.Sprintf("Ethernet%d", i+1)
			obs = obs[:0]
			for _, f := range promBenchFields {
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
			for k := range obs {
				obs[k].Uint = 200
				obs[k].DeviceTS = t1
				obs[k].RecvTS = t1
			}
			s.Apply(obs)
		}
	}
	r := prometheus.NewRegistry()
	r.MustRegister(NewCollector(s, nil))
	families, err := r.Gather()
	if err != nil {
		panic(fmt.Sprintf("promGatherFixture: %v", err))
	}
	total := 0
	for _, f := range families {
		total += len(f.Metric)
	}
	return r, total
}

func TestPerfRegression_apiSmoke(t *testing.T) {
	t.Run("ws_take", func(t *testing.T) {
		c, keys, vals := wsTakeFixture(100)
		for i := range keys {
			c.pending[keys[i]] = vals[i]
		}
		_, batch, sub, oversized := c.take()
		if len(batch) != 100 || sub == nil || oversized {
			t.Fatalf("take() = %d, %v, %v; want 100, non-nil, false", len(batch), sub, oversized)
		}
		if len(c.pending) != 0 {
			t.Fatalf("len(c.pending) = %d after take; want 0", len(c.pending))
		}
		c.putSpare(batch, oversized)
		if c.pending == nil || len(c.pending) != 0 {
			t.Fatalf("c.pending = %v (len %d) after putSpare; want non-nil empty map", c.pending, len(c.pending))
		}
	})

	for _, tc := range []struct {
		name       string
		allMetrics bool
	}{
		{name: "ws_encode_2_metrics", allMetrics: false},
		{name: "ws_encode_all_metrics", allMetrics: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			q, sub, wantKeys := wsEncodeInterfaceFixture(tc.allMetrics)
			m := encodeEvent(q, sub)
			if m == nil || len(m) != wantKeys {
				t.Fatalf("encodeEvent len=%d want=%d (m=%v)", len(m), wantKeys, m)
			}
			if m["type"] != "interface_update" {
				t.Fatalf("type = %v; want interface_update", m["type"])
			}
			b, err := json.Marshal(m)
			if err != nil || len(b) == 0 {
				t.Fatalf("json.Marshal: err=%v len=%d", err, len(b))
			}
		})
	}

	t.Run("prom_gather", func(t *testing.T) {
		r, wantSeries := promGatherFixture(2, 10)
		families, err := r.Gather()
		if err != nil {
			t.Fatalf("Gather: %v", err)
		}
		total := 0
		for _, f := range families {
			total += len(f.Metric)
		}
		if total == 0 || total != wantSeries {
			t.Fatalf("series = %d; want %d (>0)", total, wantSeries)
		}
	})
}

func BenchmarkWSTake(b *testing.B) {
	for _, tc := range []struct {
		name      string
		n         int
		chunk     int
		burstDrop bool
	}{
		// Steady-state detach + drain + clear + recycle path (<= maxSparePending).
		{name: "100", n: 100, chunk: 64},
		{name: "4096", n: maxSparePending, chunk: 1},
		// Intentional burst-drop path (> maxSparePending): replacement map allocation
		// is accounted for inside the timed loop, never hidden in b.StopTimer().
		{name: "10000_burst_drop", n: 10000, chunk: 1, burstDrop: true},
	} {
		b.Run(tc.name, func(b *testing.B) {
			base, keys, vals := wsTakeFixture(tc.n)
			conns := make([]*wsConn, tc.chunk)
			for k := range conns {
				conns[k] = &wsConn{
					pending: make(map[string]queued, tc.n),
					sub:     base.sub,
				}
			}
			refill := func(count int) {
				for k := range count {
					p := conns[k].pending
					if p == nil {
						b.Fatalf("refill slot %d: c.pending is nil (hidden allocation forbidden inside StopTimer)", k)
					}
					for j := range tc.n {
						p[keys[j]] = vals[j]
					}
					conns[k].pendingOversized = tc.burstDrop
				}
			}
			refill(1)
			if _, batch, _, oversized := conns[0].take(); len(batch) != tc.n {
				b.Fatalf("warmup take = %d; want %d", len(batch), tc.n)
			} else {
				conns[0].putSpare(batch, oversized)
				if tc.burstDrop {
					if conns[0].pending != nil {
						b.Fatalf("warmup burstDrop: expected c.pending == nil")
					}
					conns[0].pending = make(map[string]queued, tc.n)
				} else if conns[0].pending == nil {
					b.Fatalf("warmup recycle: expected c.pending != nil")
				}
			}
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				slot := i % tc.chunk
				if slot == 0 {
					b.StopTimer()
					rem := b.N - i
					if rem > tc.chunk {
						rem = tc.chunk
					}
					refill(rem)
					b.StartTimer()
				}
				_, batch, sub, oversized := conns[slot].take()
				n := 0
				for _, q := range batch {
					if q.ev.Device != "" {
						n++
					}
				}
				conns[slot].putSpare(batch, oversized)
				if tc.burstDrop {
					if conns[slot].pending != nil {
						b.Fatalf("burstDrop: expected c.pending == nil after putSpare")
					}
					conns[slot].pending = make(map[string]queued, tc.n)
				} else if conns[slot].pending == nil {
					b.Fatalf("recycle: expected c.pending != nil after putSpare")
				}
				if n != tc.n || sub == nil {
					b.Fatalf("take() = %d, %v; want %d, non-nil", n, sub, tc.n)
				}
			}
		})
	}
}

func BenchmarkWSEncodeInterface(b *testing.B) {
	for _, tc := range []struct {
		name       string
		allMetrics bool
	}{
		{name: "2_metrics", allMetrics: false},
		{name: "all_metrics", allMetrics: true},
	} {
		b.Run(tc.name, func(b *testing.B) {
			q, sub, wantKeys := wsEncodeInterfaceFixture(tc.allMetrics)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				m := encodeEvent(q, sub)
				if len(m) != wantKeys {
					b.Fatalf("encodeEvent len = %d; want %d", len(m), wantKeys)
				}
			}
		})
	}
}

func BenchmarkPromGather(b *testing.B) {
	for _, devices := range []int{20, 100} {
		b.Run(fmt.Sprintf("%dx100", devices), func(b *testing.B) {
			r, total := promGatherFixture(devices, 100)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if _, err := r.Gather(); err != nil {
					b.Fatal(err)
				}
			}
			b.ReportMetric(float64(total), "series/scrape")
		})
	}
}
