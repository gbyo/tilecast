package supervisor

import "syscall"

// deviceOf returns the device of a path, or 0.
func deviceOf(path string) uint64 {
	var stat syscall.Stat_t
	if syscall.Stat(path, &stat) != nil {
		return 0
	}
	return uint64(stat.Dev)
}
