# syntax=docker/dockerfile:1

FROM golang:1.27.5-alpine AS build

# 构建阶段可覆盖的 Go 模块代理（默认使用国内镜像；可用 --build-arg 或 compose 构建参数覆盖）。
ARG GOPROXY=https://goproxy.cn,direct
ENV GOPROXY=${GOPROXY}

WORKDIR /src
ENV CGO_ENABLED=0 GOOS=linux GOTOOLCHAIN=local

# 依赖缓存与编译缓存使用 BuildKit cache mount：不写入镜像层，同一 builder 上跨构建、跨项目复用。
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download

COPY . .

RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go build -buildvcs=false -trimpath -ldflags="-s -w" -o /out/agentgod ./cmd/server

FROM alpine:3.22

RUN apk add --no-cache ca-certificates \
    && addgroup -S -g 10001 agentgo \
    && adduser -S -D -H -u 10001 -G agentgo agentgo \
    && mkdir -p /var/lib/agentgo/files \
    && chown -R 10001:10001 /var/lib/agentgo

COPY --from=build /out/agentgod /usr/local/bin/agentgod

USER 10001:10001
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/agentgod"]
