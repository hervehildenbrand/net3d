package cli

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"math"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/coder/websocket"
	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"github.com/prometheus/client_golang/prometheus"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"

	"github.com/hervehildenbrand/netstatex/internal/api"
	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

// writeConfig writes a config with device "fake1" pointing at srv. Any extra
// names get their own device entry on the same server, so a test can prove a
// command only talks to the device it was asked about. Each entry gets its own
// port because config rejects two devices on one target; the in-memory dialer
// ignores it.
func writeConfig(t *testing.T, srv *gnmitest.Server, extra ...string) string {
	t.Helper()
	f := filepath.Join(t.TempDir(), "netstatex.yaml")
	writeConfigAt(t, f, srv, extra...)
	return f
}

// writeConfigAt writes the config to an existing path (reload tests rewrite it).
func writeConfigAt(t *testing.T, f string, srv *gnmitest.Server, extra ...string) {
	t.Helper()
	t.Setenv("NSX_TEST_PW", "pw")
	addr := "127.0.0.1:1"
	if srv != nil {
		addr = srv.Address()
	}
	body := `
server: { listen: "127.0.0.1:0" }
telemetry: { interface_sample_interval: 100ms, stale_after: 500ms }
devices:`
	for i, name := range append([]string{"fake1"}, extra...) {
		body += `
  - name: ` + name + `
    address: ` + addr + `
    platform: arista-eos
    auth: { username: u, password_env: NSX_TEST_PW }`
		if i > 0 {
			body += "\n    port: " + strconv.Itoa(6030+i)
		}
	}
	if err := os.WriteFile(f, []byte(body+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
}

func newCLI(srv *gnmitest.Server) (*CLI, *bytes.Buffer, *bytes.Buffer) {
	out, errb := &bytes.Buffer{}, &bytes.Buffer{}
	c := &CLI{Stdout: out, Stderr: errb}
	if srv != nil {
		c.DialOptions = srv.DialOptions()
	}
	return c, out, errb
}

const sec = int64(time.Second)
const step = int64(100 * time.Millisecond)

func scripted(t *testing.T) *gnmitest.Server {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{GNMIVersion: "0.7.0", SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_JSON, gnmipb.Encoding_JSON_IETF},
		SupportedModels: []*gnmipb.ModelData{{Name: "openconfig-interfaces", Organization: "OpenConfig working group", Version: "3.7.2"}, {Name: "openconfig-lldp", Organization: "OpenConfig working group", Version: "0.2.1"},
			{Name: "openconfig-isis", Organization: "OpenConfig working group", Version: "1.7.0"}}}
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		iface := func(name, leaf string, v *gnmipb.TypedValue, ts int64) {
			_ = send(gnmitest.Update(ts, gnmitest.Path("interfaces", "interface[name="+name+"]", "state", "counters", leaf), v))
		}
		switch req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() {
		case "interfaces":
			iface("Management1", "in-octets", gnmitest.Uint(1000), 10*sec)
			iface("Management1", "out-octets", gnmitest.Uint(500), 10*sec)
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "oper-status"), gnmitest.Str("UP")))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "ethernet", "state", "port-speed"), gnmitest.Str("SPEED_1GB")))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "description"), gnmitest.Str("oob uplink")))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "type"), gnmitest.Str("iana-if-type:ethernetCsmacd")))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "mtu"), gnmitest.Uint(1500)))
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "counters", "carrier-transitions"), gnmitest.Uint(2)))
			_ = send(gnmitest.Sync())
			if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
				return nil
			}
			iface("Management1", "in-octets", gnmitest.Uint(2000), 10*sec+step)
			iface("Management1", "out-octets", gnmitest.Uint(1000), 10*sec+step)
		case "lldp":
			p := func(leaf string) *gnmipb.Path {
				return gnmitest.Path("lldp", "interfaces", "interface[name=Management1]", "neighbors", "neighbor[id=3]", "state", leaf)
			}
			_ = send(gnmitest.Update(10*sec, p("chassis-id"), gnmitest.Str("00:11:22:33:44:55")))
			_ = send(gnmitest.Update(10*sec, p("port-id"), gnmitest.Str("Ethernet1/21")))
			_ = send(gnmitest.Update(10*sec, p("system-name"), gnmitest.Str("oob-switch01")))
			// the device's own identity; the neighbour's chassis id matches no monitored
			// device, so the links row stays a half link
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("lldp", "state", "chassis-id"), gnmitest.Str("00:00:5e:00:53:88")))
			_ = send(gnmitest.Sync())
			if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
				return nil
			}
		case "network-instances":
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("network-instances", "network-instance[name=default]", "protocols",
				"protocol[identifier=ISIS][name=default]", "isis", "interfaces", "interface[interface-id=Ethernet1]", "levels",
				"level[level-number=2]", "adjacencies", "adjacency[system-id=0000.0000.0001]", "state", "adjacency-state"), gnmitest.Str("UP")))
			_ = send(gnmitest.Sync())
			if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
				return nil
			}
		default:
			if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "components" {
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("components", "component[name=Management1]", "transceiver", "state", "present"), gnmitest.Str("PRESENT")))
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("components", "component[name=Management1]", "transceiver", "state", "form-factor"), gnmitest.Str("SFP")))
			}
			_ = send(gnmitest.Sync())
			if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
				return nil
			}
		}
		<-ctx.Done()
		return nil
	}
	return srv
}

func TestVersion(t *testing.T) {
	c, out, _ := newCLI(nil)
	if code := c.Run([]string{"version"}); code != 0 || !strings.Contains(out.String(), "netstatex") || !strings.Contains(out.String(), "go") {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
}

func TestUsage_unknownCommand(t *testing.T) {
	c, _, errb := newCLI(nil)
	if code := c.Run([]string{"frobnicate"}); code != 2 || !strings.Contains(errb.String(), "usage") {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	c2, _, errb2 := newCLI(nil)
	if code := c2.Run(nil); code != 2 || !strings.Contains(errb2.String(), "serve") {
		t.Fatalf("code=%d err=%q", code, errb2.String())
	}
}

func TestCheckConfig(t *testing.T) {
	f := writeConfig(t, nil)
	c, out, _ := newCLI(nil)
	if code := c.Run([]string{"check-config", "-config", f}); code != 0 || !strings.Contains(out.String(), "1 device") {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	c2, _, errb := newCLI(nil)
	if code := c2.Run([]string{"check-config", "-config", filepath.Join(t.TempDir(), "missing.yaml")}); code != 1 || errb.Len() == 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
}

func TestCheckConfig_badTLSPair(t *testing.T) {
	bad := writeConfig(t, nil)
	body, err := os.ReadFile(bad)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), `server: { listen: "127.0.0.1:0" }`,
		"server:\n  listen: \"127.0.0.1:0\"\n  tls: { cert_file: /nonexistent/api.pem, key_file: /nonexistent/api-key.pem }", 1))
	if err := os.WriteFile(bad, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, _, errb := newCLI(nil)
	if code := c.Run([]string{"check-config", "-config", bad}); code != 1 || !strings.Contains(errb.String(), "server.tls") {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}

	certFile, keyFile, _ := selfSigned(t)
	good := writeConfig(t, nil)
	body, err = os.ReadFile(good)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), `server: { listen: "127.0.0.1:0" }`,
		"server:\n  listen: \"127.0.0.1:0\"\n  tls: { cert_file: "+certFile+", key_file: "+keyFile+" }", 1))
	if err := os.WriteFile(good, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c2, out2, errb2 := newCLI(nil)
	if code := c2.Run([]string{"check-config", "-config", good}); code != 0 {
		t.Fatalf("code=%d out=%q err=%q", code, out2.String(), errb2.String())
	}
}

func TestCapabilities(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"capabilities", "-config", writeConfig(t, srv), "fake1"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	s := out.String()
	for _, want := range []string{"gNMI version: 0.7.0", "JSON_IETF", "openconfig-interfaces 3.7.2", "openconfig-lldp 0.2.1"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q in %q", want, s)
		}
	}
	c2, _, errb := newCLI(srv)
	if code := c2.Run([]string{"capabilities", "-config", writeConfig(t, srv), "nope"}); code != 1 || !strings.Contains(errb.String(), "nope") {
		t.Fatalf("unknown device: code=%d err=%q", code, errb.String())
	}
}

func TestTestTarget(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", writeConfig(t, srv), "fake1"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	s := out.String()
	for _, want := range []string{"Connection: OK", "gNMI: 0.7.0", "OpenConfig interfaces: supported (3.7.2)", "OpenConfig LLDP: supported (0.2.1)",
		"Interface counters: OK (1 interface", "LLDP: OK (1 neighbor", "Optics: OK (1 transceivers", "IS-IS: OK (1 adjacencies"} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q in:\n%s", want, s)
		}
	}
}

func TestTestTarget_unreachable(t *testing.T) {
	c, out, _ := newCLI(nil)
	code := c.Run([]string{"test-target", "-config", writeConfig(t, nil), "-timeout", "500ms", "fake1"})
	if code != 1 || !strings.Contains(out.String(), "Connection: FAILED") {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
}

// withDsc adds counters for Junos's "dsc" pseudo-interface alongside
// Management1's, so a test can prove PseudoInterface keeps it out of the count.
func withDsc(srv *gnmitest.Server) {
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "interfaces" {
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=dsc]", "state", "counters", "in-octets"), gnmitest.Uint(1000)))
		}
		return inner(ctx, req, send)
	}
}

// TestTestTarget_junosPseudoInterfacesExcluded pins that a Junos internal
// pseudo-interface (dsc, esi, fti0, ...) never counts towards "N interfaces":
// nothing else in this file exercises PseudoInterface's exclusion, and it is
// the one piece of behaviour the shared probe code must preserve.
func TestTestTarget_junosPseudoInterfacesExcluded(t *testing.T) {
	srv := scripted(t)
	withDsc(srv)
	f := writeConfig(t, srv)
	body, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), "platform: arista-eos", "platform: juniper-junos", 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", f, "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	if !strings.Contains(out.String(), "Interface counters: OK (1 interface") {
		t.Fatalf("dsc counted as an interface:\n%s", out.String())
	}
}

// withStatusOnlyPort adds a port that reports status but never a counter, the
// way every ACX5448 port does.
func withStatusOnlyPort(srv *gnmitest.Server) {
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "interfaces" {
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=xe-0/0/1]", "state", "oper-status"), gnmitest.Str("UP")))
		}
		return inner(ctx, req, send)
	}
}

func acxConfig(t *testing.T, srv *gnmitest.Server) string {
	t.Helper()
	f := writeConfig(t, srv)
	body, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f, []byte(strings.Replace(string(body), "platform: arista-eos", "platform: juniper-junos-acx", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	return f
}

// On the ACX the probe counts ports by status and says why there are no
// counters, still OK and exit 0; it has no optics stream, so no optics line.
func TestTestTarget_acxCountsPortsByStatus(t *testing.T) {
	srv := scripted(t)
	withStatusOnlyPort(srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", acxConfig(t, srv), "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	s := out.String()
	if !strings.Contains(s, "Interface counters: OK (2 interfaces") || !strings.Contains(s, "; port counters not supported on this platform, status only") || strings.Contains(s, "Optics:") {
		t.Fatalf("output:\n%s", s)
	}
}

func TestSnapshot_acxPortWithoutCountersIsUnsupported(t *testing.T) {
	srv := scripted(t)
	withStatusOnlyPort(srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"snapshot", "-config", acxConfig(t, srv), "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	var list []map[string]any
	if err := json.Unmarshal(out.Bytes(), &list); err != nil {
		t.Fatal(err)
	}
	for _, m := range list {
		if m["interface"] == "xe-0/0/1" && m["rate_state"] == "UNSUPPORTED" && m["rx_bps"] == nil {
			return
		}
	}
	t.Fatalf("xe-0/0/1 not UNSUPPORTED:\n%s", out.String())
}

func TestTestTarget_json(t *testing.T) {
	srv := scripted(t)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", writeConfig(t, srv), "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	var p struct {
		Connection  string            `json:"connection"`
		GNMIVersion string            `json:"gnmi_version"`
		Models      map[string]string `json:"models"`
		Streams     map[string]struct {
			OK            bool `json:"ok"`
			Entities      int  `json:"entities"`
			Notifications int  `json:"notifications"`
		} `json:"streams"`
		ClockOffset *float64 `json:"clock_offset_seconds"`
		OK          bool     `json:"ok"`
	}
	if err := json.Unmarshal(out.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out.String())
	}
	if p.Connection != "ok" || p.GNMIVersion != "0.7.0" || p.Models["openconfig-interfaces"] != "supported (3.7.2)" || p.Models["openconfig-isis"] != "supported (1.7.0)" || !p.OK || p.ClockOffset == nil {
		t.Fatalf("probe = %+v", p)
	}
	if s := p.Streams["interface"]; !s.OK || s.Entities != 1 || s.Notifications < 4 {
		t.Fatalf("interface stream = %+v", s)
	}
	if s := p.Streams["lldp"]; !s.OK || s.Entities != 1 {
		t.Fatalf("lldp stream = %+v", s)
	}
	if s := p.Streams["optics"]; !s.OK || s.Entities != 1 {
		t.Fatalf("optics stream = %+v", s)
	}
	if s := p.Streams["isis"]; !s.OK || s.Entities != 1 {
		t.Fatalf("isis stream = %+v", s)
	}
	// Unreachable: still JSON, still exit 1, and no clock offset was ever
	// measured, so the Design table's failure shape has no such key.
	c2, out2, _ := newCLI(nil)
	code := c2.Run([]string{"test-target", "-config", writeConfig(t, nil), "-timeout", "300ms", "-o", "json", "fake1"})
	if code != 1 || !strings.Contains(out2.String(), `"ok": false`) || !strings.Contains(out2.String(), `"connection": "`) || strings.Contains(out2.String(), "clock_offset_seconds") {
		t.Fatalf("unreachable: code=%d out=%q", code, out2.String())
	}
}

// withRejectedLLDP makes the fake refuse the lldp subscription, connection
// and the other streams staying good, so a test can prove one failed stream
// fails the whole probe rather than being silently skipped.
func withRejectedLLDP(srv *gnmitest.Server) {
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "lldp" {
			return status.Error(codes.Unavailable, "lldp rejected")
		}
		return inner(ctx, req, send)
	}
}

// TestTestTarget_streamFailureFailsTheProbe pins that a failed stream fails
// the probe as a whole, in both renderings: nothing in runProbe's refactor
// silently drops p.OK = false on a stream error.
func TestTestTarget_streamFailureFailsTheProbe(t *testing.T) {
	srv := scripted(t)
	withRejectedLLDP(srv)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", writeConfig(t, srv), "fake1"}); code != 1 {
		t.Fatalf("code=%d out=%q", code, out.String())
	} else if !strings.Contains(out.String(), "LLDP: FAILED (") {
		t.Fatalf("text output missing the failed stream:\n%s", out.String())
	}

	c2, out2, _ := newCLI(srv)
	code := c2.Run([]string{"test-target", "-config", writeConfig(t, srv), "-o", "json", "fake1"})
	var p struct {
		Streams map[string]struct {
			OK    bool   `json:"ok"`
			Error string `json:"error"`
		} `json:"streams"`
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(out2.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out2.String())
	}
	if code != 1 || p.OK || p.Streams["lldp"].OK || p.Streams["lldp"].Error == "" {
		t.Fatalf("code=%d probe=%+v", code, p)
	}
}

func TestSubscribe_interfaceTable(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	s := out.String()
	if !strings.Contains(s, "DEVICE") || !strings.Contains(s, "Management1") || !strings.Contains(s, "UP") || !strings.Contains(s, "80.0 kbps") || !strings.Contains(s, "40.0 kbps") || !strings.Contains(s, "LIVE") || !strings.Contains(s, "oob uplink") || !strings.Contains(s, "ethernetCsmacd") || !strings.Contains(s, "1500") {
		t.Fatalf("table:\n%s", s)
	}
}

func TestSubscribe_opticsTable_andTestTargetLine(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "300ms", "fake1", "optics"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	if s := out.String(); !strings.Contains(s, "RX DBM") || !strings.Contains(s, "Management1") || !strings.Contains(s, "SFP") {
		t.Fatalf("table:\n%s", s)
	}
	c2, out2, _ := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", writeConfig(t, srv), "fake1"}); code != 0 || !strings.Contains(out2.String(), "Optics: OK (1 transceivers") {
		t.Fatalf("code=%d out=%q", code, out2.String())
	}
}

func TestSubscribe_lldpTable(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "300ms", "fake1", "lldp"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	s := out.String()
	if !strings.Contains(s, "LOCAL") || !strings.Contains(s, "Management1") || !strings.Contains(s, "oob-switch01") || !strings.Contains(s, "Ethernet1/21") || !strings.Contains(s, "PRESENT") {
		t.Fatalf("table:\n%s", s)
	}
}

func TestSubscribe_isisTable(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "300ms", "fake1", "isis"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	s := out.String()
	if !strings.Contains(s, "LEVEL") || !strings.Contains(s, "NEIGHBOR IPV4") {
		t.Fatalf("table:\n%s", s)
	}
	var row string
	for _, line := range strings.Split(s, "\n") {
		if strings.Contains(line, "Ethernet1") {
			row = line
			break
		}
	}
	// Check the adjacency row itself, not "UP" inside the "UP SINCE" header.
	if row == "" || !strings.Contains(row, "fake1") || !strings.Contains(row, "0000.0000.0001") || !strings.Contains(row, " UP ") {
		t.Fatalf("table:\n%s", s)
	}
}

func TestSubscribe_linksTable(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "300ms", "fake1", "links"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	s := out.String()
	if !strings.Contains(s, "REMOTE SYSTEM") || !strings.Contains(s, "Management1") || !strings.Contains(s, "oob-switch01") || !strings.Contains(s, "no") {
		t.Fatalf("table:\n%s", s)
	}
}

// countSubscribes wraps srv.OnSubscribe with a call counter.
func countSubscribes(srv *gnmitest.Server) func() int {
	inner := srv.OnSubscribe
	var mu sync.Mutex
	n := 0
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		mu.Lock()
		n++
		mu.Unlock()
		return inner(ctx, req, send)
	}
	return func() int {
		mu.Lock()
		defer mu.Unlock()
		return n
	}
}

func TestSubscribe_streamsOnlyTheNamedDevice(t *testing.T) {
	srv := scripted(t)
	subscribes := countSubscribes(srv)
	c, out, _ := newCLI(srv)
	cfg := writeConfig(t, srv, "fake2")
	if code := c.Run([]string{"subscribe", "-config", cfg, "-duration", "400ms", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	// Only fake1 was named: twice the per-device stream count means fake2 was streamed too.
	eosAdapter, _ := platform.Lookup("arista-eos")
	want := len(eosAdapter.Streams(platform.Options{InterfaceInterval: 100 * time.Millisecond, LLDPInterval: 30 * time.Second}))
	if got := subscribes(); got != want {
		t.Fatalf("Subscribe calls = %d, want %d (one device)", got, want)
	}
	if strings.Contains(out.String(), "fake2") {
		t.Errorf("table mentions fake2:\n%s", out.String())
	}
}

func TestIsTerminal(t *testing.T) {
	// A buffer, which is what every test injects, must never look interactive.
	if isTerminal(&bytes.Buffer{}) {
		t.Error("bytes.Buffer reported as a terminal")
	}
	// A redirected file, which is how a transcript is captured.
	f, err := os.CreateTemp(t.TempDir(), "out")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = f.Close() }()
	if isTerminal(f) {
		t.Error("regular file reported as a terminal")
	}
	// A real character device, standing in for a terminal.
	dev, err := os.OpenFile(os.DevNull, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = dev.Close() }()
	if !isTerminal(dev) {
		t.Errorf("%s is a character device but was not reported as a terminal", os.DevNull)
	}
}

func TestSubscribe_noEscapeCodesWhenNotATerminal(t *testing.T) {
	srv := scripted(t)
	c, out, _ := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "300ms", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d out=%q", code, out.String())
	}
	// Piped and redirected output must stay byte-clean, so saved
	// transcripts stay reproducible and downstream greps keep working. That
	// includes the carriage returns terminal frames need in raw mode.
	if strings.ContainsAny(out.String(), "\033\r") {
		t.Errorf("escape code or CR leaked into non-terminal output:\n%q", out.String())
	}
}

func TestLogger_oneHandlerPerProcess(t *testing.T) {
	c, _, _ := newCLI(nil)
	cfg := config.Default()
	// serve builds a logger for itself and load builds one for the engine. A
	// slog handler locks only its own mutex, so two handlers over one Stderr are
	// two unsynchronised writers: the engine's stream goroutine and the main
	// goroutine then race on the same writer.
	first, second := c.logger(cfg), c.logger(cfg)
	if first != second {
		t.Error("logger() returns a new handler per call; concurrent writers race on Stderr")
	}
}

func TestFormatBits(t *testing.T) {
	cases := map[float64]string{0: "0 bps", 562: "562 bps", 3_700_000: "3.7 Mbps", 72_830_000_000: "72.8 Gbps", 80_000: "80.0 kbps"}
	for in, want := range cases {
		if got := formatBits(&in); got != want {
			t.Errorf("formatBits(%v) = %q, want %q", in, got, want)
		}
	}
	if got := formatBits(nil); got != "-" {
		t.Errorf("nil = %q", got)
	}
}

func TestFormatBits_notARate_isDash(t *testing.T) {
	for _, in := range []float64{math.NaN(), math.Inf(1), math.Inf(-1), -5} {
		if got := formatBits(&in); got != "-" {
			t.Errorf("formatBits(%v) = %q, want -", in, got)
		}
	}
}

func TestServe_servesRESTAndStopsCleanly(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("server did not start: %s", errb.String())
	}
	deadline := time.Now().Add(3 * time.Second)
	var body string
	for time.Now().Before(deadline) {
		resp, err := http.Get("http://" + addr + "/api/v1/devices/fake1/interfaces/Management1")
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			body = string(b)
			if resp.StatusCode == 200 && strings.Contains(body, `"rx_bps":80000`) {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !strings.Contains(body, `"rx_bps":80000`) {
		t.Fatalf("REST did not serve live state: %s", body)
	}
	if resp, err := http.Get("http://" + addr + "/api/v1/health"); err != nil || resp.StatusCode != 200 {
		t.Fatalf("health: %v %v", resp, err)
	}
	// WebSocket stream is mounted and fed by the engine. The search below is bounded
	// by time rather than by a message count: the hub coalesces per entity and flushes
	// a map, so arrival order between entities is not deterministic, and the LLDP
	// stream can reach sync after the interface stream has already produced rates.
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer wsCancel()
	conn, _, err := websocket.Dial(wsCtx, "ws://"+addr+"/api/v1/stream", nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer func() { _ = conn.CloseNow() }()
	if err := conn.Write(wsCtx, websocket.MessageText, []byte(`{"subscribe":{"devices":["fake1"],"metrics":["interface.rx_bps","lldp.neighbor"],"snapshot":true}}`)); err != nil {
		t.Fatal(err)
	}
	var sawIface, sawLLDP bool
	wsDeadline := time.Now().Add(15 * time.Second)
	for (!sawIface || !sawLLDP) && time.Now().Before(wsDeadline) {
		_, data, err := conn.Read(wsCtx)
		if err != nil {
			t.Fatalf("ws read: %v", err)
		}
		m := string(data)
		sawIface = sawIface || (strings.Contains(m, `"type":"interface_update"`) && strings.Contains(m, `"rx_bps":80000`))
		sawLLDP = sawLLDP || strings.Contains(m, `"type":"lldp_update"`)
	}
	if !sawIface || !sawLLDP {
		t.Fatalf("stream did not deliver interface and lldp updates (iface=%v lldp=%v)", sawIface, sawLLDP)
	}
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit code %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop after cancel")
	}
}

func TestServe_exposesPrometheusMetrics(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("server did not start: %s", errb.String())
	}
	var body string
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := http.Get("http://" + addr + "/metrics")
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			body = string(b)
			if strings.Contains(body, "network_interface_rx_bits_per_second") && strings.Contains(body, "network_lldp_neighbor_count") {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	for _, want := range []string{
		`network_interface_rx_bits_per_second{device="fake1",interface="Management1"} 80000`,
		`network_interface_oper_state{device="fake1",interface="Management1"} 1`,
		`network_interface_rx_bytes_total{device="fake1",interface="Management1"} 2000`,
		`network_lldp_neighbor_count{device="fake1",interface="Management1"} 1`,
		"netstatex_devices_total 1",
		"netstatex_telemetry_updates_total",
		"netstatex_websocket_clients 0",
		"go_goroutines",
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %q in /metrics", want)
		}
	}
	cancel()
	<-done
}

func TestServe_servesEvents(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("server did not start: %s", errb.String())
	}
	deadline := time.Now().Add(3 * time.Second)
	var body string
	for time.Now().Before(deadline) {
		resp, err := http.Get("http://" + addr + "/api/v1/events?device=fake1")
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			body = string(b)
			if strings.Contains(body, `"to":"LIVE"`) && strings.Contains(body, `"change":"appeared"`) {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !strings.Contains(body, `"to":"LIVE"`) || !strings.Contains(body, `"interface":"Management1"`) {
		t.Fatalf("events not served: %s", body)
	}
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit code %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
}

// selfSigned writes a certificate for 127.0.0.1 and returns the files and a pool that trusts it.
func selfSigned(t *testing.T) (certFile, keyFile string, pool *x509.CertPool) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "netstatex-test"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	certFile, keyFile = filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	if err := os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600); err != nil {
		t.Fatal(err)
	}
	cert, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	pool = x509.NewCertPool()
	pool.AddCert(cert)
	return certFile, keyFile, pool
}

func TestServe_bearerTokenAndTLS(t *testing.T) {
	srv := scripted(t)
	certFile, keyFile, pool := selfSigned(t)
	t.Setenv("NSX_API_TOKEN", "s3cret")
	f := writeConfig(t, srv)
	body, _ := os.ReadFile(f)
	body = []byte(strings.Replace(string(body), `server: { listen: "127.0.0.1:0" }`,
		"server:\n  listen: \"127.0.0.1:0\"\n  tls: { cert_file: "+certFile+", key_file: "+keyFile+" }\n  auth: { bearer_token_env: NSX_API_TOKEN }", 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatal("server did not start")
	}
	client := &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}}
	get := func(path, token string) int {
		req, _ := http.NewRequest(http.MethodGet, "https://"+addr+path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	if code := get("/api/v1/health", ""); code != 401 {
		t.Fatalf("health without token = %d", code)
	}
	if code := get("/metrics", "wrong"); code != 401 {
		t.Fatalf("metrics with a wrong token = %d", code)
	}
	if code := get("/api/v1/health", "s3cret"); code != 200 {
		t.Fatalf("health with token = %d", code)
	}
	if code := get("/ready", ""); code == 401 {
		t.Fatal("/ready required a token")
	}
	// Go answers a plaintext request on a TLS listener with a synthetic 400; the resource is never served.
	if resp, err := http.Get("http://" + addr + "/api/v1/health"); err == nil {
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("plain HTTP on the TLS listener = %d", resp.StatusCode)
		}
	}
	// The WebSocket upgrade sits behind the same check.
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer wsCancel()
	if _, resp, err := websocket.Dial(wsCtx, "wss://"+addr+"/api/v1/stream", &websocket.DialOptions{HTTPClient: client}); err == nil || resp == nil || resp.StatusCode != 401 {
		t.Fatalf("ws without token: err=%v resp=%v", err, resp)
	}
	conn, _, err := websocket.Dial(wsCtx, "wss://"+addr+"/api/v1/stream", &websocket.DialOptions{HTTPClient: client, HTTPHeader: http.Header{"Authorization": {"Bearer s3cret"}}})
	if err != nil {
		t.Fatalf("ws with token: %v", err)
	}
	_ = conn.CloseNow()
	// The transport can lose a dial race and park a connection it never sends a
	// request on. The server keeps such a connection in StateNew, and Shutdown
	// will not reclaim it until it has sat there five seconds, which is the whole
	// budget serve allows. Drop the pool before asking serve to stop.
	client.CloseIdleConnections()
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
	logs := errb.String()
	if !strings.Contains(logs, "auth=true") || !strings.Contains(logs, "tls=true") {
		t.Fatalf("listen log lacks auth/tls flags:\n%s", logs)
	}
	// The plaintext probe above always fails its TLS handshake; net/http must log
	// that through the process logger, not the stdlib default logger straight to
	// the real stderr, so it honours logging.level/logging.format like everything else.
	if !strings.Contains(logs, "level=WARN") || !strings.Contains(logs, "TLS handshake error") {
		t.Fatalf("net/http server errors were not routed through the process logger:\n%s", logs)
	}
}

// TestServe_badCertFailsBeforeListening holds the port itself: were the pair
// loaded after net.Listen, the failure would name the listen, not the file.
func TestServe_badCertFailsBeforeListening(t *testing.T) {
	srv := scripted(t)
	taken, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = taken.Close() }()
	f := writeConfig(t, srv)
	body, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), `server: { listen: "127.0.0.1:0" }`,
		"server:\n  listen: \""+taken.Addr().String()+"\"\n  tls: { cert_file: /nonexistent/api.pem, key_file: /nonexistent/api-key.pem }", 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, _, errb := newCLI(srv)
	if code := c.Run([]string{"serve", "-config", f}); code != 1 || !strings.Contains(errb.String(), "server.tls") {
		t.Fatalf("exit %d: %s", code, errb.String())
	}
}

func TestSubscribe_manyDevices(t *testing.T) {
	eosAdapter, _ := platform.Lookup("arista-eos")
	perDev := len(eosAdapter.Streams(platform.Options{InterfaceInterval: 100 * time.Millisecond, LLDPInterval: 30 * time.Second}))
	cases := []struct {
		arg             string
		extras          []string
		wantSubscribes  int
		present, absent []string
	}{
		// A comma list streams exactly the named devices.
		{"fake1,fake2", []string{"fake2", "fake3"}, 2 * perDev, []string{"fake1", "fake2"}, []string{"fake3"}},
		// all streams every configured device.
		{"all", []string{"fake2"}, 2 * perDev, []string{"fake1", "fake2"}, nil},
		// A repeated name is one device, not two sessions to one router.
		{"fake1,fake1", []string{"fake2"}, perDev, []string{"fake1"}, []string{"fake2"}},
	}
	for _, tc := range cases {
		t.Run(tc.arg, func(t *testing.T) {
			srv := scripted(t)
			subscribes := countSubscribes(srv)
			c, out, errb := newCLI(srv)
			if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv, tc.extras...), "-duration", "400ms", tc.arg, "interface"}); code != 0 {
				t.Fatalf("code=%d err=%q", code, errb.String())
			}
			// arista-eos opens four streams per device: interface, lldp, optics, isis.
			if got := subscribes(); got != tc.wantSubscribes {
				t.Errorf("Subscribe calls = %d, want %d", got, tc.wantSubscribes)
			}
			for _, name := range tc.present {
				if !strings.Contains(out.String(), name) {
					t.Errorf("table lacks %s:\n%s", name, out.String())
				}
			}
			for _, name := range tc.absent {
				if strings.Contains(out.String(), name) {
					t.Errorf("table mentions %s, which was not asked for:\n%s", name, out.String())
				}
			}
		})
	}
}

// withEthernet1 adds a second interface whose counters move four times faster
// than Management1's, so a sort by rate has something to reorder.
func withEthernet1(srv *gnmitest.Server) {
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "interfaces" {
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), gnmitest.Uint(1000)))
			_ = send(gnmitest.Update(10*sec+step, gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "counters", "in-octets"), gnmitest.Uint(5000)))
		}
		return inner(ctx, req, send)
	}
}

// lastFrame returns the output from the final table header onwards.
func lastFrame(s string) string {
	return s[strings.LastIndex(s, "DEVICE"):]
}

func TestSubscribe_sortFlag(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-down", "-sort", "rx", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	// By name Ethernet1 comes first; by receive rate Management1 (80 kbps) sorts
	// ahead of Ethernet1 (320 kbps).
	frame := lastFrame(out.String())
	m, e := strings.Index(frame, "Management1"), strings.Index(frame, "Ethernet1")
	if m < 0 || e < 0 || m > e {
		t.Fatalf("-sort rx did not order by rate:\n%s", frame)
	}

	srv2 := scripted(t)
	subscribes := countSubscribes(srv2)
	c2, _, errb2 := newCLI(srv2)
	code := c2.Run([]string{"subscribe", "-config", writeConfig(t, srv2), "-sort", "bogus", "fake1"})
	if code != 1 || !strings.Contains(errb2.String(), "bogus") || !strings.Contains(errb2.String(), "rx%") {
		t.Fatalf("unknown column: code=%d err=%q", code, errb2.String())
	}
	if subscribes() != 0 {
		t.Error("an unknown sort column was rejected only after streaming had started")
	}
}

func TestSubscribe_quitKey(t *testing.T) {
	srv := scripted(t)
	c, _, errb := newCLI(srv)
	c.Stdin = strings.NewReader("q")
	start := time.Now()
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "10s", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	if el := time.Since(start); el > 5*time.Second {
		t.Fatalf("q did not stop the live view: ran %s of a 10s duration", el)
	}
}

func TestSubscribe_keyReversesSort(t *testing.T) {
	srv := scripted(t)
	c, out, errb := newCLI(srv)
	c.Stdin = strings.NewReader("r")
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv, "fake2"), "-duration", "400ms", "fake1,fake2", "interface"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	frame := lastFrame(out.String())
	if f1, f2 := strings.Index(frame, "fake1"), strings.Index(frame, "fake2"); f1 < 0 || f2 < 0 || f2 > f1 {
		t.Fatalf("r did not reverse the device order:\n%s", frame)
	}
}

func TestSubscribe_filterFlag(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-down", "-filter", "rx>100k", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	// Ethernet1 runs at 320 kbps, Management1 at 80.
	frame := lastFrame(out.String())
	if !strings.Contains(frame, "Ethernet1") || strings.Contains(frame, "Management1") {
		t.Fatalf("-filter rx>100k kept the wrong rows:\n%s", frame)
	}

	srv2 := scripted(t)
	subscribes := countSubscribes(srv2)
	c2, _, errb2 := newCLI(srv2)
	code := c2.Run([]string{"subscribe", "-config", writeConfig(t, srv2), "-filter", "bogus>1", "fake1"})
	if code != 1 || !strings.Contains(errb2.String(), "bogus") {
		t.Fatalf("unknown column: code=%d err=%q", code, errb2.String())
	}
	if subscribes() != 0 {
		t.Error("a bad filter was rejected only after streaming had started")
	}
}

func TestSubscribe_repeatedFilterIsOr(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv) // Ethernet1 at 320 kbps, Management1 at 80 kbps
	c, out, errb := newCLI(srv)
	// -down: Ethernet1 reports no oper-status, so the table would hide it.
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-down", "-filter", "rx<100k", "-filter", "rx>300k", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	// ifaceLine, not strings.Contains: Management1's own NEIGHBOR cell reads
	// "oob-switch01 Ethernet1/21", which contains "Ethernet1" as a substring,
	// so a mutation keeping only the first -filter (rx<100k, Management1 only)
	// would still pass a plain frame-wide substring check.
	frame := lastFrame(out.String())
	ifaceLine(t, frame, "Ethernet1")
	ifaceLine(t, frame, "Management1")
	c2, out2, _ := newCLI(srv)
	_ = c2.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-down", "-filter", "rx<100k", "fake1", "interface"})
	// findIfaceLine, not strings.Contains, for the same reason.
	frame2 := lastFrame(out2.String())
	if _, _, ok := findIfaceLine(frame2, "Ethernet1"); ok {
		t.Fatalf("single filter changed, kept Ethernet1:\n%s", frame2)
	}
	ifaceLine(t, frame2, "Management1")
	// device~fake1 already matches every row (fake1 is the only device), so
	// this case does not exercise the OR: it proves the state-term scan runs
	// over every flag, not just the first, so state!=up in the second flag
	// still un-hides Ethernet1.
	c3, out3, _ := newCLI(srv)
	_ = c3.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-filter", "device~fake1", "-filter", "state!=up", "fake1", "interface"})
	frame3 := lastFrame(out3.String())
	ifaceLine(t, frame3, "Management1")
	ifaceLine(t, frame3, "Ethernet1")
}

// findIfaceLine reports whether the frame has a table row for one interface,
// and where it sits. It matches the INTERFACE column rather than the whole
// frame: a port name also shows up in another row's NEIGHBOR text.
func findIfaceLine(frame, iface string) (int, string, bool) {
	for i, line := range strings.Split(frame, "\n") {
		if f := strings.Fields(line); len(f) > 1 && f[1] == iface {
			return i, line, true
		}
	}
	return 0, "", false
}

// ifaceLine is findIfaceLine for a row the test requires.
func ifaceLine(t *testing.T, frame, iface string) (int, string) {
	t.Helper()
	i, line, ok := findIfaceLine(frame, iface)
	if !ok {
		t.Fatalf("no %s row in:\n%s", iface, frame)
	}
	return i, line
}

func TestSubscribe_interfaceTableNamesTheNeighbor(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv)
	c, out, errb := newCLI(srv)
	// No domain argument: this is the table an operator gets by default, with
	// -down so the port that reports no state stays in it.
	if code := c.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-down", "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	frame := lastFrame(out.String())
	if !strings.Contains(frame, "NEIGHBOR") {
		t.Fatalf("the interface table has no NEIGHBOR column:\n%s", frame)
	}
	if _, line := ifaceLine(t, frame, "Management1"); !strings.Contains(line, "oob-switch01 Ethernet1/21") {
		t.Errorf("Management1 does not name the neighbour LLDP reported: %q", line)
	}
	// Ethernet1 reported no description and has no neighbour, so its fields line
	// up one per column: device, interface, description, neighbour.
	if _, line := ifaceLine(t, frame, "Ethernet1"); strings.Fields(line)[3] != "-" {
		t.Errorf("a port with no neighbour must read -, got %q", line)
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"subscribe", "-config", writeConfig(t, srv), "-duration", "400ms", "-down", "-sort", "neighbor", "fake1"}); code != 0 {
		t.Fatalf("-sort neighbor: code=%d err=%q", code, errb2.String())
	}
	// Sorted by the new column, the port that has a neighbour comes before the
	// dash, which sorts last whichever way the column runs.
	frame2 := lastFrame(out2.String())
	mgmt, _ := ifaceLine(t, frame2, "Management1")
	eth, _ := ifaceLine(t, frame2, "Ethernet1")
	if mgmt > eth {
		t.Errorf("-sort neighbor did not order by the neighbour text:\n%s", frame2)
	}
}

func TestSubscribe_hidesPortsThatAreNotUp(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv) // counters only: Ethernet1 reports no oper-status
	cfg := writeConfig(t, srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", cfg, "-duration", "400ms", "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	frame := lastFrame(out.String())
	ifaceLine(t, frame, "Management1")
	if _, line, ok := findIfaceLine(frame, "Ethernet1"); ok {
		t.Errorf("a port that is not UP is shown by default: %q", line)
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"subscribe", "-config", cfg, "-duration", "400ms", "-down", "fake1"}); code != 0 {
		t.Fatalf("-down: code=%d err=%q", code, errb2.String())
	}
	frame2 := lastFrame(out2.String())
	ifaceLine(t, frame2, "Management1")
	ifaceLine(t, frame2, "Ethernet1")

	// -filter narrows what the hide leaves rather than replacing it.
	c3, out3, errb3 := newCLI(srv)
	if code := c3.Run([]string{"subscribe", "-config", cfg, "-duration", "400ms", "-filter", "neighbor!=-", "fake1"}); code != 0 {
		t.Fatalf("-filter: code=%d err=%q", code, errb3.String())
	}
	frame3 := lastFrame(out3.String())
	ifaceLine(t, frame3, "Management1")
	if _, line, ok := findIfaceLine(frame3, "Ethernet1"); ok {
		t.Errorf("-filter neighbor!=- kept a port that is not UP: %q", line)
	}
}

// A -filter that constrains state is the operator asking to see states, so the
// run starts with the hidden ports shown; a filter on any other column does not.
func TestSubscribe_filterOnStateShowsEveryState(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv) // counters only: Ethernet1 reports no oper-status
	cfg := writeConfig(t, srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"subscribe", "-config", cfg, "-duration", "400ms", "-filter", "state!=up", "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	frame := lastFrame(out.String())
	ifaceLine(t, frame, "Ethernet1")
	if _, line, ok := findIfaceLine(frame, "Management1"); ok {
		t.Errorf("-filter state!=up kept a port that is UP: %q", line)
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"subscribe", "-config", cfg, "-duration", "400ms", "-filter", "device~fake1", "fake1"}); code != 0 {
		t.Fatalf("device filter: code=%d err=%q", code, errb2.String())
	}
	frame2 := lastFrame(out2.String())
	ifaceLine(t, frame2, "Management1")
	if _, line, ok := findIfaceLine(frame2, "Ethernet1"); ok {
		t.Errorf("a filter on another column showed a port that is not UP: %q", line)
	}
}

func TestServe_reloadsDevicesOnSIGHUP(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatal("server did not start")
	}
	// A dedicated client, not http.Get's shared DefaultClient: the polling below
	// fires enough requests that the transport's dial race (see
	// TestServe_bearerTokenAndTLS) can park a connection in StateNew, and
	// Shutdown then sits on it for its whole 5s budget, leaving nothing before
	// this test's own timeout for stopEngine to finish. Idle connections are
	// dropped before cancel so Shutdown never has to wait on one.
	client := &http.Client{}
	status := func(path string) int {
		resp, err := client.Get("http://" + addr + path)
		if err != nil {
			return 0
		}
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	if status("/api/v1/devices/fake2") != 404 {
		t.Fatal("fake2 exists before the reload")
	}
	writeConfigAt(t, f, srv, "fake2")
	if err := syscall.Kill(syscall.Getpid(), syscall.SIGHUP); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for status("/api/v1/devices/fake2") != 200 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if status("/api/v1/devices/fake2") != 200 {
		t.Fatal("fake2 not served after SIGHUP")
	}
	// A broken file is logged and changes nothing.
	if err := os.WriteFile(f, []byte("devices: [\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Kill(syscall.Getpid(), syscall.SIGHUP); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if status("/api/v1/devices/fake2") != 200 || status("/api/v1/devices/fake1") != 200 {
		t.Fatal("a bad reload disturbed the running devices")
	}
	client.CloseIdleConnections()
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit code %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop")
	}
	logs := errb.String()
	if !strings.Contains(logs, "config reloaded") || !strings.Contains(logs, "added=[fake2]") || !strings.Contains(logs, "config reload failed") {
		t.Fatalf("reload log lines missing:\n%s", logs)
	}
}

func TestSnapshot_jsonMatchesRESTShape_andTable(t *testing.T) {
	srv := scripted(t)
	withEthernet1(srv)
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	var list []map[string]any
	if err := json.Unmarshal(out.Bytes(), &list); err != nil || len(list) != 2 {
		t.Fatalf("json: %v\n%s", err, out.String())
	}
	m := list[1]
	if m["device"] != "fake1" || m["interface"] != "Management1" || m["rx_bps"] != 80000.0 || m["oper_state"] != "UP" || m["rate_state"] != "OK" {
		t.Fatalf("object = %v", m)
	}
	for _, k := range []string{"telemetry_state", "capacity_bps", "rx_utilization", "last_update", "device_timestamp"} {
		if _, has := m[k]; !has {
			t.Fatalf("REST field %q missing from the CLI object: %v", k, m)
		}
	}
	// Filtered JSON keeps only what the table filter would.
	c2, out2, _ := newCLI(srv)
	if code := c2.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "json", "-filter", "rx>100k", "fake1"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	if err := json.Unmarshal(out2.Bytes(), &list); err != nil || len(list) != 1 || list[0]["interface"] != "Ethernet1" {
		t.Fatalf("filtered json: %v %s", err, out2.String())
	}
	// -filter on the NEIGHBOR column: it is a table-only cell, built by
	// printJSON the same way printTable builds it, and absent from the
	// InterfaceDTO the row is filtered against. Only Management1 has a
	// neighbour ("oob-switch01 Ethernet1/21"); Ethernet1's is "-".
	c2b, out2b, _ := newCLI(srv)
	if code := c2b.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "json", "-filter", "neighbor~oob", "fake1"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	if err := json.Unmarshal(out2b.Bytes(), &list); err != nil || len(list) != 1 || list[0]["interface"] != "Management1" {
		t.Fatalf("neighbor-filtered json: %v %s", err, out2b.String())
	}
	// Table output is the plain table, sorted by the requested column, printed once.
	c3, out3, _ := newCLI(srv)
	if code := c3.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-sort", "rx", "fake1"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	s := out3.String()
	if strings.Count(s, "DEVICE") != 1 || strings.ContainsAny(s, "\x1b\r") {
		t.Fatalf("table:\n%s", s)
	}
	// Management1 (80 kbps) must sort ahead of Ethernet1 (320 kbps); a plain
	// strings.Index on "Ethernet1" would also match inside Management1's own
	// NEIGHBOR cell ("oob-switch01 Ethernet1/21"), so compare table rows instead.
	mgmt, _ := ifaceLine(t, s, "Management1")
	eth, _ := ifaceLine(t, s, "Ethernet1")
	if mgmt > eth {
		t.Fatalf("-sort rx did not order the table by rate:\n%s", s)
	}
	// lldp domain.
	c4, out4, _ := newCLI(srv)
	if code := c4.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "json", "fake1", "lldp"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	if err := json.Unmarshal(out4.Bytes(), &list); err != nil || len(list) != 1 || list[0]["neighbor_id"] != "00:11:22:33:44:55|Ethernet1/21" {
		t.Fatalf("lldp json: %v %s", err, out4.String())
	}
	// optics and links, the other two domains subscribe knows.
	c5, out5, _ := newCLI(srv)
	if code := c5.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "json", "fake1", "optics"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	if err := json.Unmarshal(out5.Bytes(), &list); err != nil || len(list) != 1 || list[0]["interface"] != "Management1" || list[0]["form_factor"] != "SFP" {
		t.Fatalf("optics json: %v %s", err, out5.String())
	}
	c6, out6, _ := newCLI(srv)
	if code := c6.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "json", "fake1", "links"}); code != 0 {
		t.Fatalf("code=%d", code)
	}
	if err := json.Unmarshal(out6.Bytes(), &list); err != nil || len(list) != 1 {
		t.Fatalf("links json (one half link to the OOB switch): %v %s", err, out6.String())
	}
}

func TestSnapshot_unreachableDeviceExits1WithPartialOutput(t *testing.T) {
	srv := scripted(t)
	// The in-memory dialer ignores addresses, so fake2 is made unreachable by
	// its credentials: the fake refuses every stream for the user "never".
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if md, _ := metadata.FromIncomingContext(ctx); slices.Contains(md.Get("username"), "never") {
			return status.Error(codes.Unavailable, "fake2 is down")
		}
		return inner(ctx, req, send)
	}
	f := writeConfig(t, srv, "fake2")
	body, _ := os.ReadFile(f)
	old := "name: fake2\n    address: " + srv.Address() + "\n    platform: arista-eos\n    auth: { username: u,"
	if !strings.Contains(string(body), old) {
		t.Fatalf("config layout changed:\n%s", body)
	}
	body = []byte(strings.Replace(string(body), old, strings.Replace(old, "username: u,", "username: never,", 1), 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, out, errb := newCLI(srv)
	code := c.Run([]string{"snapshot", "-config", f, "-wait", "1s", "-o", "json", "all"})
	// The summary line, not a bare mention of fake2: the engine's own
	// disconnect logs name it too, and would pass even if the summary itself
	// never printed. It is the last line, after the engine has stopped.
	lines := strings.Split(strings.TrimRight(errb.String(), "\n"), "\n")
	summary := lines[len(lines)-1]
	if code != 1 || !strings.HasPrefix(summary, "error: not synced within -wait: ") || !strings.Contains(summary, "fake2") ||
		!strings.Contains(out.String(), `"interface": "Management1"`) {
		t.Fatalf("code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	c2, _, errb2 := newCLI(srv)
	if code := c2.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-o", "xml", "fake1"}); code != 1 || !strings.Contains(errb2.String(), "xml") {
		t.Fatalf("bad -o: code=%d err=%q", code, errb2.String())
	}
}

// withRejectedComponents makes the fake refuse the optics subscription (its
// first path element is "components"), leaving interface and lldp untouched:
// optics is its own RPC precisely so a platform that rejects it cannot take
// the other domains down with it.
func withRejectedComponents(srv *gnmitest.Server) {
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "components" {
			return status.Error(codes.Unavailable, "components rejected")
		}
		return inner(ctx, req, send)
	}
}

// withRejectedISIS makes the fake refuse the isis subscription (its first path
// element is "network-instances"), leaving the other streams untouched.
func withRejectedISIS(srv *gnmitest.Server) {
	inner := srv.OnSubscribe
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		if req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName() == "network-instances" {
			return status.Error(codes.Unavailable, "network-instances rejected")
		}
		return inner(ctx, req, send)
	}
}

// TestTestTarget_rejectedISISFailsProbe pins that a device refusing the
// adjacency path fails test-target on the IS-IS line, the other streams
// staying good: isis is its own RPC like optics.
func TestTestTarget_rejectedISISFailsProbe(t *testing.T) {
	srv := scripted(t)
	withRejectedISIS(srv)
	c, out, _ := newCLI(srv)
	code := c.Run([]string{"test-target", "-config", writeConfig(t, srv), "fake1"})
	if s := out.String(); code != 1 || !strings.Contains(s, "IS-IS: FAILED") || !strings.Contains(s, "Optics: OK (1 transceivers") {
		t.Fatalf("code=%d out=%q", code, s)
	}
}

func TestSnapshot_waitsOnlyForDomainsTheOutputNeeds(t *testing.T) {
	srv := scripted(t)
	withRejectedComponents(srv)
	c, out, errb := newCLI(srv)
	start := time.Now()
	if code := c.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-wait", "2s", "-o", "json", "fake1", "interface"}); code != 0 {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
	if el := time.Since(start); el >= 2*time.Second {
		t.Fatalf("waited the full -wait for a domain the interface output does not need: %s", el)
	}
	if !strings.Contains(out.String(), `"interface": "Management1"`) {
		t.Fatalf("interface output incomplete:\n%s", out.String())
	}

	c2, _, errb2 := newCLI(srv)
	if code := c2.Run([]string{"snapshot", "-config", writeConfig(t, srv), "-wait", "2s", "fake1", "optics"}); code != 1 || !strings.Contains(errb2.String(), "fake1 (optics)") {
		t.Fatalf("code=%d err=%q", code, errb2.String())
	}
}

// TestSnapshot_skipsDevicesWithoutTheDomain pins that an openconfig device
// (the generic adapter has no isis stream) does not block `snapshot all isis`:
// it never counts as missing, and fake1 (arista-eos) still reports its
// adjacency.
func TestSnapshot_skipsDevicesWithoutTheDomain(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv, "fake2")
	body, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	old := "name: fake2\n    address: " + srv.Address() + "\n    platform: arista-eos"
	if !strings.Contains(string(body), old) {
		t.Fatalf("config layout changed:\n%s", body)
	}
	body = []byte(strings.Replace(string(body), old, strings.Replace(old, "platform: arista-eos", "platform: openconfig", 1), 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"snapshot", "-config", f, "-wait", "2s", "-o", "json", "all", "isis"}); code != 0 {
		t.Fatalf("code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	var list []map[string]any
	if err := json.Unmarshal(out.Bytes(), &list); err != nil || len(list) != 1 || list[0]["device"] != "fake1" {
		t.Fatalf("json: %v\n%s", err, out.String())
	}
}

// TestSnapshot_failsFastWhenNoDeviceStreamsDomain pins that snapshot does not
// burn the whole -wait when the only device in scope will never register the
// requested domain (an openconfig device has no isis stream).
func TestSnapshot_failsFastWhenNoDeviceStreamsDomain(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	body, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), "platform: arista-eos", "platform: openconfig", 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, _, errb := newCLI(srv)
	start := time.Now()
	code := c.Run([]string{"snapshot", "-config", f, "-wait", "2s", "fake1", "isis"})
	if el := time.Since(start); el >= 2*time.Second {
		t.Fatalf("waited the full -wait when no device streams the domain: %s", el)
	}
	if code != 1 || !strings.Contains(errb.String(), "no device streams isis") {
		t.Fatalf("code=%d err=%q", code, errb.String())
	}
}

// TestSnapshot_interfaceSucceedsWhenLLDPDisabled pins that disabling LLDP
// (an optional enrichment domain for the interface table's NEIGHBOR column)
// does not reject an interface snapshot, while requesting lldp directly still
// fails fast.
func TestSnapshot_interfaceSucceedsWhenLLDPDisabled(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	body, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	body = []byte(strings.Replace(string(body), "stale_after: 500ms }", "stale_after: 500ms, domains: { lldp: { enabled: false } } }", 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"snapshot", "-config", f, "-wait", "2s", "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("interface snapshot with lldp disabled failed: code=%d err=%q", code, errb.String())
	}
	var rows []map[string]any
	if err := json.Unmarshal(out.Bytes(), &rows); err != nil || len(rows) == 0 {
		t.Fatalf("json = %q err=%v, want non-empty interface rows", out.String(), err)
	}
	// Requesting lldp directly when disabled must still fail fast.
	c2, _, errb2 := newCLI(srv)
	if code := c2.Run([]string{"snapshot", "-config", f, "-wait", "2s", "fake1", "lldp"}); code != 1 || !strings.Contains(errb2.String(), "no device streams lldp") {
		t.Fatalf("lldp snapshot with lldp disabled: code=%d err=%q", code, errb2.String())
	}
}

// TestAwaitSync_recheckAfterSettleCatchesADrop exercises awaitSync directly
// against the store: SetStream, not a real gNMI stream, drives the domain
// live and then drops it during the settle, so this does not depend on the
// staleness ticker's timing.
func TestAwaitSync_recheckAfterSettleCatchesADrop(t *testing.T) {
	st := state.New(state.Options{}, nil)
	st.AddDevice(state.Device{Name: "fake1"})
	need := []semantic.Domain{semantic.DomainLLDP}
	st.SetStream("fake1", semantic.DomainLLDP, gnmi.StreamSynced, nil, time.Now())
	if missing := notLive(st, need); len(missing) != 0 {
		t.Fatalf("not live right after sync: %v", missing)
	}
	go func() {
		time.Sleep(20 * time.Millisecond)
		st.SetStream("fake1", semantic.DomainLLDP, gnmi.StreamDisconnected, errors.New("blip"), time.Now())
	}()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	missing := awaitSync(ctx, st, need, 100*time.Millisecond)
	if len(missing) != 1 || !strings.Contains(missing[0], "fake1") || !strings.Contains(missing[0], "lldp") {
		t.Fatalf("settle re-check did not report the drop: %v", missing)
	}
}

// TestDomainsFor_isisTopologyWaitsOnLSDBSynced pins that isis-nodes and
// isis-links both depend on the lsdb domain, and that a device only counts as
// live for them once its LSDB stream has Synced (reusing notLive's existing
// device-domain check, the way Part 1 reuses it for isis).
func TestDomainsFor_isisTopologyWaitsOnLSDBSynced(t *testing.T) {
	for _, domain := range []string{"isis-nodes", "isis-links"} {
		if got := domainsFor(domain); len(got) != 1 || got[0] != semantic.DomainLSDB {
			t.Fatalf("domainsFor(%q) = %v, want [lsdb]", domain, got)
		}
	}
	st := state.New(state.Options{}, nil)
	st.AddDevice(state.Device{Name: "fake1", Domains: []semantic.Domain{semantic.DomainLSDB}})
	need := domainsFor("isis-nodes")
	if missing := notLive(st, need); len(missing) != 1 || !strings.Contains(missing[0], "lsdb") {
		t.Fatalf("expected fake1 missing before the lsdb stream synced: %v", missing)
	}
	st.SetStream("fake1", semantic.DomainLSDB, gnmi.StreamConnected, nil, time.Now())
	st.Apply([]semantic.Observation{{Domain: semantic.DomainLSDB, Device: "fake1",
		Extra: &semantic.Scope{Level: 2, LSP: "0000.0000.0001.00-00"}, Field: semantic.LSDBSequence, Uint: 1,
		DeviceTS: time.Now(), RecvTS: time.Now()}})
	// Apply makes the lsdb domain Live on its first observation, about 20s
	// before StreamSynced swaps the committed copy in: the device must still
	// be named as not ready for a topology snapshot.
	if missing := notLive(st, need); len(missing) != 1 || !strings.Contains(missing[0], "lsdb") {
		t.Fatalf("expected fake1 still missing before StreamSynced despite a live lsdb observation: %v", missing)
	}
	st.SetStream("fake1", semantic.DomainLSDB, gnmi.StreamSynced, nil, time.Now())
	if missing := notLive(st, need); len(missing) != 0 {
		t.Fatalf("lsdb not reported live once Synced: %v", missing)
	}
}

func TestServe_websocketOrigins_allowsOnlyConfiguredOrigin(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	body, _ := os.ReadFile(f)
	body = []byte(strings.Replace(string(body), `server: { listen: "127.0.0.1:0" }`,
		"server:\n  listen: \"127.0.0.1:0\"\n  websocket_origins: [dash.example.net]", 1))
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("server did not start: %s", errb.String())
	}
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wsCancel()
	dial := func(origin string) (*websocket.Conn, *http.Response, error) {
		return websocket.Dial(wsCtx, "ws://"+addr+"/api/v1/stream", &websocket.DialOptions{HTTPHeader: http.Header{"Origin": {origin}}})
	}
	conn, _, err := dial("https://dash.example.net")
	if err != nil {
		t.Fatalf("configured origin refused: %v", err)
	}
	_ = conn.CloseNow()
	if conn, resp, err := dial("http://evil.example"); err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		if conn != nil {
			_ = conn.CloseNow()
		}
		t.Fatalf("foreign origin: resp=%v err=%v; want 403", resp, err)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop after cancel")
	}
}

// blockingCollector holds every scrape open until release is closed.
type blockingCollector struct {
	desc             *prometheus.Desc
	entered, release chan struct{}
}

func (c blockingCollector) Describe(ch chan<- *prometheus.Desc) { ch <- c.desc }
func (c blockingCollector) Collect(ch chan<- prometheus.Metric) {
	c.entered <- struct{}{}
	<-c.release
	ch <- prometheus.MustNewConstMetric(c.desc, prometheus.GaugeValue, 1)
}

func TestMetricsHandler_overlappingScrape_isRefusedWith503(t *testing.T) {
	c := blockingCollector{prometheus.NewDesc("x", "x", nil, nil), make(chan struct{}, 3), make(chan struct{})}
	reg := prometheus.NewRegistry()
	reg.MustRegister(c)
	h := metricsHandler(reg, time.Minute)
	get := func() int {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/metrics", nil))
		return w.Code
	}
	first, second := make(chan int, 1), make(chan int, 1)
	go func() { first <- get() }()
	<-c.entered // the first scrape is inside Collect
	go func() { second <- get() }()
	select {
	case code := <-second:
		if code != http.StatusServiceUnavailable {
			t.Fatalf("overlapping scrape: status %d; want 503", code)
		}
	case <-time.After(2 * time.Second):
		close(c.release)
		t.Fatal("overlapping scrape was admitted; want 503")
	}
	close(c.release)
	if code := <-first; code != http.StatusOK {
		t.Fatalf("first scrape: status %d; want 200", code)
	}
	if code := get(); code != http.StatusOK {
		t.Fatalf("scrape after the first finished: status %d; want 200", code)
	}
}

// bulkCollector emits a response far larger than the socket buffers.
type bulkCollector struct {
	desc    *prometheus.Desc
	entered chan struct{}
}

func (c bulkCollector) Describe(ch chan<- *prometheus.Desc) { ch <- c.desc }
func (c bulkCollector) Collect(ch chan<- prometheus.Metric) {
	select {
	case c.entered <- struct{}{}:
	default:
	}
	pad := strings.Repeat("x", 4096)
	for i := 0; i < 4000; i++ { // about 16 MB of exposition text, cheap to gather
		ch <- prometheus.MustNewConstMetric(c.desc, prometheus.GaugeValue, 1, strconv.Itoa(i)+pad)
	}
}

// With one scrape at a time, a client that stops reading must not hold the
// slot for ever: its write deadline gives it back.
func TestMetricsHandler_stalledClient_releasesTheSlotAtTheWriteDeadline(t *testing.T) {
	c := bulkCollector{prometheus.NewDesc("bulk", "bulk", []string{"l"}, nil), make(chan struct{}, 1)}
	reg := prometheus.NewRegistry()
	reg.MustRegister(c)
	srv := httptest.NewServer(metricsHandler(reg, time.Second)) // long enough for a healthy scrape of this size
	defer srv.Close()

	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_ = conn.(*net.TCPConn).SetReadBuffer(4096)
	if _, err := conn.Write([]byte("GET /metrics HTTP/1.1\r\nHost: x\r\n\r\n")); err != nil { // and never read the answer
		t.Fatal(err)
	}
	<-c.entered // the stalled scrape holds the slot

	scrape := func() int {
		resp, err := http.Get(srv.URL + "/metrics")
		if err != nil {
			return 0
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		return resp.StatusCode
	}
	if code := scrape(); code != http.StatusServiceUnavailable {
		t.Fatalf("scrape during the stalled one: status %d; want 503", code)
	}
	deadline := time.Now().Add(10 * time.Second)
	for scrape() != http.StatusOK {
		if time.Now().After(deadline) {
			t.Fatal("scrapes still refused 10 s after a client stalled; want the slot back at the write deadline")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestTestTarget_probesConfiguredOptInDomains(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{
		GNMIVersion:        "0.7.0",
		SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_PROTO, gnmipb.Encoding_JSON_IETF},
		SupportedModels: []*gnmipb.ModelData{
			{Name: "openconfig-interfaces", Version: "3.0.2"},
			{Name: "openconfig-lldp", Version: "0.2.1"},
			{Name: "openconfig-isis", Version: "1.7.0"},
			{Name: "openconfig-bgp", Version: "9.1.0"},
			{Name: "openconfig-bfd", Version: "0.3.0"},
			{Name: "openconfig-platform", Version: "0.21.0"},
			{Name: "openconfig-system", Version: "0.17.1"},
		},
	}
	var mu sync.Mutex
	var opticsProbed, bgpProbed, lsdbProbed bool
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		var parts []string
		for _, el := range req.GetSubscribe().GetSubscription()[0].GetPath().GetElem() {
			parts = append(parts, el.GetName())
		}
		p := strings.Join(parts, "/")
		switch {
		case strings.HasPrefix(p, "interfaces"):
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("interfaces", "interface[name=et-0/0/1]", "state", "counters", "in-octets"), gnmitest.Uint(1000)))
		case strings.HasPrefix(p, "lldp"):
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("lldp", "interfaces", "interface[name=et-0/0/1]", "neighbors", "neighbor[id=1]", "state", "chassis-id"), gnmitest.Str("00:11:22:33:44:55")))
		case strings.Contains(p, "transceiver") || strings.HasPrefix(p, "junos/"):
			mu.Lock()
			opticsProbed = true
			mu.Unlock()
		case strings.HasPrefix(p, "components/component/state"):
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("components", "component[name=Chassis]", "state", "type"), gnmitest.Str("openconfig-platform-types:CHASSIS")))
		case strings.HasPrefix(p, "system"):
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "state", "hostname"), gnmitest.Str("mx204-1")))
		case strings.HasPrefix(p, "bfd"):
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("bfd", "interfaces", "interface[id=et-0/0/1.0]", "peers", "peer[local-discriminator=42]", "state", "session-state"), gnmitest.Str("UP")))
		case strings.Contains(p, "link-state-database"):
			mu.Lock()
			lsdbProbed = true
			mu.Unlock()
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
				"protocol[identifier=ISIS][name=DEFAULT]", "isis", "levels", "level[level-number=2]",
				"link-state-database", "lsp[lsp-id=0000.0000.0007.00-00]", "state", "sequence-number"), gnmitest.Uint(1)))
		case strings.Contains(p, "bgp"):
			mu.Lock()
			bgpProbed = true
			mu.Unlock()
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
				"protocol[identifier=BGP][name=BGP]", "bgp", "neighbors", "neighbor[neighbor-address=198.51.100.1]", "state", "session-state"), gnmitest.Str("ESTABLISHED")))
		case strings.Contains(p, "isis"):
			_ = send(gnmitest.Update(10*sec, gnmitest.Path("network-instances", "network-instance[name=DEFAULT]", "protocols",
				"protocol[identifier=ISIS][name=DEFAULT]", "isis", "interfaces", "interface[interface-id=et-0/0/1.0]", "levels",
				"level[level-number=2]", "adjacencies", "adjacency[system-id=0000.0000.0001]", "state", "adjacency-state"), gnmitest.Str("UP")))
		}
		_ = send(gnmitest.Sync())
		if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
			return nil
		}
		<-ctx.Done()
		return nil
	}

	t.Setenv("NSX_TEST_PW", "pw")
	f := filepath.Join(t.TempDir(), "netstatex.yaml")
	body := `
server: { listen: "127.0.0.1:0" }
telemetry: { interface_sample_interval: 100ms, stale_after: 500ms }
devices:
  - name: mx1
    address: ` + srv.Address() + `
    platform: juniper-junos
    auth: { username: u, password_env: NSX_TEST_PW }
    bgp: true
    isis_lsdb: true
    domains:
      optics: { enabled: false }
`
	if err := os.WriteFile(f, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}

	// Text output: bgp and lsdb probed & reported; disabled optics omitted and never subscribed.
	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", f, "mx1"}); code != 0 {
		t.Fatalf("text code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	s := out.String()
	for _, want := range []string{
		"Interface counters: OK (1 interfaces",
		"LLDP: OK (1 neighbors",
		"IS-IS: OK (1 adjacencies",
		"IS-IS LSDB: OK (1 LSPs",
		"BGP: OK (1 neighbors",
		"System: OK (1 facts",
		"Hardware: OK (1 components",
		"BFD: OK (1 sessions",
	} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %q in:\n%s", want, s)
		}
	}
	if strings.Contains(s, "Optics:") {
		t.Errorf("disabled optics domain reported in text output:\n%s", s)
	}
	mu.Lock()
	gotOptics, gotBGP, gotLSDB := opticsProbed, bgpProbed, lsdbProbed
	mu.Unlock()
	if gotOptics || !gotBGP || !gotLSDB {
		t.Fatalf("probed flags: optics=%v bgp=%v lsdb=%v; want false, true, true", gotOptics, gotBGP, gotLSDB)
	}

	// JSON output: bgp & lsdb present with entities=1, optics absent, openconfig-bgp model reported.
	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", f, "-o", "json", "mx1"}); code != 0 {
		t.Fatalf("json code=%d err=%q out=%q", code, errb2.String(), out2.String())
	}
	var p struct {
		Models  map[string]string `json:"models"`
		Streams map[string]struct {
			OK       bool `json:"ok"`
			Entities int  `json:"entities"`
		} `json:"streams"`
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(out2.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out2.String())
	}
	if !p.OK || p.Models["openconfig-bgp"] != "supported (9.1.0)" {
		t.Fatalf("json probe = %+v", p)
	}
	if bgp, ok := p.Streams["bgp"]; !ok || !bgp.OK || bgp.Entities != 1 {
		t.Fatalf("json bgp stream = %+v (ok=%v)", bgp, ok)
	}
	if lsdb, ok := p.Streams["lsdb"]; !ok || !lsdb.OK || lsdb.Entities != 1 {
		t.Fatalf("json lsdb stream = %+v (ok=%v)", lsdb, ok)
	}
	if _, hasOptics := p.Streams["optics"]; hasOptics {
		t.Fatalf("disabled optics present in JSON streams: %+v", p.Streams)
	}
}

func TestProbeSpecs_coversAllCanonicalDomains(t *testing.T) {
	all := semantic.AllDomains()
	if len(probeSpecs) != len(all) {
		t.Fatalf("len(probeSpecs) = %d, want %d canonical domains", len(probeSpecs), len(all))
	}
	eos, _ := platform.Lookup("arista-eos")
	samples := map[semantic.Domain]struct {
		match    semantic.Observation
		nonMatch semantic.Observation
		wantKey  string
	}{
		semantic.DomainInterface: {
			match:    semantic.Observation{Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.RxOctets, Uint: 1},
			nonMatch: semantic.Observation{Domain: semantic.DomainInterface, Interface: "Ethernet1", Field: semantic.Description, Str: "x"},
			wantKey:  "Ethernet1",
		},
		semantic.DomainLLDP: {
			match:    semantic.Observation{Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPChassisID, Str: "aa"},
			nonMatch: semantic.Observation{Domain: semantic.DomainLLDP, Interface: "Ethernet1", NeighborKey: "1", Field: semantic.LLDPPortID, Str: "p"},
			wantKey:  "Ethernet1/1",
		},
		semantic.DomainOptics: {
			match:    semantic.Observation{Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "PRESENT"},
			nonMatch: semantic.Observation{Domain: semantic.DomainOptics, Interface: "Ethernet1", Field: semantic.OpticPresent, Str: "NOT_PRESENT"},
			wantKey:  "Ethernet1",
		},
		semantic.DomainISIS: {
			match:    semantic.Observation{Domain: semantic.DomainISIS, Interface: "Ethernet1", NeighborKey: "0001", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "UP"},
			nonMatch: semantic.Observation{Domain: semantic.DomainISIS, Interface: "Ethernet1", NeighborKey: "0001", Extra: &semantic.Scope{Level: 2}, Field: semantic.ISISAdjState, Str: "DOWN"},
			wantKey:  "Ethernet1/2/0001",
		},
		semantic.DomainLSDB: {
			match:    semantic.Observation{Domain: semantic.DomainLSDB, Extra: &semantic.Scope{Level: 2, LSP: "0001.00-00"}, Field: semantic.LSDBSequence, Uint: 1},
			nonMatch: semantic.Observation{Domain: semantic.DomainLSDB, Extra: &semantic.Scope{Level: 2, LSP: "0001.00-00"}, Delete: true},
			wantKey:  "2/0001.00-00",
		},
		semantic.DomainOSPF: {
			match:    semantic.Observation{Domain: semantic.DomainOSPF, Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL"},
			nonMatch: semantic.Observation{Domain: semantic.DomainOSPF, Interface: "TenGigE0/0/0/3", NeighborKey: "192.0.2.5", Extra: &semantic.Scope{Area: "0.0.0.0"}, Field: semantic.OSPFRemoteAddress, Str: "198.51.100.2"},
			wantKey:  "TenGigE0/0/0/3/0.0.0.0/192.0.2.5",
		},
		semantic.DomainBGP: {
			match:    semantic.Observation{Domain: semantic.DomainBGP, NeighborKey: "198.51.100.1", Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}, Field: semantic.BGPSessionState, Str: "ESTABLISHED"},
			nonMatch: semantic.Observation{Domain: semantic.DomainBGP, NeighborKey: "198.51.100.1", Extra: &semantic.Scope{NetworkInstance: "DEFAULT"}, Field: semantic.BGPPeerAS, Uint: 65001},
			wantKey:  "DEFAULT/198.51.100.1",
		},
		semantic.DomainSystem: {
			match:    semantic.Observation{Domain: semantic.DomainSystem, Field: semantic.SysHostname, Str: "r1"},
			nonMatch: semantic.Observation{Domain: semantic.DomainSystem, Field: semantic.Description, Str: "ignored"},
			wantKey:  string(semantic.SysHostname),
		},
		semantic.DomainHardware: {
			match:    semantic.Observation{Domain: semantic.DomainHardware, Interface: "Chassis", Field: semantic.CompType, Str: "CHASSIS"},
			nonMatch: semantic.Observation{Domain: semantic.DomainHardware, Interface: "Chassis", Field: semantic.CompSerialNo, Str: "SN1"},
			wantKey:  "Chassis",
		},
		semantic.DomainBFD: {
			match:    semantic.Observation{Domain: semantic.DomainBFD, Interface: "et-0/0/1.0", NeighborKey: "42", Field: semantic.BFDSessionState, Str: "UP"},
			nonMatch: semantic.Observation{Domain: semantic.DomainBFD, Interface: "et-0/0/1.0", NeighborKey: "42", Field: semantic.BFDFailureTransitions, Uint: 1},
			wantKey:  "et-0/0/1.0/42",
		},
		semantic.DomainAlarms: {
			match:    semantic.Observation{Domain: semantic.DomainAlarms, NeighborKey: "LIC-01", Field: semantic.AlarmSeverity, Str: "MAJOR"},
			nonMatch: semantic.Observation{Domain: semantic.DomainAlarms, NeighborKey: "LIC-01", Field: semantic.AlarmTimeCreated, Uint: 1780617537},
			wantKey:  "LIC-01",
		},
		semantic.DomainResources: {
			match:    semantic.Observation{Domain: semantic.DomainResources, NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Float: 12.5},
			nonMatch: semantic.Observation{Domain: semantic.DomainResources, NeighborKey: "ALL", Field: semantic.CPUTotalInstant, Delete: true},
			wantKey:  "cpu:ALL",
		},
		semantic.DomainNTP: {
			match:    semantic.Observation{Domain: semantic.DomainNTP, NeighborKey: "10.2.0.17", Field: semantic.NTPStratum, Uint: 1},
			nonMatch: semantic.Observation{Domain: semantic.DomainNTP, NeighborKey: "10.2.0.17", Field: semantic.NTPStratum, Delete: true},
			wantKey:  "peer:10.2.0.17",
		},
		semantic.DomainQoS: {
			match:    semantic.Observation{Domain: semantic.DomainQoS, Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Uint: 5},
			nonMatch: semantic.Observation{Domain: semantic.DomainQoS, Interface: "Ethernet1", NeighborKey: "0", Field: semantic.QoSQueueDroppedPkts, Delete: true},
			wantKey:  "q:Ethernet1/0",
		},
		semantic.DomainPipeline: {
			match:    semantic.Observation{Domain: semantic.DomainPipeline, Interface: "FPC0:NPU0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Uint: 10},
			nonMatch: semantic.Observation{Domain: semantic.DomainPipeline, Interface: "FPC0:NPU0", NeighborKey: "no_route", Field: semantic.PipelineDropCounter, Delete: true},
			wantKey:  "FPC0:NPU0",
		},
		semantic.DomainForwarding: {
			match:    semantic.Observation{Domain: semantic.DomainForwarding, Interface: "DEFAULT", Field: semantic.FwdNIType, Str: "DEFAULT_INSTANCE"},
			nonMatch: semantic.Observation{Domain: semantic.DomainForwarding, Interface: "DEFAULT", Field: semantic.FwdNIType, Delete: true},
			wantKey:  "DEFAULT",
		},
		semantic.DomainEVPN: {
			match:    semantic.Observation{Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNVNI, Uint: 30403},
			nonMatch: semantic.Observation{Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNVNI, Delete: true},
			wantKey:  "403",
		},
		semantic.DomainVXLAN: {
			match:    semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vlan:403", Field: semantic.VXLANVNIVlan, Uint: 30403, Extra: &semantic.Scope{Key: "403"}},
			nonMatch: semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vlan:403", Field: semantic.VXLANVNIVlan, Uint: 30403, Delete: true},
			wantKey:  "vni:30403",
		},
	}
	for _, dom := range all {
		spec, ok := probeSpecByDomain[dom]
		if !ok || spec.label == "" || spec.noun == "" || spec.ocModel == "" || spec.countEntity == nil {
			t.Fatalf("invalid probeSpec for domain %q: %+v (ok=%v)", dom, spec, ok)
		}
		tc := samples[dom]
		if got := spec.countEntity(tc.match, eos); got != tc.wantKey {
			t.Errorf("%s match key = %q, want %q", dom, got, tc.wantKey)
		}
		if got := spec.countEntity(tc.nonMatch, eos); got != "" {
			t.Errorf("%s non-match key = %q, want empty", dom, got)
		}
	}

	if got := probeSpecByDomain[semantic.DomainForwarding].countEntity(semantic.Observation{
		Domain: semantic.DomainForwarding, Interface: "Vlan1318", Field: semantic.FwdIntfVRFName, Str: "VRF_A",
	}, eos); got != "VRF_A" {
		t.Errorf("forwarding FwdIntfVRFName key = %q, want VRF_A", got)
	}

	// Verify all DomainResources entity classes (system CPU, component CPU, OC memory, IOS-XR node memory) and non-matches.
	resSpec := probeSpecByDomain[semantic.DomainResources]
	resCases := []struct {
		obs  semantic.Observation
		want string
	}{
		{semantic.Observation{Domain: semantic.DomainResources, NeighborKey: "0", Field: semantic.CPUIdleMax, Float: 110}, "cpu:0"},
		{semantic.Observation{Domain: semantic.DomainResources, Interface: "0/RP0", Field: semantic.CompCPUInstant, Float: 22.5}, "comp:0/RP0"},
		{semantic.Observation{Domain: semantic.DomainResources, Field: semantic.MemPhysical, Uint: 1024}, "mem:system"},
		{semantic.Observation{Domain: semantic.DomainResources, Interface: "0/0/CPU0", Field: semantic.NodeMemTotal, Uint: 2048}, "mem:0/0/CPU0"},
		{semantic.Observation{Domain: semantic.DomainResources, NeighborKey: "0", Field: semantic.CPUTotalInstant, Delete: true}, ""},
		{semantic.Observation{Domain: semantic.DomainResources, Field: semantic.SysHostname, Str: "r1"}, ""},
		{semantic.Observation{Domain: semantic.DomainResources, Interface: "", Field: semantic.CompCPUInstant, Float: 5}, ""},
		{semantic.Observation{Domain: semantic.DomainResources, Interface: "", Field: semantic.NodeMemTotal, Uint: 5}, ""},
		{semantic.Observation{Domain: semantic.DomainResources, NeighborKey: "", Field: semantic.CPUTotalInstant, Float: 5}, ""},
	}
	for i, tc := range resCases {
		if got := resSpec.countEntity(tc.obs, eos); got != tc.want {
			t.Errorf("resources case[%d] (%+v) = %q, want %q", i, tc.obs, got, tc.want)
		}
	}

	// Verify DomainNTP entity classes (peers + device NTP status) and non-matches.
	ntpSpec := probeSpecByDomain[semantic.DomainNTP]
	ntpCases := []struct {
		obs  semantic.Observation
		want string
	}{
		{semantic.Observation{Domain: semantic.DomainNTP, NeighborKey: "10.2.0.17", Field: semantic.NTPOffset, Float: -0.000154}, "peer:10.2.0.17"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPEnabled, Bool: true}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPSynced, Bool: true}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPSystemPeer, Str: "10.2.0.17"}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPSysStratum, Uint: 15}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPSysOffset, Float: 0.000015}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPSysRootDelay, Float: 0.000203}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.NTPSysRootDispersion, Float: 0.00996}, "state"},
		{semantic.Observation{Domain: semantic.DomainNTP, NeighborKey: "10.2.0.17", Field: semantic.NTPStratum, Delete: true}, ""},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: ""}, ""},
		{semantic.Observation{Domain: semantic.DomainNTP, Field: semantic.SysHostname, Str: "r1"}, ""},
	}
	for i, tc := range ntpCases {
		if got := ntpSpec.countEntity(tc.obs, eos); got != tc.want {
			t.Errorf("ntp case[%d] (%+v) = %q, want %q", i, tc.obs, got, tc.want)
		}
	}

	// Verify DomainOSPF countEntity includes NetworkInstance when non-empty so multi-VRF neighbors do not collapse.
	ospfSpec := probeSpecByDomain[semantic.DomainOSPF]
	kDefault := ospfSpec.countEntity(semantic.Observation{Domain: semantic.DomainOSPF, Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "default", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL"}, eos)
	kVRF := ospfSpec.countEntity(semantic.Observation{Domain: semantic.DomainOSPF, Interface: "Ethernet49/1", NeighborKey: "198.51.100.11", Extra: &semantic.Scope{NetworkInstance: "VRF_A", Area: "0.0.0.0"}, Field: semantic.OSPFAdjState, Str: "FULL"}, eos)
	if kDefault == "" || kVRF == "" || kDefault == kVRF {
		t.Errorf("OSPF multi-VRF countEntity keys must be distinct and non-empty: default=%q vrf=%q", kDefault, kVRF)
	}

	// Verify DomainEVPN entity classes (L2/L3 EVIs, ESIs) and non-matches (device-level vxlanEnabled, deletes).
	evpnSpec := probeSpecByDomain[semantic.DomainEVPN]
	evpnCases := []struct {
		obs  semantic.Observation
		want string
	}{
		{semantic.Observation{Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNVlan, Uint: 403}, "403"},
		{semantic.Observation{Domain: semantic.DomainEVPN, Interface: "l3:16778001", Field: semantic.EVPNVrf, Str: "VRF_TENANT_1"}, "l3:16778001"},
		{semantic.Observation{Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNRouteDistinguisher, Str: "198.51.100.10:403"}, "403"},
		{semantic.Observation{Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNOperState, Str: "UP"}, "403"},
		{semantic.Observation{Domain: semantic.DomainEVPN, NeighborKey: "00:11:22:33:44:55:66:77:88:99", Field: semantic.EVPNESIState, Str: "UP"}, "esi:00:11:22:33:44:55:66:77:88:99"},
		{semantic.Observation{Domain: semantic.DomainEVPN, Field: semantic.EVPNVXLANEnabled, Bool: true}, ""},
		{semantic.Observation{Domain: semantic.DomainEVPN, Interface: "403", Field: semantic.EVPNVNI, Delete: true}, ""},
		{semantic.Observation{Domain: semantic.DomainEVPN, NeighborKey: "00:11:22:33:44:55:66:77:88:99", Field: semantic.EVPNESIState, Delete: true}, ""},
	}
	for i, tc := range evpnCases {
		if got := evpnSpec.countEntity(tc.obs, eos); got != tc.want {
			t.Errorf("evpn case[%d] (%+v) = %q, want %q", i, tc.obs, got, tc.want)
		}
	}

	// Verify DomainVXLAN entity counting deduplicates shared L2/L3 VNI IDs and skips tunnel/VTEP/delete/zero observations.
	vxlanSpec := probeSpecByDomain[semantic.DomainVXLAN]
	vxlanCases := []struct {
		obs  semantic.Observation
		want string
	}{
		{semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vlan:403", Field: semantic.VXLANVNIVlan, Uint: 30403, Extra: &semantic.Scope{Key: "403"}}, "vni:30403"},
		{semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vlan:3001", Field: semantic.VXLANVNIVlan, Uint: 360001, Extra: &semantic.Scope{Key: "3001"}}, "vni:360001"},
		{semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vrf:VRF_TENANT_1", Field: semantic.VXLANVNIVrf, Uint: 360001, Extra: &semantic.Scope{NetworkInstance: "VRF_TENANT_1"}}, "vni:360001"},
		{semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", Field: semantic.VXLANOperState, Str: "UP"}, ""},
		{semantic.Observation{Domain: semantic.DomainVXLAN, NeighborKey: "198.51.100.11", Field: semantic.VXLANRemoteVTEP, Uint: 1, Extra: &semantic.Scope{Key: "vxlanHwHerTunnel"}}, ""},
		{semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vlan:403", Field: semantic.VXLANVNIVlan, Uint: 0}, ""},
		{semantic.Observation{Domain: semantic.DomainVXLAN, Interface: "Vxlan1", NeighborKey: "vlan:403", Field: semantic.VXLANVNIVlan, Uint: 30403, Delete: true}, ""},
	}
	for i, tc := range vxlanCases {
		if got := vxlanSpec.countEntity(tc.obs, eos); got != tc.want {
			t.Errorf("vxlan case[%d] (%+v) = %q, want %q", i, tc.obs, got, tc.want)
		}
	}
}

func TestTestTarget_vxlanProbe(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{
		GNMIVersion:        "0.7.0",
		SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_JSON_IETF},
		SupportedModels: []*gnmipb.ModelData{
			{Name: "openconfig-interfaces", Version: "3.7.2"},
			{Name: "openconfig-lldp", Version: "0.2.1"},
			{Name: "arista-exp-eos-vxlan", Version: "0.1.0"},
		},
	}
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		for _, sub := range req.GetSubscribe().GetSubscription() {
			elems := sub.GetPath().GetElem()
			if len(elems) >= 2 && elems[0].GetName() == "Sysdb" && elems[1].GetName() == "interface" {
				p := func(tail ...string) *gnmipb.Path {
					return &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path(append([]string{"Sysdb", "interface", "status", "eth", "vxlan", "vtiStatus", "Vxlan1"}, tail...)...).Elem}
				}
				_ = send(gnmitest.Update(10*sec, p("operStatus"), gnmitest.Str("intfOperUp")))
				_ = send(gnmitest.Update(10*sec, p("active"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}))
				_ = send(gnmitest.Update(10*sec, p("srcIpIntf"), gnmitest.Str("Loopback3")))
				_ = send(gnmitest.Update(10*sec, p("localVtepAddr"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`"198.51.100.10"`)}}))
				_ = send(gnmitest.Update(10*sec, p("udpPort"), gnmitest.Uint(4789)))
				_ = send(gnmitest.Update(10*sec, p("vlanToVniMap", "403", "vni"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":30403}`)}}))
				_ = send(gnmitest.Update(10*sec, p("vlanToVniMap", "503", "vni"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":30503}`)}}))
				_ = send(gnmitest.Update(10*sec, p("vlanToVniMap", "3001", "vni"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":360001}`)}}))
				_ = send(gnmitest.Update(10*sec, p("vlanToVniMap", "3002", "vni"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":360002}`)}}))
				_ = send(gnmitest.Update(10*sec, p("vrfToVniMap", "VRF_TENANT_1"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":360001}`)}}))
				_ = send(gnmitest.Update(10*sec, p("vrfToVniMap", "VRF_TENANT_2"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":360002}`)}}))
			}
			if len(elems) >= 2 && elems[0].GetName() == "Sysdb" && elems[1].GetName() == "vxlan" {
				for _, ip := range []string{"198.51.100.11", "198.51.100.12", "198.51.100.13"} {
					_ = send(gnmitest.Update(10*sec, &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "vxlan", "vtepHwStatus", "vtepStatus", "vxlanHwHerTunnel", "vtepList", ip).Elem}, gnmitest.Uint(1)))
				}
			}
		}
		_ = send(gnmitest.Sync())
		if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
			return nil
		}
		<-ctx.Done()
		return nil
	}

	f := writeConfig(t, srv)
	raw, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f, append(raw, []byte("    domains:\n      vxlan:\n        enabled: true\n")...), 0o600); err != nil {
		t.Fatal(err)
	}

	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", f, "fake1"}); code != 0 {
		t.Fatalf("text code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	if !strings.Contains(out.String(), "VXLAN: OK (4 VNIs") {
		t.Fatalf("expected VXLAN: OK (4 VNIs in:\n%s", out.String())
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", f, "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("json code=%d err=%q out=%q", code, errb2.String(), out2.String())
	}
	var p struct {
		OK      bool              `json:"ok"`
		Models  map[string]string `json:"models"`
		Streams map[string]struct {
			OK       bool `json:"ok"`
			Entities int  `json:"entities"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out2.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out2.String())
	}
	if !p.OK || p.Models["arista-exp-eos-vxlan"] != "supported (0.1.0)" {
		t.Fatalf("probe = %+v", p)
	}
	if vs := p.Streams["vxlan"]; !vs.OK || vs.Entities != 4 {
		t.Fatalf("vxlan stream = %+v, want OK with 4 entities", vs)
	}
}

func TestTestTarget_evpnProbe(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{
		GNMIVersion:        "0.7.0",
		SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_JSON_IETF},
		SupportedModels: []*gnmipb.ModelData{
			{Name: "openconfig-interfaces", Version: "3.7.2"},
			{Name: "openconfig-lldp", Version: "0.2.1"},
			{Name: "openconfig-evpn", Version: "0.4.0"},
		},
	}
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		for _, sub := range req.GetSubscribe().GetSubscription() {
			elems := sub.GetPath().GetElem()
			if len(elems) >= 1 && elems[0].GetName() == "arista" {
				for _, evi := range []string{"403", "503", "523"} {
					_ = send(gnmitest.Update(10*sec, gnmitest.Path("arista", "eos", "evpn", "evpn-instances", "evpn-instance[name="+evi+"]", "config", "route-distinguisher"), gnmitest.Str("198.51.100.10:"+evi)))
				}
			}
			if len(elems) >= 1 && elems[0].GetName() == "Sysdb" {
				_ = send(gnmitest.Update(10*sec, &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "vxlanEnabled").Elem}, &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}))
				_ = send(gnmitest.Update(10*sec, &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "imetLabel", "403", "storage").Elem}, gnmitest.Uint(16807619)))
				_ = send(gnmitest.Update(10*sec, &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "brIdToL3VrfName", "ipv4", "l3VrfName", "16778001").Elem}, &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"VRF_TENANT_1"}`)}}))
				_ = send(gnmitest.Update(10*sec, &gnmipb.Path{Origin: "eos_native", Elem: gnmitest.Path("Sysdb", "evpn", "status", "brIdToL3VrfName", "ipv4", "l3VrfName", "16778002").Elem}, &gnmipb.TypedValue{Value: &gnmipb.TypedValue_JsonVal{JsonVal: []byte(`{"value":"VRF_TENANT_2"}`)}}))
			}
		}
		_ = send(gnmitest.Sync())
		if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
			return nil
		}
		<-ctx.Done()
		return nil
	}

	f := writeConfig(t, srv)
	raw, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f, append(raw, []byte("    domains:\n      evpn:\n        enabled: true\n")...), 0o600); err != nil {
		t.Fatal(err)
	}

	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", f, "fake1"}); code != 0 {
		t.Fatalf("text code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	if !strings.Contains(out.String(), "EVPN: OK (5 instances") {
		t.Fatalf("expected EVPN: OK (5 instances in:\n%s", out.String())
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", f, "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("json code=%d err=%q out=%q", code, errb2.String(), out2.String())
	}
	var p struct {
		OK      bool              `json:"ok"`
		Models  map[string]string `json:"models"`
		Streams map[string]struct {
			OK       bool `json:"ok"`
			Entities int  `json:"entities"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out2.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out2.String())
	}
	if !p.OK || p.Models["openconfig-evpn"] != "supported (0.4.0)" {
		t.Fatalf("probe = %+v", p)
	}
	if es := p.Streams["evpn"]; !es.OK || es.Entities != 5 {
		t.Fatalf("evpn stream = %+v, want OK with 5 entities", es)
	}
}

func TestTestTarget_ntpProbe(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{
		GNMIVersion:        "0.7.0",
		SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_JSON_IETF},
		SupportedModels: []*gnmipb.ModelData{
			{Name: "openconfig-interfaces", Version: "3.7.2"},
			{Name: "openconfig-lldp", Version: "0.2.1"},
			{Name: "openconfig-system", Version: "0.17.1"},
		},
	}
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		for _, sub := range req.GetSubscribe().GetSubscription() {
			elems := sub.GetPath().GetElem()
			if len(elems) >= 2 && elems[0].GetName() == "system" && elems[1].GetName() == "ntp" {
				if len(elems) >= 3 && elems[2].GetName() == "state" {
					_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "ntp", "state", "enabled"), &gnmipb.TypedValue{Value: &gnmipb.TypedValue_BoolVal{BoolVal: true}}))
					_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "ntp", "state", "system-peer"), gnmitest.Str("10.2.0.17")))
				}
				if len(elems) >= 3 && elems[2].GetName() == "servers" {
					_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "ntp", "servers", "server[address=10.2.0.17]", "state", "stratum"), gnmitest.Uint(1)))
					_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "ntp", "servers", "server[address=10.2.0.18]", "state", "stratum"), gnmitest.Uint(2)))
				}
			}
		}
		_ = send(gnmitest.Sync())
		if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
			return nil
		}
		<-ctx.Done()
		return nil
	}

	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", writeConfig(t, srv), "fake1"}); code != 0 {
		t.Fatalf("text code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	if !strings.Contains(out.String(), "NTP: OK (3 entities") {
		t.Fatalf("expected NTP: OK (3 entities in:\n%s", out.String())
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", writeConfig(t, srv), "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("json code=%d err=%q out=%q", code, errb2.String(), out2.String())
	}
	var p struct {
		OK      bool              `json:"ok"`
		Models  map[string]string `json:"models"`
		Streams map[string]struct {
			OK       bool `json:"ok"`
			Entities int  `json:"entities"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out2.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out2.String())
	}
	if !p.OK || p.Models["openconfig-system"] != "supported (0.17.1)" {
		t.Fatalf("probe = %+v", p)
	}
	if ns := p.Streams["ntp"]; !ns.OK || ns.Entities != 3 {
		t.Fatalf("ntp stream = %+v, want OK with 3 entities", ns)
	}
}

func TestTestTarget_resourcesProbe(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{
		GNMIVersion:        "0.7.0",
		SupportedEncodings: []gnmipb.Encoding{gnmipb.Encoding_JSON_IETF},
		SupportedModels: []*gnmipb.ModelData{
			{Name: "openconfig-interfaces", Version: "3.7.2"},
			{Name: "openconfig-lldp", Version: "0.2.1"},
			{Name: "openconfig-system", Version: "0.17.1"},
		},
	}
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		for _, sub := range req.GetSubscribe().GetSubscription() {
			elems := sub.GetPath().GetElem()
			if len(elems) >= 2 && elems[0].GetName() == "system" && elems[1].GetName() == "cpus" {
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "cpus", "cpu[index=ALL]", "state", "total", "instant"), gnmitest.Uint(17)))
			}
			if len(elems) >= 2 && elems[0].GetName() == "system" && elems[1].GetName() == "memory" {
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "memory", "state", "physical"), gnmitest.Uint(4294967296)))
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("system", "memory", "state", "used"), gnmitest.Uint(1073741824)))
			}
			if len(elems) >= 3 && elems[0].GetName() == "components" && elems[2].GetName() == "cpu" {
				_ = send(gnmitest.Update(10*sec, gnmitest.Path("components", "component[name=CPU0]", "cpu", "utilization", "state", "instant"), gnmitest.Uint(15)))
			}
		}
		_ = send(gnmitest.Sync())
		if req.GetSubscribe().GetMode() == gnmipb.SubscriptionList_ONCE {
			return nil
		}
		<-ctx.Done()
		return nil
	}

	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"test-target", "-config", writeConfig(t, srv), "fake1"}); code != 0 {
		t.Fatalf("text code=%d err=%q out=%q", code, errb.String(), out.String())
	}
	if !strings.Contains(out.String(), "Resources: OK (3 entities") {
		t.Fatalf("expected Resources: OK (3 entities in:\n%s", out.String())
	}

	c2, out2, errb2 := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", writeConfig(t, srv), "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("json code=%d err=%q out=%q", code, errb2.String(), out2.String())
	}
	var p struct {
		OK      bool              `json:"ok"`
		Models  map[string]string `json:"models"`
		Streams map[string]struct {
			OK       bool `json:"ok"`
			Entities int  `json:"entities"`
		} `json:"streams"`
	}
	if err := json.Unmarshal(out2.Bytes(), &p); err != nil {
		t.Fatalf("json: %v\n%s", err, out2.String())
	}
	if !p.OK || p.Models["openconfig-system"] != "supported (0.17.1)" {
		t.Fatalf("probe = %+v", p)
	}
	if rs := p.Streams["resources"]; !rs.OK || rs.Entities != 3 {
		t.Fatalf("resources stream = %+v, want OK with 3 entities", rs)
	}
}

func TestServe_nilSinkWhenWSAndJournalDisabled(t *testing.T) {
	// Verify sink builder returns nil whenever both WS and event journal are disabled.
	var hub *api.Hub
	if j, sk := buildServeSink(config.APIConfig{REST: true, WebSocket: false, Prometheus: true, EventsBuffer: 0}, &hub); j != nil || sk != nil {
		t.Fatalf("REST without events_buffer and no WS: journal=%v sink=%v, want nil, nil", j, sk)
	}
	if j, sk := buildServeSink(config.APIConfig{REST: false, WebSocket: false, Prometheus: true, EventsBuffer: 1000}, &hub); j != nil || sk != nil {
		t.Fatalf("Prometheus-only (no REST, no WS): journal=%v sink=%v, want nil, nil", j, sk)
	}
	if j, sk := buildServeSink(config.APIConfig{REST: true, WebSocket: false, Prometheus: true, EventsBuffer: 16}, &hub); j == nil || sk == nil {
		t.Fatalf("REST with events_buffer: journal=%v sink=%v, want non-nil, non-nil", j, sk)
	}
	if j, sk := buildServeSink(config.APIConfig{REST: false, WebSocket: true, Prometheus: false, EventsBuffer: 0}, &hub); j != nil || sk == nil {
		t.Fatalf("WS-only: journal=%v sink=%v, want nil, non-nil", j, sk)
	}

	// End-to-end: both (REST+Prom, WS=false, EventsBuffer=0) and (Prom-only, REST=false, WS=false, EventsBuffer=0)
	// serve live rates on /metrics while running with nil sink.
	for _, tc := range []struct {
		name string
		rest bool
	}{
		{name: "rest_and_prometheus", rest: true},
		{name: "prometheus_only", rest: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := scripted(t)
			f := writeConfig(t, srv)
			raw, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			apiBlock := "api:\n  rest: " + strconv.FormatBool(tc.rest) + "\n  websocket: false\n  prometheus: true\n  events_buffer: 0\n"
			if err := os.WriteFile(f, append(raw, []byte(apiBlock)...), 0o600); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			addrCh := make(chan string, 1)
			c, _, errb := newCLI(srv)
			c.Ctx = ctx
			c.OnListen = func(a string) { addrCh <- a }
			done := make(chan int, 1)
			go func() { done <- c.Run([]string{"serve", "-config", f}) }()
			var addr string
			select {
			case addr = <-addrCh:
			case <-time.After(3 * time.Second):
				t.Fatalf("server did not start: %s", errb.String())
			}
			var body string
			deadline := time.Now().Add(3 * time.Second)
			for time.Now().Before(deadline) {
				resp, err := http.Get("http://" + addr + "/metrics")
				if err == nil {
					b, _ := io.ReadAll(resp.Body)
					_ = resp.Body.Close()
					body = string(b)
					if strings.Contains(body, `network_interface_rx_bits_per_second{device="fake1",interface="Management1"} 80000`) {
						break
					}
				}
				time.Sleep(20 * time.Millisecond)
			}
			if !strings.Contains(body, `network_interface_rx_bits_per_second{device="fake1",interface="Management1"} 80000`) {
				t.Fatalf("/metrics did not serve live rates:\n%s", body)
			}
			if resp, err := http.Get("http://" + addr + "/api/v1/events"); err != nil || resp.StatusCode != http.StatusNotFound {
				t.Fatalf("/api/v1/events: resp=%v err=%v, want 404", resp, err)
			} else {
				_ = resp.Body.Close()
			}
			cancel()
			select {
			case code := <-done:
				if code != 0 {
					t.Fatalf("exit code %d: %s", code, errb.String())
				}
				if !strings.Contains(errb.String(), "prometheus=true") {
					t.Fatalf("startup log omitted prometheus flag:\n%s", errb.String())
				}
			case <-time.After(5 * time.Second):
				t.Fatal("serve did not stop after cancel")
			}
		})
	}
}

func TestServe_wiresEngineStatsIntoREST(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	raw, err := os.ReadFile(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(f, append(raw, []byte("api:\n  rest: true\n  websocket: false\n  prometheus: false\n")...), 0o600); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addrCh := make(chan string, 1)
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.OnListen = func(a string) { addrCh <- a }
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()

	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(3 * time.Second):
		t.Fatalf("server did not start: %s", errb.String())
	}

	var parsed struct {
		Telemetry struct {
			UpdatesTotal uint64 `json:"updates_total"`
		} `json:"telemetry"`
		ByDevice map[string]struct {
			IfTotal int `json:"if_total"`
		} `json:"by_device"`
	}
	var lastCode int
	var lastBody string
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := http.Get("http://" + addr + "/api/v1/stats")
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			lastCode = resp.StatusCode
			lastBody = string(b)
			if resp.StatusCode == http.StatusOK && json.Unmarshal(b, &parsed) == nil &&
				parsed.Telemetry.UpdatesTotal > 0 && parsed.ByDevice["fake1"].IfTotal > 0 {
				break
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	if lastCode != http.StatusOK || parsed.Telemetry.UpdatesTotal == 0 || parsed.ByDevice["fake1"].IfTotal == 0 {
		t.Fatalf("GET /api/v1/stats code=%d updates=%d fake1_if=%d body=%s",
			lastCode, parsed.Telemetry.UpdatesTotal, parsed.ByDevice["fake1"].IfTotal, lastBody)
	}

	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("exit code %d: %s", code, errb.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop after cancel")
	}
}

// serve runs for months against the whole fleet, so it spreads the sampled
// streams; snapshot runs once within -wait, so it must not hold any back.
func TestServe_spreadsSampledStreams_snapshotDoesNot(t *testing.T) {
	// resources is sampled on EOS; its first path element is "system".
	countSystem := func(srv *gnmitest.Server) func(path string) int {
		var mu sync.Mutex
		seen := map[string]int{}
		next := srv.OnSubscribe
		srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
			p := req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()
			name := p[0].GetName()
			if len(p) > 1 {
				name += "/" + p[1].GetName()
			}
			mu.Lock()
			seen[name]++
			mu.Unlock()
			return next(ctx, req, send)
		}
		return func(name string) int { mu.Lock(); defer mu.Unlock(); return seen[name] }
	}
	waitCount := func(n func(string) int, name string, want int) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); n(name) < want; time.Sleep(5 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("%s subscribed %d times, want %d", name, n(name), want)
			}
		}
	}

	srv := scripted(t)
	n := countSystem(srv)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	f := writeConfig(t, srv, "fake2", "fake3")
	if b, err := os.ReadFile(f); err != nil {
		t.Fatal(err)
	} else if err := os.WriteFile(f, []byte(strings.Replace(string(b), "stale_after: 500ms }", "stale_after: 500ms, startup_stagger: { device_spread: 0, stream_step: 0 } }", 1)), 0o600); err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	waitCount(n, "interfaces/interface", 3)
	waitCount(n, "system/cpus", 1)
	time.Sleep(200 * time.Millisecond) // the second device is due after 10 s
	if got := n("system/cpus"); got != 1 {
		t.Errorf("serve subscribed %d of 3 resources streams at once, want 1", got)
	}
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("serve exited %d: %s", code, errb.String())
		}
	case <-time.After(8 * time.Second):
		t.Fatal("serve did not stop while streams were held back")
	}

	srv2 := scripted(t)
	n2 := countSystem(srv2)
	c2, _, errb2 := newCLI(srv2)
	if code := c2.Run([]string{"snapshot", "-config", writeConfig(t, srv2, "fake2", "fake3"), "-wait", "5s", "all"}); code != 0 {
		t.Fatalf("snapshot exited %d: %s", code, errb2.String())
	}
	waitCount(n2, "system/cpus", 3)
}

func TestServe_restWriteDeadline_timesOutStalledClientWhileStreamStaysOpen(t *testing.T) {
	srv := gnmitest.New(t)
	bigDesc := strings.Repeat("x", 8192)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		for _, sub := range req.GetSubscribe().GetSubscription() {
			if p := sub.GetPath().GetElem(); len(p) > 0 && p[0].GetName() == "interfaces" {
				for i := range 600 {
					_ = send(gnmitest.Update(time.Now().UnixNano(),
						gnmitest.Path("interfaces", "interface[name=Ethernet"+strconv.Itoa(i)+"]", "state", "description"),
						gnmitest.Str(bigDesc)))
				}
			}
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return nil
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c, _, errb := newCLI(srv)
	c.Ctx = ctx
	c.restWriteTimeout = 200 * time.Millisecond
	addrCh := make(chan string, 1)
	c.OnListen = func(addr string) { addrCh <- addr }

	f := writeConfig(t, srv)
	done := make(chan int, 1)
	go func() { done <- c.Run([]string{"serve", "-config", f}) }()
	t.Cleanup(func() { cancel(); <-done })

	var addr string
	select {
	case addr = <-addrCh:
	case <-time.After(5 * time.Second):
		t.Fatalf("serve never listened: %s", errb.String())
	}

	// Wait until all 600 interfaces are populated (~5 MB JSON response).
	deadline := time.Now().Add(5 * time.Second)
	for {
		resp, err := http.Get("http://" + addr + "/api/v1/devices/fake1/interfaces")
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if len(b) > 4_000_000 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting for 600 interfaces")
		}
		time.Sleep(20 * time.Millisecond)
	}

	// 1. Open a WebSocket stream and verify it survives well past restWriteTimeout (200 ms).
	wsCtx, wsCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer wsCancel()
	wsConn, _, err := websocket.Dial(wsCtx, "ws://"+addr+"/api/v1/stream", nil)
	if err != nil {
		t.Fatalf("ws dial: %v", err)
	}
	defer func() { _ = wsConn.CloseNow() }()
	time.Sleep(350 * time.Millisecond)
	if err := wsConn.Write(wsCtx, websocket.MessageText, []byte(`{"subscribe":{"devices":["fake1"],"metrics":["interface.description"],"snapshot":false}}`)); err != nil {
		t.Fatalf("ws write after restWriteTimeout failed: %v", err)
	}
	_, ack, err := wsConn.Read(wsCtx)
	if err != nil || !strings.Contains(string(ack), `"subscribed"`) {
		t.Fatalf("ws ack after restWriteTimeout = %q, %v", ack, err)
	}

	// 2. Stalled REST client stops reading; server write deadline must close the connection
	// promptly so a subsequent Read sees EOF/incomplete response instead of hanging forever.
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close() }()
	_ = conn.(*net.TCPConn).SetReadBuffer(4096)
	if _, err := conn.Write([]byte("GET /api/v1/devices/fake1/interfaces HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")); err != nil {
		t.Fatal(err)
	}
	// Sleep past restWriteTimeout without reading so server's Write hits its deadline and closes the conn.
	time.Sleep(500 * time.Millisecond)
	_ = conn.SetReadDeadline(time.Now().Add(time.Second))
	gotBytes, _ := io.ReadAll(conn)
	if len(gotBytes) >= 4_000_000 {
		t.Fatalf("stalled REST client still received full %d-byte response (no write deadline enforced)", len(gotBytes))
	}
}

func TestSnapshot_waitsForSyncNotJustFirstUpdate(t *testing.T) {
	srv := gnmitest.New(t)
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		first := req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName()
		now := time.Now().UnixNano()
		if first == "interfaces" {
			// Send first interface immediately (makes domain Live), wait 300ms, then send
			// Ethernet99 and Sync() so snapshot must wait for Sync rather than exiting on Live.
			_ = send(gnmitest.Update(now, gnmitest.Path("interfaces", "interface[name=Management1]", "state", "oper-status"), gnmitest.Str("UP")))
			select {
			case <-time.After(300 * time.Millisecond):
			case <-ctx.Done():
				return ctx.Err()
			}
			_ = send(gnmitest.Update(time.Now().UnixNano(), gnmitest.Path("interfaces", "interface[name=Ethernet99]", "state", "oper-status"), gnmitest.Str("UP")))
			_ = send(gnmitest.Sync())
			<-ctx.Done()
			return ctx.Err()
		}
		_ = send(gnmitest.Sync())
		<-ctx.Done()
		return ctx.Err()
	}
	f := writeConfig(t, srv)
	// Use a short 100ms interface_sample_interval so settle (2*ifInterval = 200ms) is shorter than
	// the 300ms delay before Sync(): without waiting for Sync(), snapshot exits after 200ms and misses Ethernet99!
	body, _ := os.ReadFile(f)
	body = []byte(strings.Replace(string(body), "interface_sample_interval: 100ms", "interface_sample_interval: 50ms", 1))
	if !strings.Contains(string(body), "interface_sample_interval:") {
		body = []byte("telemetry:\n  interface_sample_interval: 50ms\n  stale_after: 5s\n" + string(body))
	}
	if err := os.WriteFile(f, body, 0o600); err != nil {
		t.Fatal(err)
	}

	c, out, errb := newCLI(srv)
	if code := c.Run([]string{"snapshot", "-config", f, "-wait", "3s", "-o", "json", "fake1"}); code != 0 {
		t.Fatalf("snapshot failed: code=%d err=%q", code, errb.String())
	}
	if !strings.Contains(out.String(), `"Ethernet99"`) {
		t.Fatalf("snapshot exited before StreamSynced (missing Ethernet99): %s", out.String())
	}
}

func TestCLI_subscribe_nonPositiveRefreshReturnsError(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	for _, val := range []string{"0s", "-1s"} {
		c, _, errb := newCLI(srv)
		code := c.Run([]string{"subscribe", "-config", f, "-refresh", val, "-duration", "100ms", "fake1"})
		if code != 1 || !strings.Contains(strings.ToLower(errb.String()), "refresh") {
			t.Fatalf("subscribe -refresh %s: code=%d err=%q, want exit 1 naming refresh", val, code, errb.String())
		}
	}
}

func TestRunProbe_clockOffsetPairsNewestWithItsOwnRecvAt(t *testing.T) {
	srv := gnmitest.New(t)
	srv.Caps = &gnmipb.CapabilityResponse{GNMIVersion: "0.7.0"}
	srv.OnSubscribe = func(ctx context.Context, req *gnmipb.SubscribeRequest, send gnmitest.Sender) error {
		first := req.GetSubscribe().GetSubscription()[0].GetPath().GetElem()[0].GetName()
		if first == "interfaces" {
			// Stream 1: device clock matches collector clock right now.
			_ = send(gnmitest.Update(time.Now().UnixNano(), gnmitest.Path("interfaces", "interface[name=Ethernet1]", "state", "oper-status"), gnmitest.Str("UP")))
			return send(gnmitest.Sync())
		}
		// Stream 2 takes 450ms and reports an older timestamp (-10s) so Stream 1's
		// timestamp remains newest. Offset must compare Stream 1's timestamp against
		// Stream 1's recvAt (~0s), NOT Stream 2's recvAt (~-0.45s).
		time.Sleep(450 * time.Millisecond)
		_ = send(gnmitest.Update(time.Now().Add(-10*time.Second).UnixNano(), gnmitest.Path("lldp", "state", "system-name"), gnmitest.Str("fake1")))
		return send(gnmitest.Sync())
	}
	sess, err := gnmi.Dial(gnmi.Config{Name: "fake1", Address: srv.Address(), DialOptions: srv.DialOptions()})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = sess.Close() }()
	adapter, _ := platform.Lookup("arista-eos")
	streams := []gnmi.Stream{
		{Name: string(semantic.DomainInterface), Subscriptions: []*gnmipb.Subscription{{Path: gnmitest.Path("interfaces")}}},
		{Name: string(semantic.DomainLLDP), Subscriptions: []*gnmipb.Subscription{{Path: gnmitest.Path("lldp")}}},
	}
	p := runProbe(sess, adapter, "fake1", streams, 5*time.Second)
	if !p.OK || p.ClockOffset == nil {
		t.Fatalf("probe = %+v", p)
	}
	if math.Abs(*p.ClockOffset) > 0.2 {
		t.Fatalf("ClockOffset = %.3fs, want within ±0.2s (must use newest timestamp's own recvAt, not last stream's recvAt)", *p.ClockOffset)
	}
}

func TestCLI_capabilitiesAndTestTarget_onlyLoadRequestedDevice(t *testing.T) {
	srv := scripted(t)
	f := writeConfig(t, srv)
	// Append a second device with a broken TLS CA file that fails engine.prepare.
	body, _ := os.ReadFile(f)
	broken := `
  - name: broken2
    address: 192.0.2.99
    platform: arista-eos
    auth: { username: u, password: p }
    tls:
      enabled: true
      ca_file: /nonexistent/netstatex-broken-ca.pem
`
	if err := os.WriteFile(f, append(body, []byte(broken)...), 0o600); err != nil {
		t.Fatal(err)
	}

	c1, _, errb1 := newCLI(srv)
	if code := c1.Run([]string{"capabilities", "-config", f, "fake1"}); code != 0 {
		t.Fatalf("capabilities fake1 failed due to unrelated broken2: code=%d err=%q", code, errb1.String())
	}
	c2, _, errb2 := newCLI(srv)
	if code := c2.Run([]string{"test-target", "-config", f, "fake1"}); code != 0 {
		t.Fatalf("test-target fake1 failed due to unrelated broken2: code=%d err=%q", code, errb2.String())
	}
}

func TestCLI_Serve_DebugPprofMountedOnlyWhenEnabled(t *testing.T) {
	startServe := func(t *testing.T, extraServerYAML string) (string, func()) {
		t.Helper()
		srv := scripted(t)
		f := writeConfig(t, srv)
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		body := strings.Replace(string(raw), `server: { listen: "127.0.0.1:0" }`,
			"server:\n  listen: \"127.0.0.1:0\"\n"+extraServerYAML, 1)
		if err := os.WriteFile(f, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithCancel(context.Background())
		addrCh := make(chan string, 1)
		c, _, errb := newCLI(srv)
		c.Ctx = ctx
		c.OnListen = func(a string) { addrCh <- a }
		done := make(chan int, 1)
		go func() { done <- c.Run([]string{"serve", "-config", f}) }()
		var addr string
		select {
		case addr = <-addrCh:
		case code := <-done:
			cancel()
			t.Fatalf("server exited early (code %d): %s", code, errb.String())
		case <-time.After(3 * time.Second):
			cancel()
			<-done
			t.Fatalf("server did not start: %s", errb.String())
		}
		stop := func() {
			cancel()
			select {
			case code := <-done:
				if code != 0 {
					t.Fatalf("exit code %d: %s", code, errb.String())
				}
			case <-time.After(5 * time.Second):
				t.Fatal("serve did not stop after cancel")
			}
		}
		return addr, stop
	}

	t.Run("disabled by default returns 404", func(t *testing.T) {
		addr, stop := startServe(t, "")
		defer stop()
		client := &http.Client{}
		defer client.CloseIdleConnections()
		resp, err := client.Get("http://" + addr + "/debug/pprof/")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusNotFound {
			t.Fatalf("GET /debug/pprof/ status = %d, want 404", resp.StatusCode)
		}
	})

	t.Run("enabled returns 200 and stats include alloc and by_stream", func(t *testing.T) {
		addr, stop := startServe(t, "  debug_pprof: true\n")
		defer stop()
		client := &http.Client{}
		defer client.CloseIdleConnections()
		resp, err := client.Get("http://" + addr + "/debug/pprof/")
		if err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("GET /debug/pprof/ status = %d, want 200", resp.StatusCode)
		}

		// Verify /api/v1/stats carries total_alloc_bytes, heap_live_bytes, and by_stream through cli.engineStats.
		var statsResp struct {
			Runtime   map[string]any `json:"runtime"`
			Telemetry struct {
				ByStream map[string]struct {
					UpdatesTotal uint64 `json:"updates_total"`
				} `json:"by_stream"`
			} `json:"telemetry"`
		}
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			r, err := client.Get("http://" + addr + "/api/v1/stats")
			if err == nil {
				b, _ := io.ReadAll(r.Body)
				_ = r.Body.Close()
				if r.StatusCode == http.StatusOK && json.Unmarshal(b, &statsResp) == nil &&
					statsResp.Telemetry.ByStream["interface"].UpdatesTotal > 0 {
					break
				}
			}
			time.Sleep(20 * time.Millisecond)
		}
		if statsResp.Telemetry.ByStream["interface"].UpdatesTotal == 0 {
			t.Fatalf("expected telemetry.by_stream[interface].updates_total > 0, got %+v", statsResp)
		}
		if _, ok := statsResp.Runtime["heap_live_bytes"]; !ok {
			t.Fatalf("runtime.heap_live_bytes missing: %+v", statsResp.Runtime)
		}
		if v, ok := statsResp.Runtime["total_alloc_bytes"].(float64); !ok || v <= 0 {
			t.Fatalf("runtime.total_alloc_bytes invalid: %+v", statsResp.Runtime)
		}
	})

	t.Run("enabled with bearer auth requires token", func(t *testing.T) {
		t.Setenv("NSX_PPROF_TOKEN", "pprof-secret")
		addr, stop := startServe(t, "  debug_pprof: true\n  auth: { bearer_token_env: NSX_PPROF_TOKEN }\n")
		defer stop()
		client := &http.Client{}
		defer client.CloseIdleConnections()

		do := func(token string) int {
			req, _ := http.NewRequest(http.MethodGet, "http://"+addr+"/debug/pprof/", nil)
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			resp, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			return resp.StatusCode
		}
		if code := do(""); code != http.StatusUnauthorized {
			t.Fatalf("without token = %d, want 401", code)
		}
		if code := do("wrong"); code != http.StatusUnauthorized {
			t.Fatalf("wrong token = %d, want 401", code)
		}
		if code := do("pprof-secret"); code != http.StatusOK {
			t.Fatalf("valid token = %d, want 200", code)
		}
	})
}
