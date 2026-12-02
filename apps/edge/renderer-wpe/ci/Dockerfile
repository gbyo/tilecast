# Build and headless-test environment for tilecast-renderer-wpe.
# WPE WebKit 2.54 with WPEPlatform (wpe-platform-2.0) from Debian sid.
FROM debian:sid
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      build-essential cmake ninja-build pkg-config ca-certificates curl \
      libwpewebkit-2.0-dev libjson-glib-dev libglib2.0-dev \
      libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libgbm-dev libdrm-dev libwayland-dev wayland-protocols libxkbcommon-dev libinput-dev libudev-dev \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav gstreamer1.0-gl \
      mesa-utils libgl1-mesa-dri libegl1 fonts-dejavu-core \
      ffmpeg python3 \
      libwireplumber-0.5-dev pipewire pipewire-bin wireplumber gstreamer1.0-pipewire gstreamer1.0-tools dbus-daemon \
    && rm -rf /var/lib/apt/lists/*
