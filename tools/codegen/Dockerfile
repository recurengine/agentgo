# protobuf 代码生成环境：buf + Go 插件 + Node 插件，版本固定。
# 由 scripts/generate-proto.sh 按本文件内容哈希构建/复用镜像，开发者无需本地安装这些工具。
#
# 升级任一版本时请单独提交，并重新生成、review 生成代码 diff。
ARG BUF_VERSION=1.68.4
ARG PROTOC_GEN_GO_VERSION=v1.28.1
ARG PROTOC_GEN_GO_GRPC_VERSION=v1.5.1
ARG PROTOC_GEN_CONNECT_GO_VERSION=v1.19.0
ARG PROTOC_GEN_ES_VERSION=2.17.0
ARG GOPROXY=https://goproxy.cn,direct
ARG NPM_REGISTRY=https://registry.npmmirror.com

FROM golang:1.27.5-alpine AS goplugins
ARG PROTOC_GEN_GO_VERSION PROTOC_GEN_GO_GRPC_VERSION PROTOC_GEN_CONNECT_GO_VERSION GOPROXY
ENV GOPROXY=${GOPROXY}
RUN go install google.golang.org/protobuf/cmd/protoc-gen-go@${PROTOC_GEN_GO_VERSION} \
 && go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@${PROTOC_GEN_GO_GRPC_VERSION} \
 && go install connectrpc.com/connect/cmd/protoc-gen-connect-go@${PROTOC_GEN_CONNECT_GO_VERSION}

FROM node:24-alpine
ARG BUF_VERSION PROTOC_GEN_ES_VERSION NPM_REGISTRY
RUN npm install -g --registry="${NPM_REGISTRY}" \
      @bufbuild/buf@${BUF_VERSION} \
      @bufbuild/protoc-gen-es@${PROTOC_GEN_ES_VERSION} \
 && npm cache clean --force
COPY --from=goplugins /go/bin/protoc-gen-go /usr/local/bin/
COPY --from=goplugins /go/bin/protoc-gen-go-grpc /usr/local/bin/
COPY --from=goplugins /go/bin/protoc-gen-connect-go /usr/local/bin/

WORKDIR /work
ENTRYPOINT []
CMD ["buf", "generate"]
