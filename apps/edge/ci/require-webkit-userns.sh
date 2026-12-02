# Read-only prerequisite for the privileged systemd/WebKit fixtures.
# Ubuntu's AppArmor setting is host-wide, even inside a privileged container.
# GitHub-hosted runners configure their disposable VM explicitly. Never
# modify the operator's host policy from a test script.
require_webkit_userns() {
  local container=$1 setting
  setting=$(docker exec "$container" sh -c '
    p=/proc/sys/kernel/apparmor_restrict_unprivileged_userns
    if [ -e "$p" ]; then cat "$p"; fi
  ') || {
    echo "Could not read the Docker host's user-namespace policy." >&2
    return 1
  }
  case "$setting" in
    ""|0) return 0 ;; # kernel without the restriction, or already configured
    *)
      echo "WebKit needs unprivileged user namespaces. Run on a disposable test VM configured for bubblewrap; this script will not change the host AppArmor policy." >&2
      return 1
      ;;
  esac
}
