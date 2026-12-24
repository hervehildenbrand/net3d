package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"

	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
)

type rest struct {
	store       *state.Store
	version     string
	log         *slog.Logger
	journal     *Journal    // nil: /api/v1/events is disabled
	statsSource StatsSource // nil: /api/v1/stats reports zeroed telemetry counters
}

// RESTOption configures optional dependencies of NewREST.
type RESTOption func(*rest)

// WithStats attaches a StatsSource to GET /api/v1/stats.
func WithStats(src StatsSource) RESTOption {
	return func(r *rest) {
		r.statsSource = src
	}
}

// NewREST returns the read-only /api/v1 handler, serving journal at
// /api/v1/events; a nil journal disables that endpoint.
func NewREST(store *state.Store, version string, log *slog.Logger, journal *Journal, opts ...RESTOption) http.Handler {
	if log == nil {
		log = slog.Default()
	}
	r := &rest{store: store, version: version, log: log, journal: journal}
	for _, opt := range opts {
		if opt != nil {
			opt(r)
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/health", r.get(r.health))
	mux.HandleFunc("/api/v1/stats", r.get(r.stats))
	mux.HandleFunc("/ready", r.get(r.ready))
	mux.HandleFunc("/api/v1/metrics", r.get(r.metrics))
	mux.HandleFunc("/api/v1/devices", r.get(r.devices))
	mux.HandleFunc("/api/v1/devices/{device}", r.get(r.device))
	mux.HandleFunc("/api/v1/devices/{device}/interfaces", r.get(r.interfaces))
	mux.HandleFunc("/api/v1/devices/{device}/interfaces/{interface}", r.get(r.iface))
	mux.HandleFunc("/api/v1/devices/{device}/interfaces/{interface}/lldp", r.get(r.ifaceLLDP))
	mux.HandleFunc("/api/v1/devices/{device}/lldp", r.get(r.deviceLLDP))
	mux.HandleFunc("/api/v1/lldp", r.get(r.allLLDP))
	mux.HandleFunc("/api/v1/links", r.get(r.links))
	mux.HandleFunc("/api/v1/devices/{device}/interfaces/{interface}/optics", r.get(r.ifaceOptic))
	mux.HandleFunc("/api/v1/devices/{device}/optics", r.get(r.deviceOptics))
	mux.HandleFunc("/api/v1/optics", r.get(r.allOptics))
	mux.HandleFunc("/api/v1/devices/{device}/isis/adjacencies", r.get(r.deviceISIS))
	mux.HandleFunc("/api/v1/isis/adjacencies", r.get(r.allISIS))
	mux.HandleFunc("/api/v1/isis/topology", r.get(r.isisTopology))
	mux.HandleFunc("/api/v1/devices/{device}/bgp/neighbors", r.get(r.deviceBGPNeighbors))
	mux.HandleFunc("/api/v1/bgp/neighbors", r.get(r.allBGPNeighbors))
	mux.HandleFunc("/api/v1/bgp/summary", r.get(r.allBGPSummary))
	mux.HandleFunc("/api/v1/devices/{device}/bgp/peer-groups", r.get(r.deviceBGPPeerGroups))
	mux.HandleFunc("/api/v1/bgp/peer-groups", r.get(r.allBGPPeerGroups))
	mux.HandleFunc("/api/v1/devices/{device}/bfd/sessions", r.get(r.deviceBFDSessions))
	mux.HandleFunc("/api/v1/bfd/sessions", r.get(r.allBFDSessions))
	mux.HandleFunc("/api/v1/devices/{device}/ospf/adjacencies", r.get(r.deviceOSPF))
	mux.HandleFunc("/api/v1/ospf/adjacencies", r.get(r.allOSPF))
	mux.HandleFunc("/api/v1/devices/{device}/alarms", r.get(r.deviceAlarms))
	mux.HandleFunc("/api/v1/alarms", r.get(r.allAlarms))
	mux.HandleFunc("/api/v1/devices/{device}/hardware", r.get(r.deviceHardware))
	mux.HandleFunc("/api/v1/hardware", r.get(r.allHardware))
	mux.HandleFunc("/api/v1/devices/{device}/resources", r.get(r.deviceResources))
	mux.HandleFunc("/api/v1/resources", r.get(r.allResources))
	mux.HandleFunc("/api/v1/devices/{device}/ntp", r.get(r.deviceNTP))
	mux.HandleFunc("/api/v1/ntp", r.get(r.allNTP))
	mux.HandleFunc("/api/v1/devices/{device}/interfaces/{interface}/qos", r.get(r.ifaceQoS))
	mux.HandleFunc("/api/v1/devices/{device}/qos", r.get(r.deviceQoS))
	mux.HandleFunc("/api/v1/qos", r.get(r.allQoS))
	mux.HandleFunc("/api/v1/devices/{device}/pipeline", r.get(r.devicePipeline))
	mux.HandleFunc("/api/v1/pipeline", r.get(r.allPipeline))
	mux.HandleFunc("/api/v1/devices/{device}/forwarding", r.get(r.deviceForwarding))
	mux.HandleFunc("/api/v1/forwarding", r.get(r.allForwarding))
	mux.HandleFunc("/api/v1/devices/{device}/evpn", r.get(r.deviceEVPN))
	mux.HandleFunc("/api/v1/evpn", r.get(r.allEVPN))
	mux.HandleFunc("/api/v1/devices/{device}/vxlan", r.get(r.deviceVXLAN))
	mux.HandleFunc("/api/v1/vxlan", r.get(r.allVXLAN))
	mux.HandleFunc("/api/v1/events", r.get(r.events))
	mux.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		writeError(w, http.StatusNotFound, "NOT_FOUND", fmt.Sprintf("no such resource: %s", req.URL.Path))
	})
	return mux
}

// get enforces the read-only contract and JSON headers.
func (r *rest) get(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		if req.Method != http.MethodGet && req.Method != http.MethodHead {
			writeError(w, http.StatusMethodNotAllowed, "INVALID_REQUEST", "the API is read-only; use GET")
			return
		}
		h(w, req)
	}
}

const maxPooledJSONBufCap = 2 << 20 // 2 MiB

var jsonBufPool = sync.Pool{
	New: func() any {
		return new(bytes.Buffer)
	},
}

func parseDeviceFilter(req *http.Request) map[string]struct{} {
	values := req.URL.Query()["devices"]
	if len(values) == 0 {
		return nil
	}
	var out map[string]struct{}
	for _, raw := range values {
		for _, part := range strings.Split(raw, ",") {
			name := strings.TrimSpace(part)
			if name == "" {
				continue
			}
			if out == nil {
				out = make(map[string]struct{})
			}
			out[name] = struct{}{}
		}
	}
	return out
}

// writeJSON encodes before it answers: a value that cannot be encoded is a 500,
// not a 200 with an empty body.
func writeJSON(w http.ResponseWriter, code int, v any) {
	buf := jsonBufPool.Get().(*bytes.Buffer)
	buf.Reset()
	defer func() {
		if buf.Cap() <= maxPooledJSONBufCap {
			buf.Reset()
			jsonBufPool.Put(buf)
		}
	}()
	if err := json.NewEncoder(buf).Encode(v); err != nil {
		slog.Default().Error("failed to marshal JSON response", "event", "api_encode", "status", code, "err", err)
		var e ErrorDTO
		e.Error.Code = "INTERNAL_ERROR"
		e.Error.Message = "failed to encode JSON response"
		buf.Reset()
		_ = json.NewEncoder(buf).Encode(e)
		code = http.StatusInternalServerError
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_, _ = w.Write(buf.Bytes())
}

func writeError(w http.ResponseWriter, code int, errCode, msg string) {
	var e ErrorDTO
	e.Error.Code, e.Error.Message = errCode, msg
	writeJSON(w, code, e)
}

func (r *rest) health(w http.ResponseWriter, _ *http.Request) {
	h := r.store.Health()
	var out HealthDTO
	out.Status, out.Version = "ok", r.version
	out.Devices.Total, out.Devices.Live, out.Devices.Stale, out.Devices.Unknown = h.Total, h.Live, h.Stale, h.Unknown
	writeJSON(w, http.StatusOK, out)
}

// ready latches on the first stream to reach StreamSynced. It stays ready
// afterwards: an orchestrator removing the process because telemetry went stale
// would take away the only thing that reports the staleness.
func (r *rest) ready(w http.ResponseWriter, _ *http.Request) {
	h := r.store.Health()
	var out HealthDTO
	out.Version = r.version
	out.Devices.Total, out.Devices.Live, out.Devices.Stale, out.Devices.Unknown = h.Total, h.Live, h.Stale, h.Unknown
	if !r.store.EverSynced() {
		out.Status = "not_ready"
		writeJSON(w, http.StatusServiceUnavailable, out)
		return
	}
	out.Status = "ready"
	writeJSON(w, http.StatusOK, out)
}

func (r *rest) metrics(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, semantic.Metrics)
}

func (r *rest) devices(w http.ResponseWriter, _ *http.Request) {
	devs := r.store.Devices()
	out := make([]DeviceDTO, 0, len(devs))
	for _, d := range devs {
		out = append(out, deviceDTO(d))
	}
	writeJSON(w, http.StatusOK, out)
}

func (r *rest) device(w http.ResponseWriter, req *http.Request) {
	d, ok := r.store.Device(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, deviceDTO(d))
}

func (r *rest) interfaces(w http.ResponseWriter, req *http.Request) {
	ifs, ok := r.store.Interfaces(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, InterfaceDTOs(ifs))
}

func (r *rest) iface(w http.ResponseWriter, req *http.Request) {
	dev, name := req.PathValue("device"), req.PathValue("interface")
	if _, ok := r.store.Device(dev); !ok {
		deviceNotFound(w, dev)
		return
	}
	i, ok := r.store.Interface(dev, name)
	if !ok {
		interfaceNotFound(w, dev, name)
		return
	}
	writeJSON(w, http.StatusOK, interfaceDTO(i))
}

func (r *rest) ifaceLLDP(w http.ResponseWriter, req *http.Request) {
	dev, name := req.PathValue("device"), req.PathValue("interface")
	if _, ok := r.store.Device(dev); !ok {
		deviceNotFound(w, dev)
		return
	}
	ns, _ := r.store.NeighborsOf(dev, name)
	if _, known := r.store.Interface(dev, name); !known && len(ns) == 0 {
		interfaceNotFound(w, dev, name)
		return
	}
	writeJSON(w, http.StatusOK, NeighborDTOs(ns))
}

func (r *rest) deviceLLDP(w http.ResponseWriter, req *http.Request) {
	ns, ok := r.store.Neighbors(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, NeighborDTOs(ns))
}

func (r *rest) allLLDP(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, NeighborDTOs(r.store.AllNeighbors()))
}

func (r *rest) links(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, LinkDTOs(r.store.Links()))
}

func (r *rest) ifaceOptic(w http.ResponseWriter, req *http.Request) {
	dev, name := req.PathValue("device"), req.PathValue("interface")
	if _, ok := r.store.Device(dev); !ok {
		deviceNotFound(w, dev)
		return
	}
	o, ok := r.store.Optic(dev, name)
	if !ok {
		writeError(w, http.StatusNotFound, "OPTIC_NOT_FOUND", fmt.Sprintf("no transceiver reported in %q on device %q", name, dev))
		return
	}
	writeJSON(w, http.StatusOK, opticDTO(o))
}

func (r *rest) deviceOptics(w http.ResponseWriter, req *http.Request) {
	os, ok := r.store.Optics(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, OpticDTOs(os))
}

func (r *rest) allOptics(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, OpticDTOs(r.store.AllOptics()))
}

func (r *rest) deviceISIS(w http.ResponseWriter, req *http.Request) {
	as, ok := r.store.Adjacencies(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, ISISAdjacencyDTOs(as))
}

func (r *rest) allISIS(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, ISISAdjacencyDTOs(r.store.AllAdjacencies()))
}

func (r *rest) isisTopology(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, ISISTopologyDTO(r.store.Topology()))
}

func (r *rest) deviceBGPNeighbors(w http.ResponseWriter, req *http.Request) {
	ns, ok := r.store.BGPNeighbors(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, BGPNeighborDTOs(ns))
}

func (r *rest) allBGPNeighbors(w http.ResponseWriter, req *http.Request) {
	devices := parseDeviceFilter(req)
	ni := req.URL.Query().Get("network_instance")
	writeJSON(w, http.StatusOK, BGPNeighborDTOs(r.store.AllBGPNeighborsFiltered(devices, ni)))
}

func (r *rest) allBGPSummary(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, BGPDeviceSummaryDTOs(r.store.AllBGPSummaries()))
}

func (r *rest) deviceBGPPeerGroups(w http.ResponseWriter, req *http.Request) {
	pgs, ok := r.store.BGPPeerGroups(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, BGPPeerGroupDTOs(pgs))
}

func (r *rest) deviceBFDSessions(w http.ResponseWriter, req *http.Request) {
	ss, ok := r.store.BFDSessions(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, BFDSessionDTOs(ss))
}

func (r *rest) allBFDSessions(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, BFDSessionDTOs(r.store.AllBFDSessions()))
}

func (r *rest) deviceOSPF(w http.ResponseWriter, req *http.Request) {
	as, ok := r.store.OSPFAdjacencies(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, OSPFAdjacencyDTOs(as))
}

func (r *rest) allOSPF(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, OSPFAdjacencyDTOs(r.store.AllOSPFAdjacencies()))
}

func (r *rest) deviceHardware(w http.ResponseWriter, req *http.Request) {
	hw, ok := r.store.Hardware(req.PathValue("device"))
	if !ok {
		deviceNotFound(w, req.PathValue("device"))
		return
	}
	writeJSON(w, http.StatusOK, deviceHardwareDTO(hw))
}

func (r *rest) allHardware(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, DeviceHardwareDTOs(r.store.AllHardware()))
}

func (r *rest) allBGPPeerGroups(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, BGPPeerGroupDTOs(r.store.AllBGPPeerGroups()))
}

// events answers "what changed since sequence N". A malformed query is the
// client's mistake and gets 400; an unknown device 404; a disabled journal 404
// with the setting to turn it on.
func (r *rest) events(w http.ResponseWriter, req *http.Request) {
	if r.journal == nil {
		writeError(w, http.StatusNotFound, "NOT_FOUND", "events are disabled (api.events_buffer: 0)")
		return
	}
	q := req.URL.Query()
	var since uint64
	limit := 100
	if s := q.Get("since"); s != "" {
		v, err := strconv.ParseUint(s, 10, 64)
		if err != nil {
			writeError(w, http.StatusBadRequest, "INVALID_REQUEST", "since must be a sequence number")
			return
		}
		since = v
	}
	if s := q.Get("limit"); s != "" {
		v, err := strconv.Atoi(s)
		if err != nil || v < 1 {
			writeError(w, http.StatusBadRequest, "INVALID_REQUEST", "limit must be a positive integer")
			return
		}
		limit = v
	}
	device := q.Get("device")
	if device != "" {
		if _, ok := r.store.Device(device); !ok {
			deviceNotFound(w, device)
			return
		}
	}
	if tail := q.Get("tail"); tail == "1" || tail == "true" {
		writeJSON(w, http.StatusOK, r.journal.Tail(device, limit))
		return
	}
	writeJSON(w, http.StatusOK, r.journal.Since(since, device, limit))
}

func deviceNotFound(w http.ResponseWriter, dev string) {
	writeError(w, http.StatusNotFound, "DEVICE_NOT_FOUND", fmt.Sprintf("device %q does not exist", dev))
}

func interfaceNotFound(w http.ResponseWriter, dev, name string) {
	writeError(w, http.StatusNotFound, "INTERFACE_NOT_FOUND", fmt.Sprintf("interface %q does not exist on device %q", name, dev))
}

func (r *rest) deviceAlarms(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	alarms, ok := r.store.Alarms(name)
	if !ok {
		deviceNotFound(w, name)
		return
	}
	writeJSON(w, http.StatusOK, AlarmDTOs(alarms))
}

func (r *rest) allAlarms(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, AlarmDTOs(r.store.AllAlarms()))
}

func (r *rest) deviceResources(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	res, ok := r.store.Resources(name)
	if !ok {
		deviceNotFound(w, name)
		return
	}
	writeJSON(w, http.StatusOK, deviceResourcesDTO(res))
}

func (r *rest) allResources(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, DeviceResourcesDTOs(r.store.AllResources()))
}

func (r *rest) deviceNTP(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	ntp, ok := r.store.NTP(name)
	if !ok {
		deviceNotFound(w, name)
		return
	}
	writeJSON(w, http.StatusOK, deviceNTPDTO(ntp))
}

func (r *rest) allNTP(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, DeviceNTPDTOs(r.store.AllNTP()))
}

func (r *rest) deviceQoS(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	if _, ok := r.store.Device(name); !ok {
		deviceNotFound(w, name)
		return
	}
	dropsOnly := req.URL.Query().Get("drops_only") == "true"
	q, ok := r.store.QoSFiltered(name, dropsOnly)
	if !ok {
		writeError(w, http.StatusNotFound, "DOMAIN_NOT_ENABLED", fmt.Sprintf("domain %q is not enabled on device %q", semantic.DomainQoS, name))
		return
	}
	writeJSON(w, http.StatusOK, deviceQoSDTO(q))
}

func (r *rest) ifaceQoS(w http.ResponseWriter, req *http.Request) {
	dev, name := req.PathValue("device"), req.PathValue("interface")
	if _, ok := r.store.Device(dev); !ok {
		deviceNotFound(w, dev)
		return
	}
	if _, ok := r.store.QoSFiltered(dev, true); !ok {
		writeError(w, http.StatusNotFound, "DOMAIN_NOT_ENABLED", fmt.Sprintf("domain %q is not enabled on device %q", semantic.DomainQoS, dev))
		return
	}
	qs, pfc, ok := r.store.InterfaceQoS(dev, name)
	if !ok {
		interfaceNotFound(w, dev, name)
		return
	}
	writeJSON(w, http.StatusOK, InterfaceQoSDTO{
		Device:    dev,
		Interface: name,
		Queues:    qosQueueDTOs(qs),
		PFC:       qosPFCDTOs(pfc),
	})
}

func (r *rest) allQoS(w http.ResponseWriter, req *http.Request) {
	dropsOnly := req.URL.Query().Get("drops_only") == "true"
	writeJSON(w, http.StatusOK, DeviceQoSDTOs(r.store.AllQoSFiltered(dropsOnly)))
}

func (r *rest) devicePipeline(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	if _, ok := r.store.Device(name); !ok {
		deviceNotFound(w, name)
		return
	}
	p, ok := r.store.Pipeline(name)
	if !ok {
		writeError(w, http.StatusNotFound, "DOMAIN_NOT_ENABLED", fmt.Sprintf("domain %q is not enabled on device %q", semantic.DomainPipeline, name))
		return
	}
	writeJSON(w, http.StatusOK, devicePipelineDTO(p))
}

func (r *rest) allPipeline(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, DevicePipelineDTOs(r.store.AllPipeline()))
}

func (r *rest) deviceForwarding(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	if _, ok := r.store.Device(name); !ok {
		deviceNotFound(w, name)
		return
	}
	f, ok := r.store.Forwarding(name)
	if !ok {
		writeError(w, http.StatusNotFound, "DOMAIN_NOT_ENABLED", fmt.Sprintf("domain %q is not enabled on device %q", semantic.DomainForwarding, name))
		return
	}
	writeJSON(w, http.StatusOK, deviceForwardingDTO(f))
}

func (r *rest) allForwarding(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, DeviceForwardingDTOs(r.store.AllForwarding()))
}

func (r *rest) deviceEVPN(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	if _, ok := r.store.Device(name); !ok {
		deviceNotFound(w, name)
		return
	}
	e, ok := r.store.EVPN(name)
	if !ok {
		writeError(w, http.StatusNotFound, "DOMAIN_NOT_ENABLED", fmt.Sprintf("domain %q is not enabled on device %q", semantic.DomainEVPN, name))
		return
	}
	writeJSON(w, http.StatusOK, evpnStateDTO(e))
}

func (r *rest) allEVPN(w http.ResponseWriter, req *http.Request) {
	devices := parseDeviceFilter(req)
	if req.URL.Query().Get("summary") == "true" {
		writeJSON(w, http.StatusOK, EVPNStateDTOs(r.store.AllEVPNSummary(devices)))
		return
	}
	writeJSON(w, http.StatusOK, EVPNStateDTOs(r.store.AllEVPNFiltered(devices)))
}

func (r *rest) deviceVXLAN(w http.ResponseWriter, req *http.Request) {
	name := req.PathValue("device")
	if _, ok := r.store.Device(name); !ok {
		deviceNotFound(w, name)
		return
	}
	v, ok := r.store.VXLAN(name)
	if !ok {
		writeError(w, http.StatusNotFound, "DOMAIN_NOT_ENABLED", fmt.Sprintf("domain %q is not enabled on device %q", semantic.DomainVXLAN, name))
		return
	}
	writeJSON(w, http.StatusOK, vxlanStateDTO(v))
}

func (r *rest) allVXLAN(w http.ResponseWriter, req *http.Request) {
	devices := parseDeviceFilter(req)
	q := req.URL.Query()
	summary := q.Get("summary") == "true"
	includeVNIs := !summary
	includeTunnels := !summary && q.Get("include_tunnels") != "false"
	writeJSON(w, http.StatusOK, VXLANStateDTOs(r.store.AllVXLANFiltered(devices, includeVNIs, includeTunnels)))
}
