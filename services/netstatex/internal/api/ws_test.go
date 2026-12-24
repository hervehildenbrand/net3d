package api

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

type msg = map[string]any

type wsClient struct {
	t    *testing.T
	conn *websocket.Conn
	// held keeps messages that were read while searching for a different one. The
	// hub coalesces per entity and flushes a map, so the order between entities is
	// randomized per run; without this, a search would discard a message a later
	// search still needs.
	held []msg
}

func newHubServer(t *testing.T) (*Hub, *state.Store, *httptest.Server) {
	t.Helper()
	var hub *Hub
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second, LLDPInterval: 30 * time.Second, LLDPRemovedRetention: 10 * time.Minute},
		state.SinkFunc(func(e state.Event) { hub.Publish(e) }))
	hub = NewHub(st, nil)
	fill(st)
	srv := httptest.NewServer(hub.Handler())
	t.Cleanup(srv.Close)
	t.Cleanup(hub.Close)
	return hub, st, srv
}

// fill mirrors fixtureStore for a store that already has a sink.
func fill(st *state.Store) {
	cap1G := func(s string) (uint64, bool) { return 1_000_000_000, s == "SPEED_1GB" }
	st.AddDevice(state.Device{Name: "lab-arista", Platform: "arista-eos", Address: "192.0.2.1:6030", Capacity: cap1G, PerInterfaceStaleness: true,
		Domains: []semantic.Domain{semantic.DomainInterface, semantic.DomainLLDP, semantic.DomainOptics, semantic.DomainISIS}})
	st.AddDevice(state.Device{Name: "leaf02", Platform: "openconfig", Address: "192.0.2.2:6030", Capacity: cap1G})
	sampleAt(st, "Management1", 1000, 500, 0)
	sampleAt(st, "Management1", 463_500, 150_500, 1)
	st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.PortSpeed, Str: "SPEED_1GB", DeviceTS: t0, RecvTS: t0}})
	l := func(f semantic.Field, s string) semantic.Observation {
		return semantic.Observation{Domain: semantic.DomainLLDP, Device: "lab-arista", Interface: "Management1", NeighborKey: "3", Field: f, Str: s, DeviceTS: t0, RecvTS: t0.Add(2 * time.Second)}
	}
	st.Apply([]semantic.Observation{l(semantic.LLDPChassisID, "00:00:5e:00:53:5c"), l(semantic.LLDPPortID, "Ethernet1/21"), l(semantic.LLDPSystemName, "oob-switch01")})
}

func sampleAt(st *state.Store, iface string, rx, tx uint64, sec int) {
	ts := t0.Add(time.Duration(sec) * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: iface, Field: semantic.RxOctets, Uint: rx, DeviceTS: ts, RecvTS: ts},
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: iface, Field: semantic.TxOctets, Uint: tx, DeviceTS: ts, RecvTS: ts},
	})
}

func dial(t *testing.T, srv *httptest.Server) *wsClient {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/stream", nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	return &wsClient{t: t, conn: conn}
}

func (c *wsClient) send(v any) {
	c.t.Helper()
	b, _ := json.Marshal(v)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.conn.Write(ctx, websocket.MessageText, b); err != nil {
		c.t.Fatal(err)
	}
}

// readDeadline is generous because these helpers assert on message content, never
// on latency, and the race detector on a loaded machine can delay the writer.
const readDeadline = 10 * time.Second

func (c *wsClient) read() msg {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), readDeadline)
	defer cancel()
	_, b, err := c.conn.Read(ctx)
	if err != nil {
		c.t.Fatalf("read: %v", err)
	}
	var m msg
	if err := json.Unmarshal(b, &m); err != nil {
		c.t.Fatalf("bad JSON %q: %v", b, err)
	}
	if m["schema_version"] != "1" {
		c.t.Fatalf("missing schema_version: %v", m)
	}
	return m
}

// readUntil returns the first message matching pred, searching messages already
// held from earlier calls before reading new ones. Non-matching messages are kept,
// never discarded, because the order between entities is not deterministic.
func (c *wsClient) readUntil(pred func(msg) bool) msg {
	c.t.Helper()
	for i, m := range c.held {
		if pred(m) {
			c.held = append(c.held[:i], c.held[i+1:]...)
			return m
		}
	}
	deadline := time.Now().Add(readDeadline)
	for time.Now().Before(deadline) {
		m := c.read()
		if pred(m) {
			return m
		}
		c.held = append(c.held, m)
	}
	c.t.Fatal("expected message not received")
	return nil
}

func subscribe(devices []string, metrics []string, snapshot bool, minInterval int) msg {
	return msg{"subscribe": msg{"devices": devices, "metrics": metrics, "snapshot": snapshot, "min_interval_ms": minInterval}}
}

func TestWS_subscribeAckSnapshotThenDeltas(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"*"}, []string{"interface.rx_bps", "interface.state", "lldp.neighbor"}, true, 0))
	ack := c.read()
	if ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 3 {
		t.Fatalf("ack = %v", ack)
	}
	snap := c.readUntil(func(m msg) bool { return m["type"] == "interface_update" && m["interface"] == "Management1" })
	if snap["snapshot"] != true || snap["rx_bps"] != 3700000.0 || snap["oper_state"] != "UP" || snap["telemetry_state"] != "LIVE" || snap["device"] != "lab-arista" {
		t.Fatalf("snapshot = %v", snap)
	}
	if _, has := snap["tx_bps"]; has {
		t.Fatalf("unrequested metric leaked: %v", snap)
	}
	if _, has := snap["timestamp"]; !has {
		t.Fatalf("missing timestamp: %v", snap)
	}
	n := c.readUntil(func(m msg) bool { return m["type"] == "lldp_update" })
	if n["neighbor_id"] != "00:00:5e:00:53:5c|Ethernet1/21" || n["neighbor_state"] != "PRESENT" || n["snapshot"] != true || n["neighbor"].(msg)["remote_system_name"] != "oob-switch01" {
		t.Fatalf("lldp snapshot = %v", n)
	}
	sampleAt(st, "Management1", 1_463_500, 150_500, 2) // +8 Mbps in one second
	d := c.readUntil(func(m msg) bool { return m["type"] == "interface_update" && m["snapshot"] == nil })
	if d["rx_bps"] != 8000000.0 || d["interface"] != "Management1" {
		t.Fatalf("delta = %v", d)
	}
}

func TestWS_filtersByDeviceAndMetricDomain(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"leaf02"}, []string{"lldp.*"}, false, 0))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	sampleAt(st, "Management1", 2_000_000, 150_500, 2) // lab-arista: filtered out
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	if _, _, err := c.conn.Read(ctx); err == nil {
		t.Fatal("received an update for a device or domain that was not subscribed")
	}
}

func TestWS_coalescesBurstIntoLatestValue(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"interface.rx_bps"}, false, 300))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	for i := 2; i < 102; i++ {
		sampleAt(st, "Management1", uint64(463_500+i*1000), 150_500, i)
	}
	first := c.readUntil(func(m msg) bool { return m["type"] == "interface_update" })
	// The next flush, if any, arrives after min_interval; a full burst must not produce 100 messages.
	count := 1
	deadline := time.Now().Add(700 * time.Millisecond)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
		_, _, err := c.conn.Read(ctx)
		cancel()
		if err != nil {
			break
		}
		count++
	}
	if count > 3 {
		t.Fatalf("burst of 100 updates produced %d messages", count)
	}
	if first["rx_bps"] == nil {
		t.Fatalf("first = %v", first)
	}
}

func TestWS_invalidSubscribeIsReported(t *testing.T) {
	_, _, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"*"}, []string{"interface.nope"}, false, 0))
	if e := c.read(); e["type"] != "error" || e["code"] != "INVALID_REQUEST" {
		t.Fatalf("error = %v", e)
	}
	c.send(subscribe([]string{"ghost"}, []string{"interface.rx_bps"}, false, 0))
	if e := c.read(); e["type"] != "error" || !strings.Contains(e["message"].(string), "ghost") {
		t.Fatalf("error = %v", e)
	}
	c.send(msg{"hello": 1})
	if e := c.read(); e["type"] != "error" {
		t.Fatalf("error = %v", e)
	}
}

func TestWS_slowClientNeverBlocksPublish(t *testing.T) {
	hub, st, srv := newHubServer(t)
	slow := dial(t, srv)
	slow.send(subscribe([]string{"*"}, []string{"interface.*"}, false, 0))
	_ = slow.read() // ack; from now on the slow client never reads
	fast := dial(t, srv)
	fast.send(subscribe([]string{"*"}, []string{"interface.rx_bps"}, false, 0))
	_ = fast.read()
	start := time.Now()
	for i := 2; i < 5002; i++ {
		sampleAt(st, "Management1", uint64(463_500+i*1000), 150_500, i)
	}
	if el := time.Since(start); el > 2*time.Second {
		t.Fatalf("5000 publishes took %v with a stalled client", el)
	}
	if m := fast.readUntil(func(m msg) bool { return m["type"] == "interface_update" }); m["rx_bps"] == nil {
		t.Fatalf("fast client starved: %v", m)
	}
	if hub.Clients() != 2 {
		t.Fatalf("clients = %d", hub.Clients())
	}
}

// stallClient subscribes a client to large interface descriptions, then publishes
// about 32 MB of them while the client does not read, so the hub's write stalls.
func stallClient(t *testing.T) (*Hub, *wsClient) {
	t.Helper()
	hub, st, srv := newHubServer(t)
	hub.writeTimeout = 300 * time.Millisecond // before any client: no write loop reads it yet
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"interface.description"}, false, 0))
	_ = c.read() // ack; from now on the client does not read
	big := strings.Repeat("x", 16_000)
	for i := 0; i < 2000; i++ {
		st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: fmt.Sprintf("Ethernet%d", i), Field: semantic.Description, Str: big, DeviceTS: t0, RecvTS: t0}})
	}
	return hub, c
}

func TestWS_stalledClient_readsAgain_getsTryAgainLater(t *testing.T) {
	hub, c := stallClient(t)
	time.Sleep(3 * hub.writeTimeout) // the hub's write stays blocked past writeTimeout
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var err error
	for err == nil {
		_, _, err = c.conn.Read(ctx)
	}
	if websocket.CloseStatus(err) != websocket.StatusTryAgainLater {
		t.Fatalf("close status = %v (%v)", websocket.CloseStatus(err), err)
	}
}

func TestWS_stalledClient_neverReads_isDroppedWithinBound(t *testing.T) {
	hub, _ := stallClient(t)
	// writeTimeout, then at most coder/websocket's 5 s bound on writing the close frame.
	deadline := time.Now().Add(hub.writeTimeout + 7*time.Second)
	for hub.Clients() != 0 {
		if time.Now().After(deadline) {
			t.Fatalf("stalled client still connected after %v", hub.writeTimeout+7*time.Second)
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestWS_removedInterfaceAndDeviceUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"interface.rx_bps"}, false, 0))
	_ = c.read()
	st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Delete: true, RecvTS: t0.Add(3 * time.Second)}})
	m := c.readUntil(func(m msg) bool { return m["type"] == "interface_update" })
	if m["removed"] != true || m["interface"] != "Management1" {
		t.Fatalf("removed = %v", m)
	}
	st.Tick(t0.Add(time.Hour))
	d := c.readUntil(func(m msg) bool { return m["type"] == "device_update" })
	if d["telemetry"].(msg)["interface"].(msg)["state"] != "STALE" {
		t.Fatalf("device_update = %v", d)
	}
}

func TestHub_CloseSendsGoingAway(t *testing.T) {
	hub, _, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"*"}, []string{"interface.rx_bps"}, false, 0))
	_ = c.read()
	hub.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, _, err := c.conn.Read(ctx)
	if websocket.CloseStatus(err) != websocket.StatusGoingAway {
		t.Fatalf("close status = %v (%v)", websocket.CloseStatus(err), err)
	}
	if hub.Clients() != 0 {
		t.Fatalf("clients = %d", hub.Clients())
	}
}

func TestInterfaceDTO_timesAreUTC(t *testing.T) {
	loc := time.FixedZone("CEST", 2*3600)
	i := state.InterfaceState{LastUpdate: time.Date(2026, 9, 2, 2, 0, 0, 0, loc), DeviceTS: time.Date(2026, 9, 2, 1, 21, 0, 0, loc)}
	b, _ := json.Marshal(interfaceDTO(i))
	if !strings.Contains(string(b), `"last_update":"2026-09-02T00:00:00Z"`) || !strings.Contains(string(b), `"device_timestamp":"2026-09-01T23:21:00Z"`) {
		t.Fatalf("times not UTC: %s", b)
	}
}

func TestWS_interfaceMetadataMetrics(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"interface.description", "interface.mtu", "interface.type", "interface.carrier_transitions"}, false, 0))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.Description, Str: "oob uplink", DeviceTS: t0, RecvTS: t0.Add(3 * time.Second)},
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.IfType, Str: "ethernetCsmacd", DeviceTS: t0, RecvTS: t0.Add(3 * time.Second)},
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.CarrierTransitions, Uint: 2, DeviceTS: t0, RecvTS: t0.Add(3 * time.Second)},
	})
	// The envelope's own "type" names the message kind; the interface type
	// therefore travels as if_type, and subscribing to it must not clobber it.
	m := c.readUntil(func(m msg) bool { return m["interface"] == "Management1" && m["description"] == "oob uplink" })
	if m["type"] != "interface_update" || m["if_type"] != "ethernetCsmacd" || m["carrier_transitions"] != 2.0 || m["mtu"] != nil {
		t.Fatalf("update = %v", m)
	}
	if _, has := m["rx_bps"]; has {
		t.Fatalf("unrequested metric leaked: %v", m)
	}
}

// TestWS_metricMapsAgree guards every interface projection against drifting from
// semantic.Metrics or colliding with WebSocket message envelope keys.
func TestWS_metricMapsAgree(t *testing.T) {
	seenJSON := make(map[string]string, len(interfaceProjections))
	for name, p := range interfaceProjections {
		if p.jsonName == "" {
			t.Errorf("%s: missing jsonName", name)
		}
		if p.extract == nil {
			t.Errorf("%s: nil extract", name)
		}
		md, ok := semantic.Lookup(name)
		if !ok {
			t.Errorf("%s: not registered in semantic.Metrics", name)
		} else if md.Domain != semantic.DomainInterface {
			t.Errorf("%s: domain = %q; want %q", name, md.Domain, semantic.DomainInterface)
		}
		if prev, dup := seenJSON[p.jsonName]; dup {
			t.Errorf("%s: duplicate json name %q (already used by %s)", name, p.jsonName, prev)
		}
		seenJSON[p.jsonName] = name
		// A field that shares a key with the envelope would overwrite it.
		switch p.jsonName {
		case "schema_version", "type", "device", "interface", "timestamp", "snapshot", "removed", "telemetry_state", "rate_state":
			t.Errorf("%s: json name %q collides with the message envelope", name, p.jsonName)
		}
	}
	for _, md := range semantic.Metrics {
		if md.Domain == semantic.DomainInterface {
			if _, ok := interfaceProjections[md.Name]; !ok {
				t.Errorf("%s: registered interface metric missing from interfaceProjections", md.Name)
			}
		}
	}
}

func TestWS_opticsSnapshotAndUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	op := func(f semantic.Field, ch int, s string, fl float64, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainOptics, Device: "lab-arista", Interface: "Ethernet53", Field: f, Extra: &semantic.Scope{Channel: ch}, Str: s, Float: fl, DeviceTS: ts, RecvTS: ts}
	}
	st.Apply([]semantic.Observation{op(semantic.OpticPresent, 0, "PRESENT", 0, 1), op(semantic.OpticRxPower, 0, "", -1.25, 1)})
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"optics.*"}, true, 0))
	if ack := c.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("ack = %v", ack)
	}
	snap := c.readUntil(func(m msg) bool { return m["type"] == "optic_update" })
	if snap["snapshot"] != true || snap["interface"] != "Ethernet53" || snap["present"] != true || snap["transceiver"].(msg)["channels"].([]any)[0].(msg)["rx_power_dbm"] != -1.25 {
		t.Fatalf("snapshot = %v", snap)
	}
	st.Apply([]semantic.Observation{op(semantic.OpticPresent, 0, "NOT_PRESENT", 0, 2)})
	rm := c.readUntil(func(m msg) bool { return m["type"] == "optic_update" && m["snapshot"] == nil })
	if rm["removed"] != true || rm["interface"] != "Ethernet53" {
		t.Fatalf("removal = %v", rm)
	}
}

func TestWS_isisSnapshotAndUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	adj := func(f semantic.Field, s string, sec int) semantic.Observation {
		ts := t0.Add(time.Duration(sec) * time.Second)
		return semantic.Observation{Domain: semantic.DomainISIS, Device: "lab-arista", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2}, Field: f, Str: s, DeviceTS: ts, RecvTS: ts}
	}
	st.Apply([]semantic.Observation{adj(semantic.ISISAdjState, "UP", 4)})
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"isis.*"}, true, 0))
	if ack := c.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("ack = %v", ack)
	}
	snap := c.readUntil(func(m msg) bool { return m["type"] == "isis_update" })
	if snap["snapshot"] != true || snap["system_id"] != "0000.0000.0001" || snap["adjacency_state"] != "UP" {
		t.Fatalf("snapshot = %v", snap)
	}
	st.Apply([]semantic.Observation{{Domain: semantic.DomainISIS, Device: "lab-arista", Interface: "et-0/0/1", NeighborKey: "0000.0000.0001", Extra: &semantic.Scope{Level: 2}, Delete: true, RecvTS: t0.Add(5 * time.Second)}})
	rm := c.readUntil(func(m msg) bool { return m["type"] == "isis_update" && m["snapshot"] == nil })
	if rm["adjacency_state"] != "REMOVED" || rm["change"] != "disappeared" {
		t.Fatalf("removal = %v", rm)
	}
}

func TestWS_removedDevice(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"*"}, []string{"interface.state"}, false, 0))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	st.RemoveDevice("leaf02", t0.Add(5*time.Second))
	m := c.readUntil(func(m msg) bool { return m["type"] == "device_update" && m["device"] == "leaf02" })
	if m["removed"] != true {
		t.Fatalf("removed device message = %v", m)
	}
	if _, has := m["telemetry"]; has {
		t.Fatalf("a removed device has no telemetry to report: %v", m)
	}
}

// TestWS_removedDeviceDropsPendingUpdates guards against a batching client
// (min_interval_ms) seeing a device's interface update in the same or a later
// flush after that device's removed message: once a device is gone there is
// nothing further to report about it, matching docs/api.md.
func TestWS_removedDeviceDropsPendingUpdates(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"*"}, []string{"interface.rx_bps"}, false, 400))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	// First flush happens immediately (lastFlush is zero); read it so lastFlush
	// is set and the next updates batch inside the 400 ms window instead of
	// each flushing on their own.
	sampleAt(st, "Management1", 1_463_500, 150_500, 2)
	_ = c.readUntil(func(m msg) bool { return m["type"] == "interface_update" })
	// Queue an interface update, then remove the device before the window's
	// flush: both entries land in pending together.
	sampleAt(st, "Management1", 2_463_500, 150_500, 3)
	st.RemoveDevice("lab-arista", t0.Add(5*time.Second))
	_ = c.readUntil(func(m msg) bool {
		return m["type"] == "device_update" && m["device"] == "lab-arista" && m["removed"] == true
	})
	for _, m := range c.held {
		if m["device"] == "lab-arista" {
			t.Fatalf("message for removed device already queued: %v", m)
		}
	}
	deadline := time.Now().Add(500 * time.Millisecond)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
		_, b, err := c.conn.Read(ctx)
		cancel()
		if err != nil {
			continue
		}
		var m msg
		if err := json.Unmarshal(b, &m); err != nil {
			t.Fatalf("bad JSON %q: %v", b, err)
		}
		if m["device"] == "lab-arista" {
			t.Fatalf("message for removed device after its removed message: %v", m)
		}
	}
}

// TestWS_snapshotDoesNotOverwriteConcurrentRemoveDevice pins both race windows
// between wsConn.snapshot and a concurrent Store.RemoveDevice (e.g. SIGHUP reload):
//  1. RemoveDevice removes a later device after store.Devices() listed it, before
//     snapshot reaches it -> removed:true must NOT be overwritten by a snapshot
//     device_update.
//  2. RemoveDevice removes the device currently being snapshotted mid-domain ->
//     stale snapshot domain frames must NOT be enqueued after removed:true.
func TestWS_snapshotDoesNotOverwriteConcurrentRemoveDevice(t *testing.T) {
	var hub *Hub
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second},
		state.SinkFunc(func(e state.Event) { hub.Publish(e) }))
	hub = NewHub(st, nil)
	st.AddDevice(state.Device{Name: "alpha", Platform: "arista-eos", Address: "192.0.2.1:6030"})
	st.AddDevice(state.Device{Name: "beta", Platform: "arista-eos", Address: "192.0.2.2:6030"})
	st.AddDevice(state.Device{Name: "gamma", Platform: "arista-eos", Address: "192.0.2.3:6030"})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "alpha", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "beta", Interface: "Ethernet2", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "gamma", Interface: "Ethernet3", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
	})

	sub := &subscription{
		all:     true,
		domains: map[semantic.Domain]bool{semantic.DomainInterface: true},
		metrics: map[string]bool{"interface.oper_state": true},
	}
	c := &wsConn{
		hub:     hub,
		pending: make(map[string]queued),
		signal:  make(chan struct{}, 1),
	}
	c.setSubscription(sub)
	hub.mu.Lock()
	hub.clients[c] = struct{}{}
	hub.clientCount.Add(1)
	hub.mu.Unlock()
	t.Cleanup(func() {
		hub.mu.Lock()
		delete(hub.clients, c)
		hub.clientCount.Add(-1)
		hub.mu.Unlock()
		c.clearDomainSubs()
	})

	origIf := snapshotDomain[semantic.DomainInterface]
	t.Cleanup(func() { snapshotDomain[semantic.DomainInterface] = origIf })
	snapshotDomain[semantic.DomainInterface] = func(conn *wsConn, dev string) {
		if dev == "alpha" {
			// Window 1: remove "beta" (already listed by store.Devices()) before snapshot visits it.
			st.RemoveDevice("beta", t0.Add(5*time.Second))
			// Window 2: read "alpha" interfaces before RemoveDevice, remove "alpha",
			// then enqueue the stale interface snapshot frame.
			ifs, _ := conn.hub.store.Interfaces(dev)
			st.RemoveDevice("alpha", t0.Add(6*time.Second))
			for i := range ifs {
				ev := state.Event{Kind: state.InterfaceUpdate, Device: dev, At: ifs[i].LastUpdate, Interface: &ifs[i]}
				conn.enqueue(ev, entityKey(ev), true)
			}
			return
		}
		origIf(conn, dev)
	}

	c.snapshot(sub)

	removed, batch, _, _ := c.take()
	for _, dev := range []string{"alpha", "beta"} {
		q, ok := removed[dev]
		if !ok {
			t.Fatalf("missing device_update for removed device %q; removed=%v batch=%v", dev, removed, batch)
		}
		if !q.ev.Removed || q.snapshot {
			t.Fatalf("device %q entry = {Removed:%v Snapshot:%v}, want {Removed:true Snapshot:false}", dev, q.ev.Removed, q.snapshot)
		}
	}
	for k, q := range batch {
		if q.ev.Device != "gamma" && q.ev.Kind != state.DeviceUpdate {
			t.Fatalf("stale non-device snapshot frame survived RemoveDevice: key=%q queued=%+v", k, q)
		}
	}
	if q, ok := batch["d|gamma"]; !ok || q.ev.Removed || !q.snapshot {
		t.Fatalf("healthy device gamma device_update = (%+v, %v), want snapshot=true removed=false", q, ok)
	}
	if q, ok := batch["i|gamma|Ethernet3"]; !ok || !q.snapshot {
		t.Fatalf("healthy device gamma interface_update = (%+v, %v), want snapshot=true", q, ok)
	}
	// snapDevice/snapInvalidated must be cleared after snapshot completes.
	c.mu.Lock()
	if c.snapDevice != "" || c.snapInvalidated {
		t.Fatalf("after snapshot: snapDevice=%q snapInvalidated=%v, want empty/false", c.snapDevice, c.snapInvalidated)
	}
	c.mu.Unlock()
}

func TestWS_noPortCountersStreamsUnsupported(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"*"}, []string{"interface.state"}, false, 0))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	st.AddDevice(state.Device{Name: "lab-acx", Platform: "juniper-junos-acx", Address: "192.0.2.3:32767", NoPortCounters: true})
	st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "lab-acx", Interface: "xe-0/0/1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0}})
	u := c.readUntil(func(m msg) bool { return m["type"] == "interface_update" && m["interface"] == "xe-0/0/1" })
	if u["rate_state"] != "UNSUPPORTED" || u["telemetry_state"] != "LIVE" {
		t.Fatalf("update = %v", u)
	}
}

func TestHub_publishWithNoClients_skipsHubLock(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	hub := NewHub(st, nil)
	ev := state.Event{
		Kind:      state.InterfaceUpdate,
		Device:    "leaf01",
		At:        t0,
		Interface: &state.InterfaceState{Device: "leaf01", Name: "Ethernet1", OperState: "UP", TelemetryState: state.Live},
	}

	// Hold hub.mu directly; Publish with zero clients must take the lock-free fast path.
	hub.mu.Lock()
	done := make(chan struct{})
	go func() {
		defer close(done)
		hub.Publish(ev)
	}()
	select {
	case <-done:
		hub.mu.Unlock()
	case <-time.After(200 * time.Millisecond):
		hub.mu.Unlock()
		<-done
		t.Fatal("Hub.Publish blocked on hub.mu despite having 0 clients")
	}
}

func dialOrigin(srv *httptest.Server, origin string) (*websocket.Conn, *http.Response, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return websocket.Dial(ctx, "ws"+strings.TrimPrefix(srv.URL, "http")+"/api/v1/stream",
		&websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
}

func TestWS_crossOriginUpgrade_refused(t *testing.T) {
	_, _, srv := newHubServer(t)
	conn, resp, err := dialOrigin(srv, "http://evil.example")
	if err == nil {
		_ = conn.CloseNow()
		t.Fatal("cross-origin upgrade accepted")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("resp = %v, err = %v; want 403", resp, err)
	}
}

func TestWS_sameOriginUpgrade_accepted(t *testing.T) {
	_, _, srv := newHubServer(t)
	conn, _, err := dialOrigin(srv, srv.URL)
	if err != nil {
		t.Fatalf("same-origin upgrade refused: %v", err)
	}
	_ = conn.CloseNow()
}

func TestWS_configuredOriginUpgrade_accepted(t *testing.T) {
	hub, _, srv := newHubServer(t)
	hub.OriginPatterns = []string{"dash.example.net"}
	conn, _, err := dialOrigin(srv, "https://dash.example.net")
	if err != nil {
		t.Fatalf("configured origin refused: %v", err)
	}
	_ = conn.CloseNow()
}

func TestWS_ospfSnapshotAndUpdate(t *testing.T) {
	_, st, srv := newHubServer(t)
	st.AddDevice(state.Device{
		Name: "xr1", Platform: "cisco-iosxr", Address: "192.0.2.1:9339",
		Domains: []semantic.Domain{semantic.DomainOSPF},
	})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0},
	})
	c := dial(t, srv)
	c.send(subscribe([]string{"xr1"}, []string{"ospf.*"}, true, 0))
	if ack := c.read(); ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("ack = %v", ack)
	}
	snap := c.readUntil(func(m msg) bool { return m["type"] == "ospf_update" && m["snapshot"] == true })
	if snap["interface"] != "TenGigE0/0/0/3" || snap["area"] != "10" || snap["neighbor_router_id"] != "192.0.2.5" || snap["adjacency_state"] != "FULL" {
		t.Fatalf("ospf snapshot = %v", snap)
	}
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "10"}, Field: semantic.OSPFAdjState, Str: "DOWN", RecvTS: t0.Add(time.Second)},
	})
	live := c.readUntil(func(m msg) bool {
		return m["type"] == "ospf_update" && m["snapshot"] == nil && m["adjacency_state"] == "DOWN"
	})
	if live["change"] != "changed" {
		t.Fatalf("ospf live update = %v", live)
	}

	// Non-default VRF carries network_instance and does not collide with default VRF in WS coalescing.
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainOSPF, Device: "xr1", Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{NetworkInstance: "VRF_A", Area: "10"}, Field: semantic.OSPFAdjState, Str: "FULL", RecvTS: t0.Add(2 * time.Second)},
	})
	vrfMsg := c.readUntil(func(m msg) bool {
		return m["type"] == "ospf_update" && m["network_instance"] == "VRF_A"
	})
	adj, _ := vrfMsg["adjacency"].(map[string]any)
	if adj["network_instance"] != "VRF_A" || vrfMsg["adjacency_state"] != "FULL" {
		t.Fatalf("vrf ospf update = %v", vrfMsg)
	}

	sub := &subscription{domains: map[semantic.Domain]bool{semantic.DomainOSPF: true}}
	for _, tc := range []struct {
		ni     string
		change string
		snap   bool
	}{
		{"", "", false},
		{"", "appeared", true},
		{"VRF_A", "", false},
		{"VRF_A", "appeared", true},
	} {
		q := queued{
			ev: state.Event{
				Kind: state.OSPFUpdate, Device: "xr1", At: t0, Change: tc.change,
				OSPFAdjacency: &state.OSPFAdjacency{
					Device: "xr1", NetworkInstance: tc.ni, Interface: "TenGigE0/0/0/3",
					Area: "10", NeighborRouterID: "192.0.2.5", State: "FULL", TelemetryState: state.Live,
				},
			},
			snapshot: tc.snap,
		}
		if got, want := len(encodeEvent(q, sub)), eventMapCap(q, sub); got != want {
			t.Errorf("ni=%q change=%q snap=%v: len(encodeEvent)=%d != eventMapCap=%d", tc.ni, tc.change, tc.snap, got, want)
		}
	}
}

func TestWS_eventDomainAndSnapshotTable(t *testing.T) {
	cases := []struct {
		kind state.EventKind
		want semantic.Domain
	}{
		{state.InterfaceUpdate, semantic.DomainInterface},
		{state.LLDPUpdate, semantic.DomainLLDP},
		{state.OpticUpdate, semantic.DomainOptics},
		{state.ISISUpdate, semantic.DomainISIS},
		{state.OSPFUpdate, semantic.DomainOSPF},
		{state.BFDUpdate, semantic.DomainBFD},
		{state.HardwareUpdate, semantic.DomainHardware},
		{state.AlarmUpdate, semantic.DomainAlarms},
		{state.ResourcesUpdate, semantic.DomainResources},
		{state.NTPUpdate, semantic.DomainNTP},
		{state.DeviceUpdate, ""},
		{state.EventKind("unknown"), ""},
	}
	for _, tc := range cases {
		got := eventDomain(tc.kind)
		if got != tc.want {
			t.Errorf("eventDomain(%q) = %q; want %q", tc.kind, got, tc.want)
		}
		if tc.want != "" {
			if snapshotDomain[tc.want] == nil {
				t.Errorf("snapshotDomain[%q] is nil", tc.want)
			}
		}
	}

	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "d1", Platform: "arista-eos", Address: "192.0.2.1:6030"})
	hub := NewHub(st, nil)
	c := &wsConn{hub: hub}

	var req subscribeRequest
	if err := json.Unmarshal([]byte(`{"subscribe":{"devices":["d1"],"metrics":["interface.rx_bps","interface.state","ospf.*"]}}`), &req); err != nil {
		t.Fatal(err)
	}
	sub, _, err := c.buildSubscription(req)
	if err != nil {
		t.Fatalf("buildSubscription: %v", err)
	}
	if !sub.domains[semantic.DomainInterface] || !sub.domains[semantic.DomainOSPF] || len(sub.domains) != 2 {
		t.Fatalf("sub.domains = %v; want {interface, ospf}", sub.domains)
	}
	if len(sub.ifaceFields) != 2 {
		t.Fatalf("len(sub.ifaceFields) = %d; want 2", len(sub.ifaceFields))
	}
	names := map[string]bool{}
	for _, f := range sub.ifaceFields {
		names[f.jsonName] = true
		if f.extract == nil {
			t.Fatalf("ifaceProjection %q has nil extract", f.jsonName)
		}
	}
	if !names["rx_bps"] || !names["oper_state"] {
		t.Fatalf("sub.ifaceFields jsonNames = %v; want rx_bps and oper_state", names)
	}
}

func TestWS_takeSpareRecycleAndBurstCap(t *testing.T) {
	sub := &subscription{all: true, domains: map[semantic.Domain]bool{semantic.DomainInterface: true}}
	c := &wsConn{sub: sub, signal: make(chan struct{}, 1)}

	// Normal batch (<= maxSparePending): take detaches map, putSpare clears and recycles it.
	ev := state.Event{Kind: state.InterfaceUpdate, Device: "d1", At: t0, Interface: &state.InterfaceState{Device: "d1", Name: "Ethernet1"}}
	c.enqueue(ev, entityKey(ev), false)

	var batch map[string]queued
	var gotSub *subscription
	var oversized bool
	_, batch, gotSub, oversized = c.take()
	if len(batch) != 1 || gotSub != sub || oversized {
		t.Fatalf("take() = len %d, sub %v, oversized %v; want 1, non-nil, false", len(batch), gotSub, oversized)
	}
	if len(c.pending) != 0 {
		t.Fatalf("len(c.pending) after take = %d; want 0", len(c.pending))
	}
	c.putSpare(batch, oversized)
	if c.pending == nil && c.spare == nil {
		t.Fatal("expected normal batch map to be recycled into c.pending or c.spare")
	}
	if len(c.pending) != 0 || len(c.spare) != 0 {
		t.Fatalf("recycled map not cleared: pending=%d spare=%d", len(c.pending), len(c.spare))
	}

	// Enqueue while batch is in flight -> putSpare stores recycled map in c.spare,
	// and the next take swaps c.spare back into c.pending.
	c.enqueue(ev, entityKey(ev), false)
	_, b1, _, ov1 := c.take()
	c.enqueue(ev, entityKey(ev), false)
	c.putSpare(b1, ov1)
	if c.spare == nil {
		t.Fatal("expected recycled map in c.spare when c.pending is non-nil")
	}
	_, b2, _, ov2 := c.take()
	if c.pending == nil {
		t.Fatal("expected c.spare to be swapped into c.pending on take")
	}
	if c.spare != nil {
		t.Fatal("expected c.spare to be nil after swap")
	}
	c.putSpare(b2, ov2)

	// Post-burst batch (> maxSparePending): putSpare must drop it so high-water buckets are not retained.
	burst := make(map[string]queued, maxSparePending+1)
	for i := range maxSparePending + 1 {
		burst[fmt.Sprintf("i|d1|Eth%d", i)] = queued{ev: ev}
	}
	c.mu.Lock()
	c.pending = burst
	c.spare = nil
	c.mu.Unlock()

	_, detached, _, ovBurst := c.take()
	if len(detached) != maxSparePending+1 {
		t.Fatalf("len(detached) = %d; want %d", len(detached), maxSparePending+1)
	}
	c.putSpare(detached, ovBurst)
	if c.pending != nil || c.spare != nil {
		t.Fatalf("oversized burst map (%d > %d) was retained instead of dropped", len(detached), maxSparePending)
	}

	// Nil batch is a safe no-op.
	c.putSpare(nil, false)

	// Burst (> maxSparePending) pruned down to <= maxSparePending by RemoveDevice
	// before take() must STILL be dropped because Go delete() never shrinks map buckets.
	for i := range maxSparePending + 1 {
		e := state.Event{Kind: state.InterfaceUpdate, Device: "d1", At: t0, Interface: &state.InterfaceState{Device: "d1", Name: fmt.Sprintf("Eth%d", i)}}
		c.enqueue(e, entityKey(e), false)
	}
	rmEv := state.Event{Kind: state.DeviceUpdate, Device: "d1", At: t0, Removed: true, State: &state.DeviceState{Name: "d1"}}
	c.enqueue(rmEv, entityKey(rmEv), false)
	prunedRemoved, prunedBatch, _, ovPruned := c.take()
	if len(prunedRemoved) != 1 || len(prunedBatch) != 0 || !ovPruned {
		t.Fatalf("after RemoveDevice: removed=%d batch=%d oversized=%v; want 1, 0, true", len(prunedRemoved), len(prunedBatch), ovPruned)
	}
	c.putSpare(prunedBatch, ovPruned)
	if c.pending != nil || c.spare != nil {
		t.Fatalf("oversized burst map pruned by RemoveDevice (len=%d) was retained instead of dropped", len(prunedBatch))
	}

	// Burst (> maxSparePending) pruned down to <= maxSparePending by resubscribe
	// before take() must ALSO be dropped, and the next steady-state batch must recycle cleanly.
	for i := range maxSparePending + 1 {
		e := state.Event{Kind: state.InterfaceUpdate, Device: "d1", At: t0, Interface: &state.InterfaceState{Device: "d1", Name: fmt.Sprintf("Eth%d", i)}}
		c.enqueue(e, entityKey(e), false)
	}
	keepEv := state.Event{Kind: state.InterfaceUpdate, Device: "d2", At: t0, Interface: &state.InterfaceState{Device: "d2", Name: "Eth0"}}
	c.enqueue(keepEv, entityKey(keepEv), false)
	c.setSubscription(&subscription{
		devices: map[string]bool{"d2": true},
		domains: map[semantic.Domain]bool{semantic.DomainInterface: true},
	})
	_, resubBatch, _, ovResub := c.take()
	if len(resubBatch) != 1 || !ovResub {
		t.Fatalf("after resubscribe prune: len=%d oversized=%v; want 1, true", len(resubBatch), ovResub)
	}
	c.putSpare(resubBatch, ovResub)
	if c.pending != nil || c.spare != nil {
		t.Fatalf("oversized burst map pruned by resubscribe (len=%d) was retained instead of dropped", len(resubBatch))
	}

	// Subsequent steady-state batch starts non-oversized and recycles normally.
	c.enqueue(keepEv, entityKey(keepEv), false)
	_, nextBatch, _, ovNext := c.take()
	if len(nextBatch) != 1 || ovNext {
		t.Fatalf("post-burst steady take: len=%d oversized=%v; want 1, false", len(nextBatch), ovNext)
	}
	c.putSpare(nextBatch, ovNext)
	if c.pending == nil {
		t.Fatal("expected post-burst steady map to recycle into c.pending")
	}
}

func TestWS_encodeInterface_exactFieldPresenceAndNulls(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second}, nil)
	st.AddDevice(state.Device{Name: "dev1", Platform: "arista-eos", Address: "192.0.2.1:6030"})
	hub := NewHub(st, nil)
	conn := &wsConn{hub: hub}

	makeSub := func(metrics []string) *subscription {
		t.Helper()
		rawReq, err := json.Marshal(subscribe([]string{"*"}, metrics, false, 0))
		if err != nil {
			t.Fatal(err)
		}
		var req subscribeRequest
		if err := json.Unmarshal(rawReq, &req); err != nil {
			t.Fatal(err)
		}
		sub, _, err := conn.buildSubscription(req)
		if err != nil {
			t.Fatalf("buildSubscription(%v): %v", metrics, err)
		}
		return sub
	}

	encodeRaw := func(q queued, sub *subscription) map[string]json.RawMessage {
		t.Helper()
		m := encodeEvent(q, sub)
		if m == nil {
			t.Fatal("encodeEvent returned nil")
		}
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatalf("json.Marshal: %v", err)
		}
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(b, &raw); err != nil {
			t.Fatalf("json.Unmarshal: %v", err)
		}
		return raw
	}

	assertExactKeys := func(t *testing.T, raw map[string]json.RawMessage, wantKeys []string) {
		t.Helper()
		if len(raw) != len(wantKeys) {
			t.Fatalf("key count = %d, want %d; got keys in %v", len(raw), len(wantKeys), raw)
		}
		for _, k := range wantKeys {
			if _, ok := raw[k]; !ok {
				t.Fatalf("missing required key %q in %v", k, raw)
			}
		}
	}

	capBps := uint64(10_000_000_000)
	mtu := uint64(9214)
	ct := uint64(7)
	lagSpeed := uint64(20_000_000_000)
	minLinks := uint64(1)
	collecting, distributing := true, true
	rxBps, txBps := 1250000.0, 625000.0
	rxUtil, txUtil := 0.125, 0.0625
	rxPps, txPps := 1000.0, 500.0
	rxErr, txErr := 0.0, 0.5
	rxDisc, txDisc := 0.25, 0.0
	rxFCS := 0.1
	rxUni, txUni := 900.0, 450.0
	rxMulti, txMulti := 80.0, 40.0
	rxBcast, txBcast := 20.0, 10.0
	rxPause, txPause := 1.0, 0.0

	fullIface := &state.InterfaceState{
		Device:             "dev1",
		Name:               "Ethernet1",
		OperState:          "UP",
		Description:        "uplink",
		MTU:                &mtu,
		Type:               "ethernetCsmacd",
		CarrierTransitions: &ct,
		AggregateID:        "Port-Channel1",
		LAG: &state.LAG{
			Type:          "LACP",
			SpeedBps:      &lagSpeed,
			MinLinks:      &minLinks,
			Members:       []string{"Ethernet1"},
			ActiveMembers: 1,
			Degraded:      false,
		},
		LACP: &state.LACPState{
			Bundle:       "Port-Channel1",
			SyncState:    "IN_SYNC",
			Activity:     "ACTIVE",
			Collecting:   &collecting,
			Distributing: &distributing,
		},
		CapacityBps:     &capBps,
		RxBps:           &rxBps,
		TxBps:           &txBps,
		RxUtilization:   &rxUtil,
		TxUtilization:   &txUtil,
		RxPps:           &rxPps,
		TxPps:           &txPps,
		RxErrorsRate:    &rxErr,
		TxErrorsRate:    &txErr,
		RxDiscardsRate:  &rxDisc,
		TxDiscardsRate:  &txDisc,
		RxFCSErrorsRate: &rxFCS,
		RxUnicastPps:    &rxUni,
		TxUnicastPps:    &txUni,
		RxMulticastPps:  &rxMulti,
		TxMulticastPps:  &txMulti,
		RxBroadcastPps:  &rxBcast,
		TxBroadcastPps:  &txBcast,
		RxPausePps:      &rxPause,
		TxPausePps:      &txPause,
		RateState:       state.RateOK,
		TelemetryState:  state.Live,
		LastUpdate:      t0,
	}

	unknownIface := &state.InterfaceState{
		Device:         "dev1",
		Name:           "Ethernet2",
		RateState:      state.RateInitializing,
		TelemetryState: state.Unknown,
		LastUpdate:     t0,
	}

	baseKeys := []string{"schema_version", "type", "device", "interface", "timestamp", "telemetry_state", "rate_state"}

	t.Run("1_metric_populated", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface}}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), "rx_bps"))
		if string(raw["schema_version"]) != `"1"` || string(raw["type"]) != `"interface_update"` ||
			string(raw["rx_bps"]) != "1250000" || string(raw["telemetry_state"]) != `"LIVE"` || string(raw["rate_state"]) != `"OK"` {
			t.Fatalf("unexpected payload: %v", raw)
		}
		if _, ok := raw["tx_bps"]; ok {
			t.Fatal("unsubscribed tx_bps leaked")
		}
		if _, ok := raw["snapshot"]; ok {
			t.Fatal("snapshot leaked on non-snapshot event")
		}
	})

	t.Run("1_metric_null", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: unknownIface}}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), "rx_bps"))
		if string(raw["rx_bps"]) != "null" || string(raw["telemetry_state"]) != `"UNKNOWN"` || string(raw["rate_state"]) != `"INITIALIZING"` {
			t.Fatalf("unexpected payload: %v", raw)
		}
	})

	t.Run("2_metrics_populated", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps", "interface.state"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface}}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), "rx_bps", "oper_state"))
		if string(raw["oper_state"]) != `"UP"` || string(raw["rx_bps"]) != "1250000" {
			t.Fatalf("unexpected payload: %v", raw)
		}
	})

	t.Run("2_metrics_nulls", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps", "interface.state"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: unknownIface}}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), "rx_bps", "oper_state"))
		if string(raw["oper_state"]) != "null" || string(raw["rx_bps"]) != "null" {
			t.Fatalf("unexpected payload: %v", raw)
		}
	})

	allMetricJSONKeys := []string{
		"oper_state", "capacity_bps", "rx_bps", "tx_bps",
		"rx_utilization", "tx_utilization", "rx_pps", "tx_pps",
		"rx_errors_rate", "tx_errors_rate", "rx_discards_rate", "tx_discards_rate",
		"rx_fcs_errors_rate", "rx_unicast_pps", "tx_unicast_pps",
		"rx_multicast_pps", "tx_multicast_pps", "rx_broadcast_pps", "tx_broadcast_pps",
		"rx_pause_pps", "tx_pause_pps",
		"description", "mtu", "if_type", "carrier_transitions",
		"aggregate_id", "lag", "lacp",
	}

	t.Run("all_metrics_populated", func(t *testing.T) {
		sub := makeSub([]string{"interface.*"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface}}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), allMetricJSONKeys...))
		if string(raw["oper_state"]) != `"UP"` || string(raw["description"]) != `"uplink"` ||
			string(raw["if_type"]) != `"ethernetCsmacd"` || string(raw["aggregate_id"]) != `"Port-Channel1"` ||
			string(raw["mtu"]) != "9214" || string(raw["capacity_bps"]) != "10000000000" ||
			string(raw["carrier_transitions"]) != "7" || string(raw["lag"]) == "null" || string(raw["lacp"]) == "null" ||
			string(raw["rx_fcs_errors_rate"]) != "0.1" ||
			string(raw["rx_unicast_pps"]) != "900" || string(raw["tx_unicast_pps"]) != "450" ||
			string(raw["rx_multicast_pps"]) != "80" || string(raw["tx_multicast_pps"]) != "40" ||
			string(raw["rx_broadcast_pps"]) != "20" || string(raw["tx_broadcast_pps"]) != "10" ||
			string(raw["rx_pause_pps"]) != "1" || string(raw["tx_pause_pps"]) != "0" {
			t.Fatalf("unexpected populated all_metrics payload: %v", raw)
		}
	})

	t.Run("all_metrics_nulls", func(t *testing.T) {
		sub := makeSub([]string{"interface.*"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: unknownIface}}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), allMetricJSONKeys...))
		for _, k := range allMetricJSONKeys {
			if string(raw[k]) != "null" {
				t.Errorf("key %q = %s; want null", k, raw[k])
			}
		}
	})

	t.Run("snapshot_event", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps", "interface.tx_bps"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface}, snapshot: true}, sub)
		assertExactKeys(t, raw, append(append([]string(nil), baseKeys...), "snapshot", "rx_bps", "tx_bps"))
		if string(raw["snapshot"]) != "true" {
			t.Fatalf("snapshot = %s; want true", raw["snapshot"])
		}
	})

	t.Run("removed_event", func(t *testing.T) {
		sub := makeSub([]string{"interface.*"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface, Removed: true}}, sub)
		assertExactKeys(t, raw, []string{"schema_version", "type", "device", "interface", "timestamp", "removed"})
		if string(raw["removed"]) != "true" || string(raw["schema_version"]) != `"1"` || string(raw["type"]) != `"interface_update"` {
			t.Fatalf("removed payload = %v", raw)
		}
		for _, forbidden := range []string{"telemetry_state", "rate_state", "rx_bps", "oper_state", "snapshot"} {
			if _, ok := raw[forbidden]; ok {
				t.Fatalf("removed event must omit %q: %v", forbidden, raw)
			}
		}
	})

	t.Run("removed_snapshot_event", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps"})
		raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface, Removed: true}, snapshot: true}, sub)
		assertExactKeys(t, raw, []string{"schema_version", "type", "device", "interface", "timestamp", "snapshot", "removed"})
		if string(raw["snapshot"]) != "true" || string(raw["removed"]) != "true" {
			t.Fatalf("removed snapshot payload = %v", raw)
		}
	})

	t.Run("nil_sub_and_unknown_kind", func(t *testing.T) {
		q := queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: fullIface}}
		if got := encodeEvent(q, nil); got != nil {
			t.Fatalf("encodeEvent with nil sub = %v; want nil", got)
		}
		sub := makeSub([]string{"interface.rx_bps"})
		if got := encodeEvent(queued{ev: state.Event{Kind: state.EventKind("bogus"), Device: "dev1", At: t0}}, sub); got != nil {
			t.Fatalf("encodeEvent with unknown kind = %v; want nil", got)
		}
	})

	t.Run("all_state_enum_variants", func(t *testing.T) {
		sub := makeSub([]string{"interface.rx_bps"})
		cases := []struct {
			ts state.TelemetryState
			rs state.RateState
		}{
			{state.Stale, state.RateStale},
			{state.Live, state.RateUnsupported},
			{state.TelemetryState("CUSTOM_TS"), state.RateState("CUSTOM_RS")},
		}
		for _, tc := range cases {
			iface := &state.InterfaceState{Device: "dev1", Name: "Ethernet3", TelemetryState: tc.ts, RateState: tc.rs, LastUpdate: t0}
			raw := encodeRaw(queued{ev: state.Event{Kind: state.InterfaceUpdate, Device: "dev1", At: t0, Interface: iface}}, sub)
			if string(raw["telemetry_state"]) != fmt.Sprintf("%q", string(tc.ts)) || string(raw["rate_state"]) != fmt.Sprintf("%q", string(tc.rs)) {
				t.Fatalf("states = (%s, %s); want (%q, %q)", raw["telemetry_state"], raw["rate_state"], tc.ts, tc.rs)
			}
		}
	})
}

func TestWS_domainFilterAndResubscribePrunesPending(t *testing.T) {
	_, st, srv := newHubServer(t)

	// Subscribed to lab-arista + lldp.* only: interface updates for lab-arista
	// (matching device, non-matching domain) must be filtered out.
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"lldp.*"}, false, 0))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	sampleAt(st, "Management1", 2_000_000, 150_500, 2)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	if _, _, err := c.conn.Read(ctx); err == nil {
		t.Fatal("received interface update on a device subscribed only to lldp.*")
	}

	// Empty metrics is rejected; empty devices subscribes to all devices.
	// Dial a fresh client because coder/websocket closes a conn whose Read ctx expires.
	c2 := dial(t, srv)
	c2.send(subscribe(nil, []string{}, false, 0))
	if e := c2.read(); e["type"] != "error" || e["code"] != "INVALID_REQUEST" {
		t.Fatalf("empty metrics error = %v", e)
	}
	c2.send(subscribe(nil, []string{"interface.rx_bps", "lldp.*"}, false, 400))
	if ack := c2.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}
	// Prime lastFlush so the next updates queue inside the 400ms batch window.
	sampleAt(st, "Management1", 3_000_000, 150_500, 3)
	_ = c2.readUntil(func(m msg) bool { return m["type"] == "interface_update" })

	// Enqueue both an interface update on lab-arista and an LLDP update on lab-arista,
	// then immediately resubscribe to leaf02 + lldp.* only (dropping both lab-arista and interface domain).
	sampleAt(st, "Management1", 4_000_000, 150_500, 4)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainLLDP, Device: "lab-arista", Interface: "Management1", NeighborKey: "3", Field: semantic.LLDPSystemName, Str: "oob-switch02", DeviceTS: t0, RecvTS: t0.Add(4 * time.Second)},
	})
	c2.send(subscribe([]string{"leaf02"}, []string{"lldp.*"}, false, 0))
	_ = c2.readUntil(func(m msg) bool { return m["type"] == "subscribed" })

	// Also verify domain-only pruning on the same device: subscribe to lab-arista + interface + lldp
	// with a batch window, queue interface update, resubscribe to lab-arista + lldp only.
	c2.send(subscribe([]string{"lab-arista"}, []string{"interface.rx_bps", "lldp.*"}, false, 400))
	_ = c2.readUntil(func(m msg) bool { return m["type"] == "subscribed" })
	sampleAt(st, "Management1", 5_000_000, 150_500, 5)
	c2.send(subscribe([]string{"lab-arista"}, []string{"lldp.*"}, false, 0))
	_ = c2.readUntil(func(m msg) bool { return m["type"] == "subscribed" })

	// No interface_update may flush after dropping the interface domain.
	rctx, rcancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer rcancel()
	if _, b, err := c2.conn.Read(rctx); err == nil {
		t.Fatalf("unexpected message after resubscribe dropped pending device/domain: %s", b)
	}
}

func TestWS_takeConcurrentEnqueuePreservesLatest(t *testing.T) {
	var hub *Hub
	st := state.New(state.Options{
		StaleAfter:           30 * time.Second,
		InterfaceInterval:    time.Second,
		LLDPInterval:         30 * time.Second,
		LLDPRemovedRetention: 10 * time.Minute,
	}, state.SinkFunc(func(e state.Event) { hub.Publish(e) }))
	hub = NewHub(st, nil)
	srv := httptest.NewServer(hub.Handler())
	t.Cleanup(srv.Close)
	t.Cleanup(hub.Close)

	const (
		ifacesPerDev = 250 // 500 entities across 2 devices
		finalRound   = uint64(999_999)
	)
	for _, dev := range []string{"dev-a", "dev-b"} {
		st.AddDevice(state.Device{
			Name: dev, Platform: "arista-eos", Address: "192.0.2.1:6030",
			PerInterfaceStaleness: true,
			Domains:               []semantic.Domain{semantic.DomainInterface},
		})
		seed := make([]semantic.Observation, 0, ifacesPerDev*2)
		for i := range ifacesPerDev {
			ifName := fmt.Sprintf("Ethernet%d", i)
			seed = append(seed,
				semantic.Observation{Domain: semantic.DomainInterface, Device: dev, Interface: ifName, Field: semantic.CarrierTransitions, Uint: 0, DeviceTS: t0, RecvTS: t0},
				semantic.Observation{Domain: semantic.DomainInterface, Device: dev, Interface: ifName, Field: semantic.Description, Str: "init", DeviceTS: t0, RecvTS: t0},
			)
		}
		st.Apply(seed)
	}

	stopA := make(chan struct{})
	stopB := make(chan struct{})
	var roundsA, roundsB atomic.Uint64
	var pubWG sync.WaitGroup

	// Publisher 1: dev-a (250 interfaces), finishes with a deterministic final sweep.
	pubWG.Add(1)
	go func() {
		defer pubWG.Done()
		var round uint64
		for {
			select {
			case <-stopA:
				obs := make([]semantic.Observation, 0, 50)
				ts := t0.Add(time.Duration(finalRound) * time.Millisecond)
				for i := range ifacesPerDev {
					ifName := fmt.Sprintf("Ethernet%d", i)
					obs = append(obs,
						semantic.Observation{Domain: semantic.DomainInterface, Device: "dev-a", Interface: ifName, Field: semantic.CarrierTransitions, Uint: finalRound, DeviceTS: ts, RecvTS: ts},
						semantic.Observation{Domain: semantic.DomainInterface, Device: "dev-a", Interface: ifName, Field: semantic.Description, Str: "final", DeviceTS: ts, RecvTS: ts},
					)
					if len(obs) == 50 {
						st.Apply(obs)
						obs = obs[:0]
					}
				}
				if len(obs) > 0 {
					st.Apply(obs)
				}
				return
			default:
			}
			round++
			ts := t0.Add(time.Duration(round) * time.Millisecond)
			desc := fmt.Sprintf("a-%d", round)
			obs := make([]semantic.Observation, 0, 50)
			for i := range ifacesPerDev {
				ifName := fmt.Sprintf("Ethernet%d", i)
				obs = append(obs,
					semantic.Observation{Domain: semantic.DomainInterface, Device: "dev-a", Interface: ifName, Field: semantic.CarrierTransitions, Uint: round, DeviceTS: ts, RecvTS: ts},
					semantic.Observation{Domain: semantic.DomainInterface, Device: "dev-a", Interface: ifName, Field: semantic.Description, Str: desc, DeviceTS: ts, RecvTS: ts},
				)
				if len(obs) == 50 {
					st.Apply(obs)
					obs = obs[:0]
				}
			}
			roundsA.Store(round)
		}
	}()

	// Publisher 2: dev-b (250 interfaces), continues publishing through RemoveDevice.
	pubWG.Add(1)
	go func() {
		defer pubWG.Done()
		var round uint64
		for {
			select {
			case <-stopB:
				return
			default:
			}
			round++
			ts := t0.Add(time.Duration(round) * time.Millisecond)
			desc := fmt.Sprintf("b-%d", round)
			obs := make([]semantic.Observation, 0, 50)
			for i := range ifacesPerDev {
				ifName := fmt.Sprintf("Ethernet%d", i)
				obs = append(obs,
					semantic.Observation{Domain: semantic.DomainInterface, Device: "dev-b", Interface: ifName, Field: semantic.CarrierTransitions, Uint: round, DeviceTS: ts, RecvTS: ts},
					semantic.Observation{Domain: semantic.DomainInterface, Device: "dev-b", Interface: ifName, Field: semantic.Description, Str: desc, DeviceTS: ts, RecvTS: ts},
				)
				if len(obs) == 50 {
					st.Apply(obs)
					obs = obs[:0]
				}
			}
			roundsB.Store(round)
		}
	}()

	// Ensure both publishers are actively mutating before the client subscribes.
	waitRounds := func(counter *atomic.Uint64, target uint64) {
		deadline := time.Now().Add(5 * time.Second)
		for counter.Load() < target {
			if time.Now().After(deadline) {
				t.Fatalf("publisher did not reach round %d", target)
			}
			time.Sleep(time.Millisecond)
		}
	}
	waitRounds(&roundsA, 1)
	waitRounds(&roundsB, 1)

	c := dial(t, srv)

	// Continuous reader goroutine so TCP buffers never stall while coordinating publishers.
	readCtx, readCancel := context.WithCancel(context.Background())
	defer readCancel()
	type readResult struct {
		m   msg
		err error
	}
	frames := make(chan readResult, 4096)
	go func() {
		for {
			_, b, err := c.conn.Read(readCtx)
			if err != nil {
				frames <- readResult{err: err}
				return
			}
			var m msg
			if err := json.Unmarshal(b, &m); err != nil {
				frames <- readResult{err: fmt.Errorf("bad JSON %q: %w", b, err)}
				return
			}
			frames <- readResult{m: m}
		}
	}()

	var (
		ackCount       int
		sawSnapDevA    bool
		sawSnapDevB    bool
		sawIfaceDevA   bool
		sawIfaceDevB   bool
		sawRemovedDevB bool
		latestDevA     = make(map[string]msg, ifacesPerDev)
	)

	record := func(m msg) {
		t.Helper()
		if m["schema_version"] != "1" {
			t.Fatalf("missing schema_version: %v", m)
		}
		if m["device"] == "dev-b" {
			if sawRemovedDevB {
				t.Fatalf("event for removed device dev-b arrived after removed:true: %v", m)
			}
			if m["type"] == "device_update" && m["removed"] == true {
				sawRemovedDevB = true
				return
			}
		}
		switch m["type"] {
		case "subscribed":
			ackCount++
		case "device_update":
			if m["snapshot"] == true {
				switch m["device"] {
				case "dev-a":
					sawSnapDevA = true
				case "dev-b":
					sawSnapDevB = true
				}
			}
		case "interface_update":
			switch m["device"] {
			case "dev-a":
				sawIfaceDevA = true
				if name, ok := m["interface"].(string); ok {
					latestDevA[name] = m
				}
			case "dev-b":
				sawIfaceDevB = true
			}
		}
	}

	nextFrame := func(timeout time.Duration) (msg, bool) {
		t.Helper()
		select {
		case res := <-frames:
			if res.err != nil {
				t.Fatalf("read frame: %v", res.err)
			}
			return res.m, true
		case <-time.After(timeout):
			return nil, false
		}
	}

	// Step 1: Subscribe with snapshot: true and wait for ack + snapshots for both devices.
	c.send(subscribe([]string{"*"}, []string{"interface.carrier_transitions"}, true, 5))
	deadline := time.Now().Add(readDeadline)
	for ackCount < 1 || !sawSnapDevA || !sawSnapDevB || !sawIfaceDevA || !sawIfaceDevB {
		rem := time.Until(deadline)
		if rem <= 0 {
			t.Fatalf("timed out waiting for initial snapshot: ack=%d snapA=%v snapB=%v ifA=%v ifB=%v",
				ackCount, sawSnapDevA, sawSnapDevB, sawIfaceDevA, sawIfaceDevB)
		}
		m, ok := nextFrame(rem)
		if !ok {
			t.Fatalf("timed out reading snapshot frame")
		}
		record(m)
	}

	// Step 2: Resubscribe with an additional metric while publishers keep mutating.
	// Receiving the 2nd subscribed ack guarantees the initial snapshot loop finished.
	c.send(subscribe([]string{"*"}, []string{"interface.carrier_transitions", "interface.description"}, false, 5))
	deadline = time.Now().Add(readDeadline)
	for ackCount < 2 {
		rem := time.Until(deadline)
		if rem <= 0 {
			t.Fatalf("timed out waiting for resubscribe ack (ackCount=%d)", ackCount)
		}
		m, ok := nextFrame(rem)
		if !ok {
			t.Fatalf("timed out waiting for resubscribe ack")
		}
		record(m)
	}

	// Step 3: Remove dev-b concurrently while both publishers are still running,
	// then stop pubB and let pubA finish its deterministic final sweep.
	pubsDone := make(chan struct{})
	go func() {
		defer close(pubsDone)
		st.RemoveDevice("dev-b", t0.Add(time.Hour))
		// Let pubB run a couple more rounds after RemoveDevice to verify post-remove safety.
		targetB := roundsB.Load() + 2
		waitDeadline := time.Now().Add(2 * time.Second)
		for roundsB.Load() < targetB && time.Now().Before(waitDeadline) {
			time.Sleep(time.Millisecond)
		}
		close(stopB)
		close(stopA)
		pubWG.Wait()
	}()

	allFinal := func() bool {
		if len(latestDevA) != ifacesPerDev {
			return false
		}
		for i := range ifacesPerDev {
			m := latestDevA[fmt.Sprintf("Ethernet%d", i)]
			if m == nil || m["carrier_transitions"] != float64(finalRound) || m["description"] != "final" {
				return false
			}
		}
		return true
	}

	deadline = time.Now().Add(readDeadline)
	for !sawRemovedDevB || !allFinal() {
		rem := time.Until(deadline)
		if rem <= 0 {
			missing := 0
			stale := 0
			for i := range ifacesPerDev {
				m := latestDevA[fmt.Sprintf("Ethernet%d", i)]
				if m == nil {
					missing++
				} else if m["carrier_transitions"] != float64(finalRound) || m["description"] != "final" {
					stale++
				}
			}
			t.Fatalf("timed out: sawRemovedDevB=%v missing=%d stale=%d", sawRemovedDevB, missing, stale)
		}
		m, ok := nextFrame(rem)
		if !ok {
			t.Fatalf("timed out waiting for final updates: sawRemovedDevB=%v", sawRemovedDevB)
		}
		record(m)
	}
	<-pubsDone

	// Drain briefly after removal & final updates to prove zero trailing dev-b events arrive.
	drainUntil := time.Now().Add(150 * time.Millisecond)
	for time.Now().Before(drainUntil) {
		m, ok := nextFrame(50 * time.Millisecond)
		if !ok {
			continue
		}
		record(m)
	}
}

func TestWS_extendedInterfaceRateMetrics_streamed(t *testing.T) {
	_, st, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"interface.rx_fcs_errors_rate", "interface.rx_pause_pps"}, false, 0))
	ack := c.read()
	if ack["type"] != "subscribed" || len(ack["metrics"].([]any)) != 2 {
		t.Fatalf("ack = %v", ack)
	}

	t1 := t0.Add(2 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.RxFCSErrors, Uint: 10, DeviceTS: t1, RecvTS: t1},
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.RxPausePkts, Uint: 100, DeviceTS: t1, RecvTS: t1},
	})
	first := c.readUntil(func(m msg) bool { return m["type"] == "interface_update" && m["interface"] == "Management1" })
	if first["rx_fcs_errors_rate"] != nil || first["rx_pause_pps"] != nil {
		t.Fatalf("first sample should yield nil extended rates, got %v", first)
	}

	t2 := t0.Add(4 * time.Second)
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.RxFCSErrors, Uint: 16, DeviceTS: t2, RecvTS: t2},
		{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.RxPausePkts, Uint: 150, DeviceTS: t2, RecvTS: t2},
	})
	second := c.readUntil(func(m msg) bool {
		return m["type"] == "interface_update" && m["interface"] == "Management1" && m["rx_fcs_errors_rate"] != nil
	})
	if second["rx_fcs_errors_rate"] != 3.0 || second["rx_pause_pps"] != 25.0 {
		t.Fatalf("extended rates = (fcs=%v, pause=%v), want (3, 25)", second["rx_fcs_errors_rate"], second["rx_pause_pps"])
	}
	if _, leaked := second["rx_unicast_pps"]; leaked {
		t.Fatalf("unsubscribed metric rx_unicast_pps leaked: %v", second)
	}
}

func TestWS_expandBGPAndLSDB(t *testing.T) {
	bgp, err := semantic.Expand([]string{"bgp.*"})
	if err != nil {
		t.Fatalf("semantic.Expand(bgp.*): %v", err)
	}
	if len(bgp) != 2 || bgp[0] != "bgp.neighbor" || bgp[1] != "bgp.peer_group" {
		t.Fatalf("semantic.Expand(bgp.*) = %v, want [bgp.neighbor bgp.peer_group]", bgp)
	}

	lsdb, err := semantic.Expand([]string{"lsdb.*"})
	if err != nil {
		t.Fatalf("semantic.Expand(lsdb.*): %v", err)
	}
	if len(lsdb) != 1 || lsdb[0] != "lsdb.topology" {
		t.Fatalf("semantic.Expand(lsdb.*) = %v, want [lsdb.topology]", lsdb)
	}
}

func TestWSConnWrite_marshalError_logsWarn(t *testing.T) {
	var logBuf bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logBuf, &slog.HandlerOptions{Level: slog.LevelDebug}))
	hub := NewHub(state.New(state.Options{}, nil), logger)
	c := &wsConn{hub: hub}

	if ok := c.write(map[string]any{"bad": math.NaN()}); !ok {
		t.Fatal("wsConn.write returned false on marshal error; expected skip (true)")
	}
	if !strings.Contains(logBuf.String(), "level=WARN") {
		t.Fatalf("expected WARN log on marshal error, got %q", logBuf.String())
	}
}

func TestWS_snapshotDoesNotOverwriteLiveUpdateOrDelete(t *testing.T) {
	var hub *Hub
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second},
		state.SinkFunc(func(e state.Event) { hub.Publish(e) }))
	hub = NewHub(st, nil)
	st.AddDevice(state.Device{Name: "alpha", Platform: "arista-eos", Address: "192.0.2.1:6030"})
	st.Apply([]semantic.Observation{
		{Domain: semantic.DomainInterface, Device: "alpha", Interface: "Ethernet1", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "alpha", Interface: "Ethernet2", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
		{Domain: semantic.DomainInterface, Device: "alpha", Interface: "Ethernet3", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0, RecvTS: t0},
	})

	sub := &subscription{
		all:     true,
		domains: map[semantic.Domain]bool{semantic.DomainInterface: true},
		metrics: map[string]bool{"interface.state": true},
	}
	c := &wsConn{
		hub:     hub,
		pending: make(map[string]queued),
		signal:  make(chan struct{}, 1),
	}
	c.setSubscription(sub)
	hub.mu.Lock()
	hub.clients[c] = struct{}{}
	hub.clientCount.Add(1)
	hub.mu.Unlock()
	t.Cleanup(func() {
		hub.mu.Lock()
		delete(hub.clients, c)
		hub.clientCount.Add(-1)
		hub.mu.Unlock()
		c.clearDomainSubs()
	})

	origIf := snapshotDomain[semantic.DomainInterface]
	t.Cleanup(func() { snapshotDomain[semantic.DomainInterface] = origIf })
	snapshotDomain[semantic.DomainInterface] = func(conn *wsConn, dev string) {
		// Read older store snapshot (Ethernet1=UP, Ethernet2=UP, Ethernet3=UP).
		ifs, _ := conn.hub.store.Interfaces(dev)
		// Before snapshot enqueues, live ON_CHANGE update sets Ethernet1=DOWN and live delete removes Ethernet2.
		st.Apply([]semantic.Observation{
			{Domain: semantic.DomainInterface, Device: dev, Interface: "Ethernet1", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0.Add(time.Second), RecvTS: t0.Add(time.Second)},
			{Domain: semantic.DomainInterface, Device: dev, Interface: "Ethernet2", Delete: true, DeviceTS: t0.Add(time.Second), RecvTS: t0.Add(time.Second)},
		})
		// Simulate writeLoop flushing those live events BEFORE snapshot enqueues its older store copy.
		_, _, _, _ = conn.take()
		for i := range ifs {
			ev := state.Event{Kind: state.InterfaceUpdate, Device: dev, At: ifs[i].LastUpdate, Interface: &ifs[i]}
			conn.enqueue(ev, entityKey(ev), true)
		}
	}

	c.snapshot(sub)

	_, batch, _, _ := c.take()
	if q, exists := batch["i|alpha|Ethernet1"]; exists {
		t.Fatalf("stale snapshot overwrote live ON_CHANGE update for Ethernet1: %+v", q)
	}
	if q, exists := batch["i|alpha|Ethernet2"]; exists {
		t.Fatalf("stale snapshot resurrected live-deleted Ethernet2: %+v", q)
	}
	if q, exists := batch["i|alpha|Ethernet3"]; !exists || !q.snapshot || q.ev.Interface.OperState != "UP" {
		t.Fatalf("untouched Ethernet3 missing from snapshot: exists=%v q=%+v", exists, q)
	}
}

func TestWS_sameNameDeviceReload_removedDeliveredStrictlyBeforeReplacement(t *testing.T) {
	for iter := range 15 {
		_, st, srv := newHubServer(t)
		c := dial(t, srv)
		c.send(subscribe([]string{"*"}, []string{"interface.state"}, false, 150))
		if ack := c.read(); ack["type"] != "subscribed" {
			t.Fatalf("iter %d: ack = %v", iter, ack)
		}
		// Trigger first flush so min_interval_ms=150 holds the next batch together.
		st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Management1", Field: semantic.OperStatus, Str: "DOWN", DeviceTS: t0.Add(2 * time.Second), RecvTS: t0.Add(2 * time.Second)}})
		_ = c.readUntil(func(m msg) bool { return m["type"] == "interface_update" && m["interface"] == "Management1" })

		// Same-name device reload within one coalescing window: RemoveDevice followed immediately
		// by AddDevice + live updates for the replacement device.
		st.RemoveDevice("lab-arista", t0.Add(3*time.Second))
		st.AddDevice(state.Device{Name: "lab-arista", Platform: "arista-eos", Address: "192.0.2.99:6030", Domains: []semantic.Domain{semantic.DomainInterface}})
		st.Apply([]semantic.Observation{{Domain: semantic.DomainInterface, Device: "lab-arista", Interface: "Ethernet99", Field: semantic.OperStatus, Str: "UP", DeviceTS: t0.Add(4 * time.Second), RecvTS: t0.Add(4 * time.Second)}})

		first := c.read()
		if first["type"] != "device_update" || first["device"] != "lab-arista" || first["removed"] != true {
			t.Fatalf("iter %d: first message after same-name reload = %v, want device_update removed=true", iter, first)
		}
		// Replacement device update and Ethernet99 update must follow.
		seenDev, seenIface := false, false
		for !seenDev || !seenIface {
			m := c.read()
			if m["type"] == "device_update" && m["device"] == "lab-arista" && m["removed"] != true {
				seenDev = true
			}
			if m["type"] == "interface_update" && m["interface"] == "Ethernet99" {
				seenIface = true
			}
		}
	}
}

type pipeListener struct {
	ch     chan net.Conn
	closed chan struct{}
	once   sync.Once
}

func (l *pipeListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ch:
		return c, nil
	case <-l.closed:
		return nil, net.ErrClosed
	}
}
func (l *pipeListener) Close() error {
	l.once.Do(func() { close(l.closed) })
	return nil
}
func (l *pipeListener) Addr() net.Addr { return &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 1} }

func TestWS_readLoop_failedSubscribedAckSkipsSnapshot(t *testing.T) {
	st := state.New(state.Options{StaleAfter: 5 * time.Second, InterfaceInterval: time.Second}, nil)
	fill(st)
	hub := NewHub(st, nil)
	hub.writeTimeout = 40 * time.Millisecond
	t.Cleanup(hub.Close)

	var snapCalls atomic.Int32
	origIf := snapshotDomain[semantic.DomainInterface]
	t.Cleanup(func() { snapshotDomain[semantic.DomainInterface] = origIf })
	snapshotDomain[semantic.DomainInterface] = func(conn *wsConn, dev string) {
		snapCalls.Add(1)
		origIf(conn, dev)
	}

	ln := &pipeListener{ch: make(chan net.Conn, 1), closed: make(chan struct{})}
	srv := &http.Server{Handler: hub.Handler()}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close(); _ = ln.Close() })

	dialer := &http.Client{
		Transport: &http.Transport{
			DialContext: func(_ context.Context, _, _ string) (net.Conn, error) {
				c1, c2 := net.Pipe()
				ln.ch <- c2
				return c1, nil
			},
		},
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws://pipe.local/api/v1/stream", &websocket.DialOptions{HTTPClient: dialer})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })

	// Send subscribe with snapshot=true and NEVER read the subscribed ack.
	// Over an unbuffered net.Pipe, server's c.write(subscribed) blocks until writeTimeout and returns false.
	b, _ := json.Marshal(subscribe([]string{"lab-arista"}, []string{"interface.state"}, true, 0))
	if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
		t.Fatal(err)
	}

	// Close the client side shortly after writeTimeout fires so coder/websocket's
	// close-frame wait finishes promptly instead of waiting 5 s on the unbuffered pipe.
	go func() {
		time.Sleep(120 * time.Millisecond)
		_ = conn.CloseNow()
	}()

	// Wait for the server handler to drop the slow client.
	deadline := time.Now().Add(3 * time.Second)
	for hub.Clients() != 0 {
		if time.Now().After(deadline) {
			t.Fatal("server did not drop client after failed subscribed ack")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got := snapCalls.Load(); got != 0 {
		t.Fatalf("snapshot ran %d times after c.write(subscribed) failed, want 0", got)
	}
}

func TestHub_publish_zeroAllocsWhenNoDomainSubscriber(t *testing.T) {
	hub, _, srv := newHubServer(t)
	c := dial(t, srv)
	c.send(subscribe([]string{"lab-arista"}, []string{"lldp.neighbor"}, false, 0))
	if ack := c.read(); ack["type"] != "subscribed" {
		t.Fatalf("ack = %v", ack)
	}

	ev := state.Event{
		Kind:      state.InterfaceUpdate,
		Device:    "lab-arista",
		At:        t0,
		Interface: &state.InterfaceState{Device: "lab-arista", Name: "Management1", OperState: "UP"},
	}
	allocs := testing.AllocsPerRun(200, func() {
		hub.Publish(ev)
	})
	if allocs != 0 {
		t.Fatalf("Hub.Publish with no DomainInterface subscribers allocated %.2f allocs/op, want 0", allocs)
	}
	// Device-scoped interest must match only the subscribed device.
	if !hub.HasDeviceDomainSubscribers("lab-arista", semantic.DomainLLDP) {
		t.Fatal("HasDeviceDomainSubscribers(lab-arista, lldp) = false, want true")
	}
	if hub.HasDeviceDomainSubscribers("leaf02", semantic.DomainLLDP) {
		t.Fatal("HasDeviceDomainSubscribers(leaf02, lldp) = true, want false")
	}
}
