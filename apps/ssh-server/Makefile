.PHONY: build run clean

BINARY = ssh-server

build:
	go build -o $(BINARY) .

run:
	PORT=2222 go run .

clean:
	rm -f $(BINARY)
