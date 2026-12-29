FROM ubuntu:24.04
ENV LANG=C.UTF-8
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y tigervnc-standalone-server tigervnc-tools openbox xfonts-base xterm dbus-x11 libx11-xcb1 libxkbcommon0 libxkbfile1 libxcb-util1 libxrandr2 libxinerama1 libxcursor1 libsm6 libxtst6 libxcomposite1 libxdamage1 libxfixes3 libxv1 libxpm4 libfontconfig1 libglx-mesa0 libegl1 libgl1-mesa-dri libncursesw6 libedit2 libfl2 libatomic1 libudev1 gawk xz-utils rsync  --no-install-recommends ca-certificates locales libtinfo6 libncurses6 libxrender1 libxtst6 libxi6 libxft2 libxext6 libx11-6 libxss1 libgtk-3-0t64 libgtk2.0-0t64 libgl1 libglu1-mesa libnss3 libasound2t64 libxt6t64 libxkbcommon-x11-0 libxcb-xinerama0 libxcb-cursor0 libxcb-icccm4 libxcb-image0 libxcb-keysyms1 libxcb-render-util0 libusb-1.0-0 libuuid1 libcanberra-gtk-module fonts-dejavu-core x11-utils xauth unzip zip file gcc g++ make perl python3 procps net-tools lsb-release iproute2 libstdc++6 libgomp1 libcrypt1 libnuma1 libtirpc3t64 libncurses-dev && locale-gen en_US.UTF-8 && rm -rf /var/lib/apt/lists/*
ENV LANG=en_US.UTF-8
ENV HOME=/home/ubuntu USER=ubuntu XDG_RUNTIME_DIR=/tmp/runtime DISPLAY=:1
USER ubuntu
WORKDIR /work
