// gnmifake is a load-generating gNMI target for the out-of-process scale run.
// It serves the same stream as the in-process scale test, over TCP, so that
// netstatex can be measured as a normal process with nothing else inside it.
// It serves -ports consecutive ports so each configured device has its own
// target (netstatex rejects two devices on one address:port).
package main

import (
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/hervehildenbrand/netstatex/internal/gnmi/gnmitest"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:16060", "address of the first port to serve gNMI on")
	ports := flag.Int("ports", 1, "number of consecutive ports to serve, one per device")
	ifaces := flag.Int("interfaces", 100, "interfaces per subscription")
	interval := flag.Duration("interval", time.Second, "sample interval")
	flag.Parse()

	host, first, err := net.SplitHostPort(*listen)
	base, _ := strconv.Atoi(first)
	if err != nil || base < 1 || *ports < 1 {
		fmt.Fprintln(os.Stderr, "gnmifake: -listen needs host:port and -ports at least 1")
		os.Exit(2)
	}
	var servers []*gnmitest.Server
	for i := range *ports {
		lis, err := net.Listen("tcp", net.JoinHostPort(host, strconv.Itoa(base+i)))
		if err != nil {
			fmt.Fprintln(os.Stderr, "gnmifake:", err)
			os.Exit(1)
		}
		s := gnmitest.Listen(lis)
		s.OnSubscribe = gnmitest.ScaleStream(*ifaces, *interval)
		servers = append(servers, s)
	}
	fmt.Printf("gnmifake listening on %s ports %d-%d: %d interfaces every %s\n", host, base, base+*ports-1, *ifaces, *interval)

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	for _, s := range servers {
		s.Stop()
	}
}
