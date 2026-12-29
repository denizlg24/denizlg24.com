# The image behind both consoles: Vivado's libraries plus what a project from
# git needs. No licence, token or vendor file goes in it.
ARG BASE=local/vivado:2026.2
FROM ${BASE}
USER root
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    bash-completion curl gh git git-lfs iptables jq less nano openssh-client tmux vim-tiny \
  && ln -sf /usr/bin/vim.tiny /usr/local/bin/vim \
  && git lfs install --system \
  && rm -rf /var/lib/apt/lists/*
COPY gitconfig /etc/gitconfig.d/vivado
RUN git config --system include.path /etc/gitconfig.d/vivado
COPY tmux.conf /etc/tmux.conf
COPY --chmod=0755 vivado /usr/local/bin/vivado
USER ubuntu
WORKDIR /work
