//go:build !unix

package finetune

import "math"

// ponytail: no free-space call without Unix (the server image is Linux), so every chunk passes the disk check there.
func freeSpace(string) (uint64, error) { return math.MaxUint64, nil }
