# Linux smbd over a two-branch mergerfs, at the production versions. Used by
# run.sh; never deployed.
FROM ubuntu:24.04
ARG MERGERFS_VERSION=2.42.0
RUN apt-get update -qq \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    acl attr ca-certificates curl fuse3 iproute2 jq nftables python3 python3-pip \
    rsyslog samba samba-vfs-modules smbclient unzip >/dev/null \
  && curl -fsSL -o /tmp/mergerfs.deb "https://github.com/trapexit/mergerfs/releases/download/${MERGERFS_VERSION}/mergerfs_${MERGERFS_VERSION}.ubuntu-noble_$(dpkg --print-architecture).deb" \
  && dpkg -i /tmp/mergerfs.deb >/dev/null \
  && pip install -q --break-system-packages smbprotocol==1.15.0 \
  && rm -rf /tmp/mergerfs.deb /var/lib/apt/lists/* \
  && userdel -r ubuntu \
  && useradd --uid 1000 --user-group --no-create-home --shell /usr/sbin/nologin denizlg24 \
  && groupadd -o -g 1000 deniz-cloud-storage
COPY --from=oven/bun:1.4.0 /usr/local/bin/bun /usr/local/bin/bun
