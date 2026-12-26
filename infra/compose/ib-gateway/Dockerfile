FROM ghcr.io/gnzsnz/ib-gateway:stable
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends oathtool xdotool \
 && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 supervise.sh /usr/local/bin/supervise
USER 1000:1000
CMD ["/usr/local/bin/supervise"]
