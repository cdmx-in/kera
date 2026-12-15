// Package claudeskills embeds the Claude Code skills that Kera serves for download, so every install hands out the
// skill that matches the version it runs. The other folders here (kera-evals) are used from a checkout.
package claudeskills

import "embed"

// KeraCowork is the kera-cowork skill folder: SKILL.md, reference.md and scripts/.
//
//go:embed kera-cowork
var KeraCowork embed.FS
