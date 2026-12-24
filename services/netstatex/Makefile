GO      ?= go
PKGS    := ./...
VERSION ?= $(shell git describe --tags --always --dirty 2>/dev/null || echo dev)
COMMIT  ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo none)
DATE    ?= $(shell date -u +%Y-%m-%dT%H:%M:%SZ)
LDFLAGS := -s -w \
  -X github.com/hervehildenbrand/netstatex/internal/version.Version=$(VERSION) \
  -X github.com/hervehildenbrand/netstatex/internal/version.Commit=$(COMMIT) \
  -X github.com/hervehildenbrand/netstatex/internal/version.Date=$(DATE)

.PHONY: fmt vet lint test bench cover vuln check build clean

fmt:            ## gofmt check (fails on unformatted files)
	@out=$$(gofmt -l . 2>/dev/null); if [ -n "$$out" ]; then echo "gofmt needed:"; echo "$$out"; exit 1; fi

vet:
	$(GO) vet $(PKGS)

lint:           ## golangci-lint (install: brew install golangci-lint)
	golangci-lint run $(PKGS)

test:
	$(GO) test -race -count=1 $(PKGS)

bench:
	GOMAXPROCS=4 GOGC=100 GOMEMLIMIT=off $(GO) test -run '^$$' -bench 'Benchmark(DecodeEight|StoreApplyEight|StoreInventoryRetainedHeap|WSTake|WSEncodeInterface|PromGather)' -benchmem -count=3 ./internal/semantic ./internal/state ./internal/api

cover:          ## coverage report; fails below 80%
	$(GO) test -race -count=1 -coverprofile=coverage.out $(PKGS)
	@total=$$($(GO) tool cover -func=coverage.out | awk '/^total:/ {gsub("%","",$$3); print $$3}'); \
	  echo "total coverage: $$total%"; \
	  awk -v t="$$total" 'BEGIN { if (t+0 < 80) { print "coverage below 80%"; exit 1 } }'

vuln:           ## govulncheck under the go.mod toolchain (needs network)
	$(GO) run golang.org/x/vuln/cmd/govulncheck@v1.10.0 $(PKGS)

check: fmt vet lint test

build:
	$(GO) build -ldflags '$(LDFLAGS)' -o netstatex ./cmd/netstatex

clean:
	rm -f netstatex coverage.out
