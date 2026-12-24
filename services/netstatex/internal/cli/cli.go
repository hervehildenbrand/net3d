// Package cli implements the netstatex subcommands. The binary's main only
// forwards os.Args; everything here is testable against the fake gNMI target.
package cli

import (
	"context"
	"crypto/tls"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/pprof"
	"os"
	"os/signal"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
	"google.golang.org/grpc"

	"github.com/hervehildenbrand/netstatex/internal/api"
	"github.com/hervehildenbrand/netstatex/internal/config"
	"github.com/hervehildenbrand/netstatex/internal/engine"
	"github.com/hervehildenbrand/netstatex/internal/semantic"
	"github.com/hervehildenbrand/netstatex/internal/state"
	"github.com/hervehildenbrand/netstatex/internal/version"
)

const usage = `usage: netstatex <command> [flags] [args]

commands:
  serve         run the engine and APIs until SIGINT/SIGTERM
  check-config  load and validate the configuration
  capabilities  run gNMI Capabilities against one device
  test-target   check connectivity, models, counters and LLDP of one device
  subscribe     stream one or more devices (or all) and print interface, lldp, optics, links, isis, ospf or bfd tables
  snapshot      stream until synced, print one table or JSON document, exit
  version       print build information

common flags: -config <path>   configuration file (default netstatex.yaml)
`

// CLI holds the process-level dependencies.
type CLI struct {
	Stdout, Stderr io.Writer
	// Stdin feeds the live view its keys; nil means no keyboard.
	Stdin io.Reader
	// DialOptions are appended to every gNMI session (tests inject bufconn).
	DialOptions []grpc.DialOption
	// Ctx is the base context of long-running commands (nil = Background).
	Ctx context.Context
	// OnListen is called with the bound API address once serve is listening.
	OnListen func(addr string)
	// restWriteTimeout overrides the default 30 s per-request REST write deadline (tests).
	restWriteTimeout time.Duration

	// log is built once per process. A slog handler serialises writes on its own
	// mutex only, so two handlers over one Stderr are two unsynchronised writers:
	// serve logs from the main goroutine while the engine logs stream state from
	// its own, and they would race on the same writer.
	log *slog.Logger
}

func (c *CLI) baseContext() context.Context {
	if c.Ctx != nil {
		return c.Ctx
	}
	return context.Background()
}

// Run executes one command and returns the exit code.
func (c *CLI) Run(args []string) int {
	if len(args) == 0 {
		fmt.Fprint(c.Stderr, usage)
		return 2
	}
	switch args[0] {
	case "version":
		fmt.Fprintln(c.Stdout, version.String())
		return 0
	case "check-config":
		return c.checkConfig(args[1:])
	case "capabilities":
		return c.capabilities(args[1:])
	case "test-target":
		return c.testTarget(args[1:])
	case "subscribe":
		return c.subscribe(args[1:])
	case "snapshot":
		return c.snapshot(args[1:])
	case "serve":
		return c.serve(args[1:])
	}
	fmt.Fprintf(c.Stderr, "unknown command %q\n\n%s", args[0], usage)
	return 2
}

func (c *CLI) flags(name string) (*flag.FlagSet, *string) {
	fs := flag.NewFlagSet("netstatex "+name, flag.ContinueOnError)
	fs.SetOutput(c.Stderr)
	cfgPath := fs.String("config", "netstatex.yaml", "configuration file")
	return fs, cfgPath
}

func (c *CLI) fail(err error) int {
	fmt.Fprintln(c.Stderr, "error:", err)
	return 1
}

// logger returns the process logger, building it on first use from cfg. One
// command run has one configuration, so the first caller's cfg is the only one.
func (c *CLI) logger(cfg *config.Config) *slog.Logger {
	if c.log != nil {
		return c.log
	}
	level := slog.LevelInfo
	if err := level.UnmarshalText([]byte(cfg.Logging.Level)); err != nil {
		level = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: level}
	if cfg.Logging.Format == "json" {
		c.log = slog.New(slog.NewJSONHandler(c.Stderr, opts))
	} else {
		c.log = slog.New(slog.NewTextHandler(c.Stderr, opts))
	}
	return c.log
}

// load builds the engine from path. When only is non-empty the configuration is
// narrowed to those devices first, so a command that reports on one device does
// not stream from every router in the file.
func (c *CLI) load(path string, sink state.Sink, only ...string) (*config.Config, *engine.Engine, error) {
	cfg, err := config.Load(path)
	if err != nil {
		return nil, nil, err
	}
	e, err := c.newEngine(cfg, sink, only...)
	if err != nil {
		return nil, nil, err
	}
	return cfg, e, nil
}

func (c *CLI) newEngine(cfg *config.Config, sink state.Sink, only ...string) (*engine.Engine, error) {
	if len(only) > 0 {
		kept := make([]config.DeviceConfig, 0, len(only))
		for _, name := range only {
			i := slices.IndexFunc(cfg.Devices, func(d config.DeviceConfig) bool { return d.Name == name })
			if i < 0 {
				return nil, fmt.Errorf("device %q is not in the configuration", name)
			}
			kept = append(kept, cfg.Devices[i])
		}
		cfg.Devices = kept
	}
	return engine.New(cfg, sink, c.logger(cfg), engine.WithDialOptions(c.DialOptions), engine.WithStartupStagger(0, 0))
}

func (c *CLI) checkConfig(args []string) int {
	fs, cfgPath := c.flags("check-config")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		return c.fail(err)
	}
	if _, err := serverTLS(cfg); err != nil {
		return c.fail(err)
	}
	names := make([]string, 0, len(cfg.Devices))
	for _, d := range cfg.Devices {
		names = append(names, d.Name)
	}
	fmt.Fprintf(c.Stdout, "config OK: %d device(s): %s\n", len(cfg.Devices), strings.Join(names, ", "))
	return 0
}

func (c *CLI) capabilities(args []string) int {
	fs, cfgPath := c.flags("capabilities")
	timeout := fs.Duration("timeout", 10*time.Second, "RPC timeout")
	if err := fs.Parse(args); err != nil || fs.NArg() != 1 {
		fmt.Fprintln(c.Stderr, "usage: netstatex capabilities [-config file] <device>")
		return 2
	}
	_, e, err := c.load(*cfgPath, nil, fs.Arg(0))
	if err != nil {
		return c.fail(err)
	}
	session, _, ok := e.Session(fs.Arg(0))
	if !ok {
		return c.fail(fmt.Errorf("device %q is not in the configuration", fs.Arg(0)))
	}
	defer func() { _ = session.Close() }()
	ctx, cancel := context.WithTimeout(context.Background(), *timeout)
	defer cancel()
	caps, err := session.Capabilities(ctx)
	if err != nil {
		return c.fail(err)
	}
	fmt.Fprintf(c.Stdout, "gNMI version: %s\n", caps.GetGNMIVersion())
	encs := make([]string, 0, len(caps.GetSupportedEncodings()))
	for _, enc := range caps.GetSupportedEncodings() {
		encs = append(encs, enc.String())
	}
	fmt.Fprintf(c.Stdout, "supported encodings: %s\n", strings.Join(encs, ", "))
	fmt.Fprintf(c.Stdout, "supported models (%d):\n", len(caps.GetSupportedModels()))
	for _, m := range caps.GetSupportedModels() {
		fmt.Fprintf(c.Stdout, "  %s %s (%s)\n", m.GetName(), m.GetVersion(), m.GetOrganization())
	}
	return 0
}

// serverTLS loads the API listener's TLS pair, or reports nil, nil when
// server.tls is not set. Both serve and checkConfig load it eagerly so a bad
// path fails startup (or check-config) instead of the first connection.
func serverTLS(cfg *config.Config) (*tls.Config, error) {
	if cfg.Server.TLS.CertFile == "" {
		return nil, nil
	}
	cert, err := tls.LoadX509KeyPair(cfg.Server.TLS.CertFile, cfg.Server.TLS.KeyFile)
	if err != nil {
		return nil, fmt.Errorf("server.tls: %w", err)
	}
	return &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{cert}}, nil
}

// buildServeSink creates the optional event journal and the store sink. When
// neither WebSocket streaming nor the REST event journal is enabled, it
// returns a nil sink so the store skips event/snapshot allocation on every
// notification.
type serveSink struct {
	journal *api.Journal
	hub     **api.Hub
}

func (s serveSink) Publish(ev state.Event) {
	if s.journal != nil {
		s.journal.Publish(ev)
	}
	if *s.hub != nil {
		(*s.hub).Publish(ev)
	}
}

func (s serveSink) WantsFullSnapshot(d semantic.Domain) bool {
	return *s.hub != nil && (*s.hub).HasDomainSubscribers(d)
}

func (s serveSink) WantsDeviceDomainSnapshot(device string, d semantic.Domain) bool {
	return *s.hub != nil && (*s.hub).HasDeviceDomainSubscribers(device, d)
}

func buildServeSink(apiCfg config.APIConfig, hub **api.Hub) (*api.Journal, state.Sink) {
	var journal *api.Journal
	if apiCfg.REST && apiCfg.EventsBuffer > 0 { // nothing reads it without REST
		journal = api.NewJournal(apiCfg.EventsBuffer)
	}
	if !apiCfg.WebSocket && journal == nil {
		return nil, nil
	}
	return journal, serveSink{journal: journal, hub: hub}
}

// sampleSpread is the default interval of the sampled domains, so their
// deliveries from the whole fleet fill it evenly.
const sampleSpread = 30 * time.Second

func (c *CLI) serve(args []string) int {
	fs, cfgPath := c.flags("serve")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	cfg, err := config.Load(*cfgPath)
	if err != nil {
		return c.fail(err)
	}
	// The hub is created after the engine's store exists; the sink binds late.
	// The journal sees every event first so a poller and a WebSocket client
	// never disagree about what happened.
	var hub *api.Hub
	journal, sink := buildServeSink(cfg.API, &hub)
	log := c.logger(cfg)
	e, err := engine.New(cfg, sink, log, engine.WithDialOptions(c.DialOptions), engine.WithSampleSpread(sampleSpread))
	if err != nil {
		return c.fail(err)
	}
	ctx, stop := signal.NotifyContext(c.baseContext(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	// SIGHUP re-reads the file and applies the device list without a restart.
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)

	var srv *http.Server
	if cfg.API.REST || cfg.API.WebSocket || cfg.API.Prometheus || cfg.Server.DebugPprof {
		// Load once, before binding the port, so a bad file fails startup instead of the first connection.
		tlsCfg, err := serverTLS(cfg)
		if err != nil {
			return c.fail(err)
		}
		ln, err := net.Listen("tcp", cfg.Server.Listen)
		if err != nil {
			return c.fail(fmt.Errorf("listen %s: %w", cfg.Server.Listen, err))
		}
		mux := http.NewServeMux()
		if cfg.API.WebSocket {
			hub = api.NewHub(e.Store(), log)
			hub.OriginPatterns = cfg.Server.WebSocketOrigins
			mux.Handle("/api/v1/stream", hub.Handler())
		}
		stats := engineStats{engine: e, hub: func() *api.Hub { return hub }}
		if cfg.API.Prometheus {
			reg := prometheus.NewRegistry()
			reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
			reg.MustRegister(api.NewCollector(e.Store(), stats))
			mux.Handle("/metrics", metricsHandler(reg, scrapeWriteTimeout))
		}
		if cfg.API.REST {
			wt := c.restWriteTimeout
			if wt <= 0 {
				wt = defaultRESTWriteTimeout
			}
			mux.Handle("/", restWriteDeadlineHandler(api.NewREST(e.Store(), version.Version, log, journal, api.WithStats(stats)), wt))
		}
		if cfg.Server.DebugPprof {
			registerPprof(mux)
		}
		var handler http.Handler = mux
		token := cfg.Server.Auth.Token()
		if token != "" {
			handler = api.RequireBearer(token, log, mux)
		}
		srv = &http.Server{Handler: handler, TLSConfig: tlsCfg, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second,
			ErrorLog: slog.NewLogLogger(log.Handler(), slog.LevelWarn)}
		go func() {
			var err error
			if tlsCfg != nil {
				err = srv.ServeTLS(ln, "", "")
			} else {
				err = srv.Serve(ln)
			}
			if err != nil && err != http.ErrServerClosed {
				log.Error("api server failed", "error", err)
			}
		}()
		log.Info("api listening", "addr", ln.Addr().String(), "rest", cfg.API.REST, "websocket", cfg.API.WebSocket, "prometheus", cfg.API.Prometheus, "pprof", cfg.Server.DebugPprof, "auth", token != "", "tls", tlsCfg != nil)
		if c.OnListen != nil {
			c.OnListen(ln.Addr().String())
		}
	}
	log.Info("netstatex starting", "version", version.Version, "devices", len(cfg.Devices))

	// Shutdown order: stop accepting API connections, close WebSocket
	// sessions, then stop the devices and wait for their goroutines.
	engineCtx, stopEngine := context.WithCancel(context.Background())
	engineDone := make(chan struct{})
	go func() { e.Run(engineCtx); close(engineDone) }()
wait:
	for {
		select {
		case <-hup:
			c.reload(*cfgPath, e, log)
		case <-ctx.Done():
			break wait
		}
	}
	log.Info("netstatex stopping")
	if srv != nil {
		shCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		_ = srv.Shutdown(shCtx)
		cancel()
	}
	if hub != nil {
		hub.Close()
	}
	stopEngine()
	<-engineDone
	log.Info("netstatex stopped")
	return 0
}

// maxScrapesInFlight bounds concurrent /metrics scrapes. A scrape materialises
// every series before writing it (about 285 MB at 500,000 series), so
// overlapping scrapes would multiply that; the extra one gets 503.
const maxScrapesInFlight = 1

// scrapeWriteTimeout bounds how long one scrape may take to write. Without it a
// client that stops reading would hold the only slot for as long as it stays
// connected. A minute is longer than any sane scrape timeout.
const scrapeWriteTimeout = time.Minute

// defaultRESTWriteTimeout bounds how long one REST response may take to write
// so a stalled client cannot hold a handler goroutine forever, while leaving
// WebSocket streams on /api/v1/stream unaffected.
const defaultRESTWriteTimeout = 30 * time.Second

func registerPprof(mux *http.ServeMux) {
	mux.HandleFunc("/debug/pprof/", pprof.Index)
	mux.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	mux.HandleFunc("/debug/pprof/profile", pprof.Profile)
	mux.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
	mux.HandleFunc("/debug/pprof/trace", pprof.Trace)
}

func restWriteDeadlineHandler(h http.Handler, writeTimeout time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(writeTimeout))
		h.ServeHTTP(w, r)
	})
}

func metricsHandler(g prometheus.Gatherer, writeTimeout time.Duration) http.Handler {
	h := promhttp.HandlerFor(g, promhttp.HandlerOpts{MaxRequestsInFlight: maxScrapesInFlight})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Not promhttp's Timeout: that buffers the whole response to enforce it.
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(writeTimeout))
		h.ServeHTTP(w, r)
	})
}

// reload re-reads the configuration on SIGHUP and hands the device list to the
// engine. A file that fails to load, or an entry that cannot be prepared,
// changes nothing: the running configuration stays and the error is logged
// where the operator will look for it.
func (c *CLI) reload(path string, e *engine.Engine, log *slog.Logger) {
	cfg, err := config.Load(path)
	if err != nil {
		log.Error("config reload failed, keeping the running configuration", "event", "config_reload", "error", err)
		return
	}
	res, err := e.Reload(cfg)
	if err != nil {
		log.Error("config reload rejected, keeping the running devices", "event", "config_reload", "error", err)
		return
	}
	log.Info("config reloaded", "event", "config_reload", "added", res.Added, "removed", res.Removed, "changed", res.Changed, "needs_restart", res.Ignored)
}

// engineStats adapts the engine counters and the hub's client count to the
// Prometheus collector. The hub is created after the collector, hence the func.
type engineStats struct {
	engine *engine.Engine
	hub    func() *api.Hub
}

func (s engineStats) EngineStats() api.EngineStats {
	st := s.engine.Stats()
	clients := 0
	if h := s.hub(); h != nil {
		clients = h.Clients()
	}
	var byStream map[string]api.StreamStats
	if len(st.ByStream) > 0 {
		byStream = make(map[string]api.StreamStats, len(st.ByStream))
		for name, ss := range st.ByStream {
			byStream[name] = api.StreamStats{
				Updates:      ss.Updates,
				Unmapped:     ss.Unmapped,
				Prefiltered:  ss.Prefiltered,
				DecodeErrors: ss.DecodeErrors,
			}
		}
	}
	return api.EngineStats{Updates: st.Updates, DecodeErrors: st.DecodeErrors, Unmapped: st.Unmapped, Prefiltered: st.Prefiltered, Reconnects: st.Reconnects, ReconnectsByDevice: st.ReconnectsByDevice, ByStream: byStream, WebSocketClients: clients}
}
