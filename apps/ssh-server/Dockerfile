FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /ssh-server .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /ssh-server /ssh-server
ENV PORT=2222 HOST_KEY_PATH=/keys/host_key
EXPOSE 2222
ENTRYPOINT ["/ssh-server"]
