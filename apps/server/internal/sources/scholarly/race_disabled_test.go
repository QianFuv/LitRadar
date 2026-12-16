//go:build !race

package scholarly

// isRaceEnabled reports whether the test binary was built with -race.
const isRaceEnabled = false
