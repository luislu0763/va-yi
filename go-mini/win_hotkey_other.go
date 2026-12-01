//go:build !windows

package main

func setCtrlCCConfig(enabled bool, intervalMs int) {}

func focusExistingDeedleWindow() bool { return false }

func startPlatformHotkeys(
	translateShortcut, toggleShortcut string,
	enableCtrlCC bool,
	ctrlCCInterval int,
	onTranslate func(string),
	onOpenWindow func(),
) {
	// No-op on non-Windows platforms
}
