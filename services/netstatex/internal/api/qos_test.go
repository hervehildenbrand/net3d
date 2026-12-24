package api

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func qosFixtureStore() (*state.Store, *Journal) {
	j := NewJournal(64)
	st := state.New(state.Options{
		StaleAfter:           5 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, j)

	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.1:6030",
		Domains: []semantic.Domain{semantic.DomainQoS},
	})
	st.AddDevice(state.Device{
		Name: "acx1", Platform: "juniper-junos-acx", Address: "192.0.2.2:32767",
		Domains: []semantic.Domain{semantic.DomainInterface},
	})

	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueTransmitPkts, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 10, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedOctets, Uint: 1000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueWREDDroppedPkts, Uint: 1, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueECNMarkedPkts, Uint: 2, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueMaxLenBytes, Uint: 4096, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCRxPausePkts, Uint: 100, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCTxPausePkts, Uint: 200, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCWatchdogDetected, Uint: 0, DeviceTS: t0, RecvTS: t0},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 70, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedOctets, Uint: 7000, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueWREDDroppedPkts, Uint: 4, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueECNMarkedPkts, Uint: 11, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueMaxLenBytes, Uint: 8192, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCRxPausePkts, Uint: 400, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCTxPausePkts, Uint: 500, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "3", Field: semantic.QoSPFCWatchdogDetected, Uint: 1, DeviceTS: t1, RecvTS: t1},
	})
	return st, j
}

func TestREST_qos_endpointsAndNotFound(t *testing.T) {
	st, j := qosFixtureStore()
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/qos")
	if code != 200 {
		t.Fatalf("/api/v1/qos: code=%d body=%s", code, body)
	}
	var all []DeviceQoSDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 1 || all[0].Device != "eos1" {
		t.Fatalf("all=%+v err=%v", all, err)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/qos")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/qos: code=%d body=%s", code, body)
	}
	var devDTO DeviceQoSDTO
	if err := json.Unmarshal([]byte(body), &devDTO); err != nil {
		t.Fatal(err)
	}
	if devDTO.TotalDroppedPkts == nil || *devDTO.TotalDroppedPkts != 70 ||
		devDTO.TotalDroppedPps == nil || *devDTO.TotalDroppedPps != 2.0 ||
		devDTO.QueuesWithDrops != 1 || devDTO.InterfacesWithDrops != 1 ||
		len(devDTO.Queues) != 1 || len(devDTO.PFC) != 1 {
		t.Fatalf("eos1 QoS DTO = %+v", devDTO)
	}

	code, body = get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet1/qos")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/interfaces/Ethernet1/qos: code=%d body=%s", code, body)
	}
	var ifDTO InterfaceQoSDTO
	if err := json.Unmarshal([]byte(body), &ifDTO); err != nil || ifDTO.Interface != "Ethernet1" || len(ifDTO.Queues) != 1 || len(ifDTO.PFC) != 1 {
		t.Fatalf("iface QoS DTO = %+v err=%v", ifDTO, err)
	}

	// Disabled domain device -> 404 DOMAIN_NOT_ENABLED, unknown device -> 404, unknown interface -> 404.
	if code, body = get(t, h, "/api/v1/devices/acx1/qos"); code != 404 || !strings.Contains(body, "DOMAIN_NOT_ENABLED") {
		t.Errorf("disabled device /qos: code=%d body=%s, want 404 DOMAIN_NOT_ENABLED", code, body)
	}
	if code, body = get(t, h, "/api/v1/devices/acx1/interfaces/et-0%2F0%2F0/qos"); code != 404 || !strings.Contains(body, "DOMAIN_NOT_ENABLED") {
		t.Errorf("disabled device /interfaces/.../qos: code=%d body=%s, want 404 DOMAIN_NOT_ENABLED", code, body)
	}
	if code, _ = get(t, h, "/api/v1/devices/nope/qos"); code != 404 {
		t.Errorf("unknown device /qos: code=%d, want 404", code)
	}
	if code, _ = get(t, h, "/api/v1/devices/eos1/interfaces/Ethernet99/qos"); code != 404 {
		t.Errorf("unknown iface /qos: code=%d, want 404", code)
	}
}

func TestREST_qos_dropsOnlyFilterAndQueuesTotal(t *testing.T) {
	st, j := qosFixtureStore()
	// Add an idle zero-drop queue and an idle zero-pause PFC priority.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet2", NeighborKey: "0", Field: semantic.QoSQueueTransmitPkts, Uint: 5000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet2", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet2", NeighborKey: "0", Field: semantic.QoSQueueMaxLenBytes, Uint: 512, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet2", NeighborKey: "4", Field: semantic.QoSPFCRxPausePkts, Uint: 0, DeviceTS: t0, RecvTS: t0},
	})
	h := NewREST(st, "1.2.3", nil, j)

	code, body := get(t, h, "/api/v1/qos")
	if code != 200 {
		t.Fatalf("/api/v1/qos: code=%d body=%s", code, body)
	}
	var all []DeviceQoSDTO
	if err := json.Unmarshal([]byte(body), &all); err != nil || len(all) != 1 {
		t.Fatalf("all=%+v err=%v", all, err)
	}
	if all[0].QueuesTotal != 2 || len(all[0].Queues) != 2 || len(all[0].PFC) != 2 {
		t.Fatalf("full /qos: total=%d queues=%d pfc=%d, want 2/2/2", all[0].QueuesTotal, len(all[0].Queues), len(all[0].PFC))
	}

	code, body = get(t, h, "/api/v1/qos?drops_only=true")
	if code != 200 {
		t.Fatalf("/api/v1/qos?drops_only=true: code=%d body=%s", code, body)
	}
	var filtered []DeviceQoSDTO
	if err := json.Unmarshal([]byte(body), &filtered); err != nil || len(filtered) != 1 {
		t.Fatalf("filtered=%+v err=%v", filtered, err)
	}
	if filtered[0].QueuesTotal != 2 || filtered[0].QueuesWithDrops != 1 ||
		len(filtered[0].Queues) != 1 || filtered[0].Queues[0].Interface != "Ethernet1" ||
		len(filtered[0].PFC) != 1 || filtered[0].PFC[0].Interface != "Ethernet1" {
		t.Fatalf("drops_only /qos = %+v, want QueuesTotal=2 QueuesWithDrops=1 1 active queue + 1 active PFC", filtered[0])
	}

	code, body = get(t, h, "/api/v1/devices/eos1/qos?drops_only=true")
	if code != 200 {
		t.Fatalf("/api/v1/devices/eos1/qos?drops_only=true: code=%d body=%s", code, body)
	}
	var devFiltered DeviceQoSDTO
	if err := json.Unmarshal([]byte(body), &devFiltered); err != nil ||
		devFiltered.QueuesTotal != 2 || len(devFiltered.Queues) != 1 || len(devFiltered.PFC) != 1 {
		t.Fatalf("device drops_only = %+v err=%v", devFiltered, err)
	}
}

func TestWS_qos_snapshotAndLiveUpdates(t *testing.T) {
	hub, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "eos1", Platform: "arista-eos", Address: "192.0.2.10:6030",
		Domains: []semantic.Domain{semantic.DomainQoS},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 5, DeviceTS: t0, RecvTS: t0},
	})

	if hub.HasDomainSubscribers(semantic.DomainQoS) {
		t.Fatal("HasDomainSubscribers(qos) = true before any WS client subscribed")
	}

	ws := dial(t, srv)
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"qos.*"}, "snapshot": true}})
	if ack := ws.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("expected subscribed with 2 metrics, got %+v", ack)
	}
	if !hub.HasDomainSubscribers(semantic.DomainQoS) {
		t.Fatal("HasDomainSubscribers(qos) = false while WS client subscribed to qos.*")
	}
	snap := ws.readUntil(func(m msg) bool { return m["type"] == "qos_update" && m["snapshot"] == true })
	if snap["device"] != "eos1" || snap["telemetry_state"] != "LIVE" || snap["qos"] == nil {
		t.Fatalf("unexpected qos snapshot: %+v", snap)
	}

	t1 := t0.Add(30 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 35, DeviceTS: t1, RecvTS: t1},
	})
	live := ws.readUntil(func(m msg) bool { return m["type"] == "qos_update" && m["snapshot"] == nil })
	qosObj := live["qos"].(map[string]any)
	if qosObj["total_dropped_pkts"] != float64(35) || qosObj["total_dropped_pps"] != float64(1) {
		t.Fatalf("unexpected live qos update: %+v", qosObj)
	}

	// Re-subscribing without qos.* clears the domain subscriber counter.
	ws.send(map[string]any{"subscribe": map[string]any{"devices": []string{"eos1"}, "metrics": []string{"pipeline.*"}}})
	if ack := ws.readUntil(func(m msg) bool { return m["type"] == "subscribed" }); ack["type"] != "subscribed" {
		t.Fatalf("expected re-subscribe ack, got %+v", ack)
	}
	if hub.HasDomainSubscribers(semantic.DomainQoS) {
		t.Fatal("HasDomainSubscribers(qos) = true after client unsubscribed from qos.*")
	}
	if !hub.HasDomainSubscribers(semantic.DomainPipeline) {
		t.Fatal("HasDomainSubscribers(pipeline) = false after client subscribed to pipeline.*")
	}

	// Verify eventMapCap matches encodeEvent exact key count.
	sub := &subscription{domains: map[semantic.Domain]bool{semantic.DomainQoS: true}}
	qSnap, _ := st.QoS("eos1")
	for _, isSnap := range []bool{false, true} {
		q := queued{ev: state.Event{Kind: state.QoSUpdate, Device: "eos1", At: t1, QoS: &qSnap}, snapshot: isSnap}
		if got, want := len(encodeEvent(q, sub)), eventMapCap(q, sub); got != want {
			t.Errorf("snapshot=%v: len(encodeEvent)=%d != eventMapCap=%d", isSnap, got, want)
		}
	}
}

func TestJournal_qos_onlyPFCWatchdogTransitions(t *testing.T) {
	st, j := qosFixtureStore()
	page := j.Since(0, "eos1", 100)
	var qosEntries []Entry
	for _, e := range page.Events {
		if e.Type == "qos" {
			qosEntries = append(qosEntries, e)
		}
	}
	if len(qosEntries) != 1 {
		t.Fatalf("qos journal entries = %+v, want exactly 1 PFC watchdog transition", qosEntries)
	}
	e := qosEntries[0]
	if e.Interface != "Ethernet1" || e.NeighborID != "3" || e.Field != "pfc_watchdog_detected" || e.From != "0" || e.To != "1" {
		t.Fatalf("unexpected qos journal entry: %+v", e)
	}

	// Routine queue drop counter tick must emit 0 additional journal entries.
	t2 := t0.Add(60 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 500, DeviceTS: t2, RecvTS: t2},
	})
	page2 := j.Since(page.Newest, "eos1", 100)
	for _, ev := range page2.Events {
		if ev.Type == "qos" {
			t.Fatalf("routine queue counter tick emitted journal entry: %+v", ev)
		}
	}
}

func TestProm_qos_seriesAndNilSuppression(t *testing.T) {
	st, _ := qosFixtureStore()
	// Add a second queue with only dropped_pkts (all optional/rate fields nil) to test nil suppression,
	// plus an idle zero-drop queue and zero-pause PFC to verify idle series suppression.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet2", NeighborKey: "1", Field: semantic.QoSQueueDroppedPkts, Uint: 3, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet3", NeighborKey: "0", Field: semantic.QoSQueueTransmitPkts, Uint: 10000, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet3", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 0, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet3", NeighborKey: "0", Field: semantic.QoSQueueMaxLenBytes, Uint: 512, DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainQoS, Device: "eos1", Interface: "Ethernet3", NeighborKey: "4", Field: semantic.QoSPFCRxPausePkts, Uint: 0, DeviceTS: t0, RecvTS: t0},
	})

	reg := prometheus.NewRegistry()
	reg.MustRegister(NewCollector(st, nil))

	want := `
		# HELP network_qos_pfc_rx_pause_packets_total Cumulative PFC pause frames received per priority.
		# TYPE network_qos_pfc_rx_pause_packets_total counter
		network_qos_pfc_rx_pause_packets_total{device="eos1",interface="Ethernet1",priority="3"} 400
		# HELP network_qos_pfc_tx_pause_packets_total Cumulative PFC pause frames transmitted per priority.
		# TYPE network_qos_pfc_tx_pause_packets_total counter
		network_qos_pfc_tx_pause_packets_total{device="eos1",interface="Ethernet1",priority="3"} 500
		# HELP network_qos_pfc_watchdog_detected_total Cumulative PFC watchdog storm detections per priority.
		# TYPE network_qos_pfc_watchdog_detected_total counter
		network_qos_pfc_watchdog_detected_total{device="eos1",interface="Ethernet1",priority="3"} 1
		# HELP network_qos_queue_dropped_bytes_total Cumulative output queue dropped bytes.
		# TYPE network_qos_queue_dropped_bytes_total counter
		network_qos_queue_dropped_bytes_total{device="eos1",interface="Ethernet1",queue="0"} 7000
		# HELP network_qos_queue_dropped_packets_per_second Current output queue packet drop rate.
		# TYPE network_qos_queue_dropped_packets_per_second gauge
		network_qos_queue_dropped_packets_per_second{device="eos1",interface="Ethernet1",queue="0"} 2
		# HELP network_qos_queue_dropped_packets_total Cumulative output queue dropped packets.
		# TYPE network_qos_queue_dropped_packets_total counter
		network_qos_queue_dropped_packets_total{device="eos1",interface="Ethernet1",queue="0"} 70
		network_qos_queue_dropped_packets_total{device="eos1",interface="Ethernet2",queue="1"} 3
		# HELP network_qos_queue_ecn_marked_packets_total Cumulative output queue ECN-marked packets.
		# TYPE network_qos_queue_ecn_marked_packets_total counter
		network_qos_queue_ecn_marked_packets_total{device="eos1",interface="Ethernet1",queue="0"} 11
		# HELP network_qos_queue_max_length_bytes Maximum observed output queue buffer depth in bytes.
		# TYPE network_qos_queue_max_length_bytes gauge
		network_qos_queue_max_length_bytes{device="eos1",interface="Ethernet1",queue="0"} 8192
		# HELP network_qos_queue_wred_dropped_packets_total Cumulative output queue WRED-dropped packets.
		# TYPE network_qos_queue_wred_dropped_packets_total counter
		network_qos_queue_wred_dropped_packets_total{device="eos1",interface="Ethernet1",queue="0"} 4
		# HELP network_qos_queues_total Total output queues tracked on a device.
		# TYPE network_qos_queues_total gauge
		network_qos_queues_total{device="eos1"} 3
	`
	if err := testutil.GatherAndCompare(reg, strings.NewReader(want),
		"network_qos_queues_total",
		"network_qos_queue_dropped_packets_total",
		"network_qos_queue_dropped_packets_per_second",
		"network_qos_queue_dropped_bytes_total",
		"network_qos_queue_wred_dropped_packets_total",
		"network_qos_queue_ecn_marked_packets_total",
		"network_qos_queue_max_length_bytes",
		"network_qos_pfc_rx_pause_packets_total",
		"network_qos_pfc_tx_pause_packets_total",
		"network_qos_pfc_watchdog_detected_total",
	); err != nil {
		t.Fatal(err)
	}
}
