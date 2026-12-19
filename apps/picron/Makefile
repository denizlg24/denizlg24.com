.PHONY: build run test host clean

build:
	go build -o picron .

run: build
	./picron

test:
	go test -race ./...

# The binary installed as /usr/local/bin/picron on x86_64 hosts (pi-cloud, Forge).
host:
	GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -ldflags="-s -w" -o picron-linux-amd64 .

clean:
	rm -f picron picron-linux-amd64
