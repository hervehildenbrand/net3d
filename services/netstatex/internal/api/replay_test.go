package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	gnmipb "github.com/openconfig/gnmi/proto/gnmi"
	"github.com/prometheus/client_golang/prometheus"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/hervehildenbrand/netstatex/internal/gnmi"
	"github.com/hervehildenbrand/netstatex/internal/platform"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

func vendorPlatformName(vendorDir string) string {
	switch {
	case strings.HasPrefix(vendorDir, "eos-"):
		return "arista-eos"
	case strings.HasPrefix(vendorDir, "cisco-iosxr-"):
		return "cisco-iosxr"
	case strings.HasPrefix(vendorDir, "juniper-junos-acx-"):
		return "juniper-junos-acx"
	case strings.HasPrefix(vendorDir, "juniper-junos-evo-"):
		return "juniper-junos-evo"
	case strings.HasPrefix(vendorDir, "juniper-junos-"):
		return "juniper-junos"
	default:
		return "openconfig"
	}
}

func domainRESTEndpoint(dev string, dom semantic.Domain) string {
	switch dom {
	case semantic.DomainInterface:
		return "/api/v1/devices/" + dev + "/interfaces"
	case semantic.DomainLLDP:
		return "/api/v1/devices/" + dev + "/lldp"
	case semantic.DomainOptics:
		return "/api/v1/devices/" + dev + "/optics"
	case semantic.DomainISIS:
		return "/api/v1/devices/" + dev + "/isis/adjacencies"
	case semantic.DomainLSDB:
		return "/api/v1/isis/topology"
	case semantic.DomainBGP:
		return "/api/v1/devices/" + dev + "/bgp/neighbors"
	case semantic.DomainBFD:
		return "/api/v1/devices/" + dev + "/bfd/sessions"
	case semantic.DomainOSPF:
		return "/api/v1/devices/" + dev + "/ospf/adjacencies"
	case semantic.DomainHardware:
		return "/api/v1/devices/" + dev + "/hardware"
	case semantic.DomainAlarms:
		return "/api/v1/devices/" + dev + "/alarms"
	case semantic.DomainResources:
		return "/api/v1/devices/" + dev + "/resources"
	case semantic.DomainNTP:
		return "/api/v1/devices/" + dev + "/ntp"
	case semantic.DomainQoS:
		return "/api/v1/devices/" + dev + "/qos"
	case semantic.DomainPipeline:
		return "/api/v1/devices/" + dev + "/pipeline"
	case semantic.DomainForwarding:
		return "/api/v1/devices/" + dev + "/forwarding"
	case semantic.DomainEVPN:
		return "/api/v1/devices/" + dev + "/evpn"
	case semantic.DomainVXLAN:
		return "/api/v1/devices/" + dev + "/vxlan"
	default:
		return "/api/v1/devices/" + dev
	}
}

func assertValidREST(t *testing.T, h http.Handler, path, ctx string) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("%s GET %s: status %d (body=%q)", ctx, path, rec.Code, rec.Body.String())
	}
	if !json.Valid(rec.Body.Bytes()) {
		t.Fatalf("%s GET %s: invalid JSON body %q", ctx, path, rec.Body.String())
	}
}

func TestReplayAllCaptures_intermediateAndFinalValidJSONAndPromGather(t *testing.T) {
	files, err := filepath.Glob(filepath.Join("..", "..", "testdata", "*", "*.json"))
	if err != nil {
		t.Fatal(err)
	}
	if len(files) == 0 {
		t.Fatal("no testdata fixtures found")
	}

	replayed := 0
	for _, f := range files {
		base := filepath.Base(f)
		if base == "capabilities.json" || strings.HasPrefix(base, "get-") {
			continue
		}
		vendorDir := filepath.Base(filepath.Dir(f))
		replayed++
		t.Run(vendorDir+"/"+base, func(t *testing.T) {
			b, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			var raw []json.RawMessage
			if err := json.Unmarshal(b, &raw); err != nil {
				t.Fatalf("unmarshal array: %v", err)
			}

			adapter, ok := platform.Lookup(vendorPlatformName(vendorDir))
			if !ok {
				t.Fatalf("unknown platform for %s", vendorDir)
			}
			devName := vendorDir
			st := state.New(state.Options{
				StaleAfter:           5 * time.Second,
				InterfaceInterval:    time.Second,
				LLDPInterval:         30 * time.Second,
				LLDPRemovedRetention: 10 * time.Minute,
			}, nil)
			allDoms := semantic.AllDomains()
			st.AddDevice(state.Device{
				Name:                  devName,
				Platform:              adapter.Name(),
				Address:               "192.0.2.1:6030",
				Capacity:              adapter.Capacity,
				LLDPAging:             adapter.LLDPAging(),
				PerInterfaceStaleness: adapter.PerInterfaceStaleness(),
				NoPortCounters:        adapter.NoPortCounters(),
				CounterMaxGap:         adapter.CounterMaxGap(),
				TransceiverPort:       adapter.TransceiverPort,
				Domains:               allDoms,
			})
			for _, d := range allDoms {
				st.SetStream(devName, d, gnmi.StreamConnected, nil, t0)
			}
			h := NewREST(st, "test", nil, nil)

			for idx, item := range raw {
				resp := &gnmipb.SubscribeResponse{}
				if err := protojson.Unmarshal(item, resp); err != nil {
					t.Fatalf("record %d protojson.Unmarshal: %v", idx, err)
				}
				recv := t0.Add(time.Duration(idx+1) * 10 * time.Millisecond)
				res := semantic.Normalize(devName, resp, recv)
				if len(res.Observations) > 0 {
					st.Apply(res.Observations)
					seen := map[semantic.Domain]bool{}
					for _, o := range res.Observations {
						if o.Domain != "" && !seen[o.Domain] {
							seen[o.Domain] = true
							assertValidREST(t, h, domainRESTEndpoint(devName, o.Domain), "record="+strconv.Itoa(idx)+" domain="+string(o.Domain))
						}
					}
				}
				if res.Sync {
					for _, d := range allDoms {
						st.SetStream(devName, d, gnmi.StreamSynced, nil, recv)
					}
				}
			}

			// Final state: verify every REST endpoint returns HTTP 200 with valid JSON.
			endpoints := []string{
				"/api/v1/health",
				"/api/v1/stats",
				"/api/v1/devices",
				"/api/v1/devices/" + devName,
				"/api/v1/lldp",
				"/api/v1/links",
				"/api/v1/optics",
				"/api/v1/isis/adjacencies",
				"/api/v1/isis/topology",
				"/api/v1/bgp/neighbors",
				"/api/v1/bgp/peer-groups",
				"/api/v1/bfd/sessions",
				"/api/v1/ospf/adjacencies",
				"/api/v1/alarms",
				"/api/v1/hardware",
				"/api/v1/resources",
				"/api/v1/ntp",
				"/api/v1/qos",
				"/api/v1/pipeline",
				"/api/v1/forwarding",
				"/api/v1/evpn",
				"/api/v1/vxlan",
			}
			for _, d := range allDoms {
				endpoints = append(endpoints, domainRESTEndpoint(devName, d))
			}
			for _, ep := range endpoints {
				assertValidREST(t, h, ep, "final")
			}

			// Verify Prometheus Gather succeeds cleanly.
			reg := prometheus.NewPedanticRegistry()
			reg.MustRegister(NewCollector(st, nil))
			mfs, err := reg.Gather()
			if err != nil {
				t.Fatalf("prometheus Gather failed: %v", err)
			}
			if len(mfs) == 0 {
				t.Fatal("prometheus Gather returned 0 metric families")
			}
		})
	}
	if replayed == 0 {
		t.Fatal("replayed 0 capture fixtures")
	}
}
