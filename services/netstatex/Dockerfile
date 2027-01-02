# Build
# Both bases are pinned by digest so a rebuild of the same commit gives the same
# image. Refresh with: docker buildx imagetools inspect <image:tag>
FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
# Dependencies first so code edits do not invalidate the module cache.
COPY go.mod go.sum ./
RUN go mod download
COPY . .
ARG VERSION=dev
ARG COMMIT=none
ARG DATE=unknown
RUN CGO_ENABLED=0 go build -trimpath \
      -ldflags "-s -w \
        -X github.com/hervehildenbrand/netstatex/internal/version.Version=${VERSION} \
        -X github.com/hervehildenbrand/netstatex/internal/version.Commit=${COMMIT} \
        -X github.com/hervehildenbrand/netstatex/internal/version.Date=${DATE}" \
      -o /out/netstatex ./cmd/netstatex

# Run
FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
COPY --from=build /out/netstatex /usr/local/bin/netstatex
COPY --from=build /src/LICENSE /LICENSE
COPY --from=build /src/THIRD_PARTY_NOTICES.md /THIRD_PARTY_NOTICES.md
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/netstatex"]
CMD ["serve", "--config", "/etc/netstatex/netstatex.yaml"]
