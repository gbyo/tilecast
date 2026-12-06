#define _GNU_SOURCE
#include "wayland-handoff.h"

#include <errno.h>
#include <fcntl.h>
#include <stddef.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static const char offer[] = { 'T', 'C', 'E', 'W', 1 };

static int
reject (int fd, int reason)
{
  if (fd >= 0)
    close (fd);
  errno = reason;
  return -1;
}

static int
socket_value (int fd, int property)
{
  int value;
  socklen_t size = sizeof value;
  if (getsockopt (fd, SOL_SOCKET, property, &value, &size) < 0 || size != sizeof value)
    return -1;
  return value;
}

static int
peer_is (int fd, uid_t uid)
{
  struct ucred credentials;
  socklen_t size = sizeof credentials;
  return getsockopt (fd, SOL_SOCKET, SO_PEERCRED, &credentials, &size) == 0
      && size == sizeof credentials && credentials.uid == uid;
}

static int
wayland_name (const char *name)
{
  static const char allowed[] =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";
  return strncmp (name, "wayland-", 8) == 0 && name[8] != '\0'
      && name[strspn (name, allowed)] == '\0';
}

static int
connect_unix (const char *path, int type)
{
  struct sockaddr_un address = { .sun_family = AF_UNIX };
  if (strlen (path) >= sizeof address.sun_path) {
    errno = ENAMETOOLONG;
    return -1;
  }
  strcpy (address.sun_path, path);
  int fd = socket (AF_UNIX, type | SOCK_CLOEXEC | SOCK_NONBLOCK, 0);
  if (fd < 0)
    return -1;
  if (connect (fd, (struct sockaddr *) &address, sizeof address) < 0)
    return reject (fd, errno);
  return fd;
}

int
tc_wayland_connect_endpoint (TcWaylandPurpose purpose)
{
  const char *path = purpose == TC_WAYLAND_PROBE ? TC_WAYLAND_PROBE_ENDPOINT : TC_WAYLAND_ENDPOINT;
  int fd = connect_unix (path, SOCK_SEQPACKET);
  if (fd < 0 || peer_is (fd, 0))
    return fd;
  return reject (fd, EPERM);
}

static int
desktop_path (char *buffer, size_t size, uid_t uid)
{
  int length = snprintf (buffer, size, "/run/user/%u/", (unsigned) uid);
  return length > 0 && (size_t) length < size ? length : -1;
}

int
tc_wayland_connect_display (uid_t uid, const char *name)
{
  char path[sizeof ((struct sockaddr_un *) 0)->sun_path];
  int prefix = desktop_path (path, sizeof path, uid);
  if (!name || !wayland_name (name) || prefix < 0 || strlen (name) >= sizeof path - (size_t) prefix) {
    errno = EINVAL;
    return -1;
  }
  struct stat file;
  path[prefix - 1] = '\0';
  if (lstat (path, &file) < 0)
    return -1;
  if (!S_ISDIR (file.st_mode) || file.st_uid != uid || (file.st_mode & 0077) != 0) {
    errno = EPERM;
    return -1;
  }
  path[prefix - 1] = '/';
  strcpy (path + prefix, name);
  if (lstat (path, &file) < 0)
    return -1;
  if (!S_ISSOCK (file.st_mode) || file.st_uid != uid) {
    errno = EPERM;
    return -1;
  }
  int fd = connect_unix (path, SOCK_STREAM);
  if (fd < 0 || peer_is (fd, uid))
    return fd;
  return reject (fd, EPERM);
}

int
tc_wayland_offer_display (int channel, int display)
{
  union {
    struct cmsghdr alignment;
    char bytes[CMSG_SPACE (sizeof display)];
  } control = {0};
  struct iovec body = { .iov_base = (void *) offer, .iov_len = sizeof offer };
  struct msghdr message = {
    .msg_iov = &body, .msg_iovlen = 1,
    .msg_control = control.bytes, .msg_controllen = sizeof control.bytes,
  };
  struct cmsghdr *header = CMSG_FIRSTHDR (&message);
  header->cmsg_level = SOL_SOCKET;
  header->cmsg_type = SCM_RIGHTS;
  header->cmsg_len = CMSG_LEN (sizeof display);
  memcpy (CMSG_DATA (header), &display, sizeof display);
  return sendmsg (channel, &message, MSG_NOSIGNAL) == sizeof offer ? 0 : -1;
}

static int
valid_display (int fd, uid_t uid)
{
  struct sockaddr_un address = {0};
  socklen_t size = sizeof address;
  if (socket_value (fd, SO_TYPE) != SOCK_STREAM || !peer_is (fd, uid)
      || getpeername (fd, (struct sockaddr *) &address, &size) < 0
      || address.sun_family != AF_UNIX || size <= offsetof (struct sockaddr_un, sun_path)
      || !memchr (address.sun_path, '\0', sizeof address.sun_path))
    return 0;
  char prefix[32];
  int length = desktop_path (prefix, sizeof prefix, uid);
  return length > 0 && strncmp (address.sun_path, prefix, (size_t) length) == 0
      && wayland_name (address.sun_path + length);
}

int
tc_wayland_receive_display (int channel, uid_t desktop_uid)
{
  if (!desktop_uid || !peer_is (channel, desktop_uid) || socket_value (channel, SO_TYPE) != SOCK_SEQPACKET) {
    errno = EPERM;
    return -1;
  }
  char marker[sizeof offer];
  union {
    struct cmsghdr alignment;
    char bytes[CMSG_SPACE (sizeof (int) * 4)];
  } control = {0};
  struct iovec body = { .iov_base = marker, .iov_len = sizeof marker };
  struct msghdr message = {
    .msg_iov = &body, .msg_iovlen = 1,
    .msg_control = control.bytes, .msg_controllen = sizeof control.bytes,
  };
  ssize_t count = recvmsg (channel, &message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC);
  if (count < 0)
    return -1;

  int received = -1;
  int valid = count == sizeof marker && memcmp (marker, offer, sizeof offer) == 0
      && !(message.msg_flags & (MSG_TRUNC | MSG_CTRUNC));
  for (struct cmsghdr *header = CMSG_FIRSTHDR (&message); header; header = CMSG_NXTHDR (&message, header)) {
    if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS
        || header->cmsg_len < CMSG_LEN (0)) {
      valid = 0;
      continue;
    }
    size_t bytes = header->cmsg_len - CMSG_LEN (0);
    for (size_t offset = 0; offset + sizeof (int) <= bytes; offset += sizeof (int)) {
      int fd;
      memcpy (&fd, CMSG_DATA (header) + offset, sizeof fd);
      if (received < 0)
        received = fd;
      else {
        close (fd);
        valid = 0;
      }
    }
  }
  if (received < 0 || !valid || !valid_display (received, desktop_uid))
    return reject (received, EBADMSG);

  /* libwayland takes ownership. Never expose the desktop fd to exec(). */
  return received;
}

int
tc_wayland_systemd_listener (TcWaylandPurpose purpose)
{
  const int fd = 3;
  const char *path = purpose == TC_WAYLAND_PROBE ? TC_WAYLAND_PROBE_ENDPOINT : TC_WAYLAND_ENDPOINT;
  const char *name = purpose == TC_WAYLAND_PROBE ? "wayland-probe" : "wayland-session";
  size_t path_size = strlen (path) + 1;
  char pid[32];
  snprintf (pid, sizeof pid, "%ld", (long) getpid ());
  const char *listen_pid = getenv ("LISTEN_PID");
  const char *listen_fds = getenv ("LISTEN_FDS");
  const char *listen_names = getenv ("LISTEN_FDNAMES");
  struct sockaddr_un address = {0};
  socklen_t size = sizeof address;
  if (!listen_pid || strcmp (listen_pid, pid) || !listen_fds || strcmp (listen_fds, "1")
      || !listen_names || strcmp (listen_names, name)
      || socket_value (fd, SO_TYPE) != SOCK_SEQPACKET || socket_value (fd, SO_ACCEPTCONN) != 1
      || getsockname (fd, (struct sockaddr *) &address, &size) < 0 || address.sun_family != AF_UNIX
      || size != offsetof (struct sockaddr_un, sun_path) + path_size
      || memcmp (address.sun_path, path, path_size)) {
    errno = EINVAL;
    return -1;
  }
  int flags = fcntl (fd, F_GETFL);
  if (flags < 0 || fcntl (fd, F_SETFL, flags | O_NONBLOCK) < 0 || fcntl (fd, F_SETFD, FD_CLOEXEC) < 0)
    return -1;
  unsetenv ("LISTEN_PID");
  unsetenv ("LISTEN_FDS");
  unsetenv ("LISTEN_FDNAMES");
  return fd;
}

static int
wait_for_input (int fd, int timeout_ms)
{
  struct pollfd wait = { .fd = fd, .events = POLLIN };
  int result = poll (&wait, 1, timeout_ms);
  if (result < 0)
    return -1;
  if (!(wait.revents & POLLIN)) {
    errno = result == 0 ? ETIMEDOUT : EPIPE;
    return -1;
  }
  return 0;
}

int
tc_wayland_accept_offer (int listener, uid_t desktop_uid, int *channel)
{
  if (wait_for_input (listener, 2000) < 0)
    return -1;
  int connection = accept4 (listener, NULL, NULL, SOCK_NONBLOCK | SOCK_CLOEXEC);
  if (connection < 0)
    return -1;
  if (!peer_is (connection, desktop_uid))
    return reject (connection, EPERM);
  if (wait_for_input (connection, 500) < 0)
    return reject (connection, errno);
  int display = tc_wayland_receive_display (connection, desktop_uid);
  if (display < 0)
    return reject (connection, errno);
  *channel = connection;
  return display;
}
