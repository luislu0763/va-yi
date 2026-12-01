//go:build windows

package main

import (
	"runtime"
	"strings"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var (
	user32               = syscall.NewLazyDLL("user32.dll")
	kernel32             = syscall.NewLazyDLL("kernel32.dll")
	procRegHotKey        = user32.NewProc("RegisterHotKey")
	procUnregHotKey      = user32.NewProc("UnregisterHotKey")
	procGetMessageW      = user32.NewProc("GetMessageW")
	procTranslateMsg     = user32.NewProc("TranslateMessage")
	procDispatchMsg      = user32.NewProc("DispatchMessageW")
	procOpenClip         = user32.NewProc("OpenClipboard")
	procCloseClip        = user32.NewProc("CloseClipboard")
	procGetClipData      = user32.NewProc("GetClipboardData")
	procGetClipSeq       = user32.NewProc("GetClipboardSequenceNumber")
	procGlobalLock       = kernel32.NewProc("GlobalLock")
	procGlobalUnlock     = kernel32.NewProc("GlobalUnlock")
	procSetWindowsHookEx = user32.NewProc("SetWindowsHookExW")
	procUnhookWindowsEx  = user32.NewProc("UnhookWindowsHookEx")
	procCallNextHookEx   = user32.NewProc("CallNextHookEx")
	procGetAsyncKeyState = user32.NewProc("GetAsyncKeyState")
	procGetModuleHandle  = kernel32.NewProc("GetModuleHandleW")
	procEnumWindows      = user32.NewProc("EnumWindows")
	procGetWindowTextW   = user32.NewProc("GetWindowTextW")
	procIsWindowVisible  = user32.NewProc("IsWindowVisible")
	procShowWindow       = user32.NewProc("ShowWindow")
	procSetForegroundWin = user32.NewProc("SetForegroundWindow")
	procSetWindowPos     = user32.NewProc("SetWindowPos")
)

const (
	modAlt       = 0x0001
	modControl   = 0x0002
	modShift     = 0x0004
	modWin       = 0x0008
	modNoRepeat  = 0x4000
	wmHotkey     = 0x0312
	cfUnicodeTxt = 13

	whKeyboardLL = 13
	wmKeyDown    = 0x0100
	wmKeyUp      = 0x0101
	wmSysKeyDown = 0x0104
	wmSysKeyUp   = 0x0105

	vkShift    = 0x10
	vkControl  = 0x11
	vkMenu     = 0x12
	vkLWin     = 0x5B
	vkRWin     = 0x5C
	vkLControl = 0xA2
	vkRControl = 0xA3
	vkC        = 0x43

	swRestore = 9

	hotkeyIDTranslate = 101
	hotkeyIDToggle    = 102
)

type winPoint struct {
	X int32
	Y int32
}

type winMsg struct {
	Hwnd     uintptr
	Message  uint32
	WParam   uintptr
	LParam   uintptr
	Time     uint32
	Pt       winPoint
	LPrivate uint32
}

type kbdLLHookStruct struct {
	VkCode      uint32
	ScanCode    uint32
	Flags       uint32
	Time        uint32
	DwExtraInfo uintptr
}

var (
	ctrlCCEnabled    atomic.Bool
	ctrlCCIntervalMs atomic.Int64
)

func setCtrlCCConfig(enabled bool, intervalMs int) {
	ctrlCCEnabled.Store(enabled)
	if intervalMs < 200 {
		intervalMs = 200
	} else if intervalMs > 1000 {
		intervalMs = 1000
	}
	ctrlCCIntervalMs.Store(int64(intervalMs))
}

func isVKeyDown(vk int) bool {
	r, _, _ := procGetAsyncKeyState.Call(uintptr(vk))
	return (uint16(r) & 0x8000) != 0
}

func readWindowsClipboardText() string {
	for attempt := 0; attempt < 6; attempt++ {
		r, _, _ := procOpenClip.Call(0)
		if r == 0 {
			time.Sleep(25 * time.Millisecond)
			continue
		}
		hMem, _, _ := procGetClipData.Call(cfUnicodeTxt)
		if hMem == 0 {
			procCloseClip.Call()
			return ""
		}
		ptr, _, _ := procGlobalLock.Call(hMem)
		if ptr == 0 {
			procCloseClip.Call()
			return ""
		}
		var u16 []uint16
		for i := 0; i < 65536; i++ {
			ch := *(*uint16)(unsafe.Pointer(ptr + uintptr(i)*2))
			if ch == 0 {
				break
			}
			u16 = append(u16, ch)
		}
		procGlobalUnlock.Call(hMem)
		procCloseClip.Call()
		return string(utf16.Decode(u16))
	}
	return ""
}

func focusExistingDeedleWindow() bool {
	found := false
	cb := syscall.NewCallback(func(hwnd uintptr, lParam uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		buf := make([]uint16, 256)
		n, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if n == 0 {
			return 1
		}
		title := syscall.UTF16ToString(buf[:n])
		if strings.Contains(title, "Va译") || strings.Contains(title, "Deedle Lite") {
			procShowWindow.Call(hwnd, swRestore)
			topmost := ^uintptr(0)
			notTopmost := ^uintptr(1)
			const flags = 0x0001 | 0x0002 | 0x0040
			procSetWindowPos.Call(hwnd, topmost, 0, 0, 0, 0, flags)
			procSetForegroundWin.Call(hwnd)
			procSetWindowPos.Call(hwnd, notTopmost, 0, 0, 0, 0, flags)
			found = true
			return 0
		}
		return 1
	})
	procEnumWindows.Call(cb, 0)
	return found
}

func parseShortcutSpec(spec string) (uintptr, uintptr, bool) {
	parts := strings.Split(strings.ToUpper(strings.TrimSpace(spec)), "+")
	if len(parts) == 0 {
		return 0, 0, false
	}
	var mods uintptr = modNoRepeat
	var vk uintptr
	for _, p := range parts {
		p = strings.TrimSpace(p)
		switch p {
		case "ALT", "OPTION":
			mods |= modAlt
		case "CTRL", "CONTROL", "COMMANDORCONTROL", "CMDORCTRL":
			mods |= modControl
		case "SHIFT":
			mods |= modShift
		case "WIN", "SUPER", "META":
			mods |= modWin
		default:
			if len(p) == 1 && p[0] >= 'A' && p[0] <= 'Z' {
				vk = uintptr(p[0])
			} else if len(p) == 1 && p[0] >= '0' && p[0] <= '9' {
				vk = uintptr(p[0])
			}
		}
	}
	if vk == 0 {
		return 0, 0, false
	}
	return mods, vk, true
}

func startPlatformHotkeys(
	translateShortcut, toggleShortcut string,
	enableCtrlCC bool,
	ctrlCCInterval int,
	onTranslate func(string),
	onOpenWindow func(),
) {
	setCtrlCCConfig(enableCtrlCC, ctrlCCInterval)

	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()

		if mods, vk, ok := parseShortcutSpec(translateShortcut); ok {
			procRegHotKey.Call(0, hotkeyIDTranslate, mods, vk)
			defer procUnregHotKey.Call(0, hotkeyIDTranslate)
		}
		if mods, vk, ok := parseShortcutSpec(toggleShortcut); ok {
			procRegHotKey.Call(0, hotkeyIDToggle, mods, vk)
			defer procUnregHotKey.Call(0, hotkeyIDToggle)
		}

		var hookHandle uintptr
		var lastCtrlCMs int64
		var seqAtFirst uintptr
		var cIsDown bool

		hookProc := syscall.NewCallback(func(nCode int32, wParam uintptr, lParam uintptr) uintptr {
			if nCode >= 0 && ctrlCCEnabled.Load() {
				kb := (*kbdLLHookStruct)(unsafe.Pointer(lParam))
				vk := int(kb.VkCode)
				switch wParam {
				case wmKeyDown, wmSysKeyDown:
					if vk == vkC {
						if !cIsDown {
							cIsDown = true
							ctrlDown := isVKeyDown(vkControl) || isVKeyDown(vkLControl) || isVKeyDown(vkRControl)
							altDown := isVKeyDown(vkMenu)
							shiftDown := isVKeyDown(vkShift)
							winDown := isVKeyDown(vkLWin) || isVKeyDown(vkRWin)
							if ctrlDown && !altDown && !shiftDown && !winDown {
								now := time.Now().UnixMilli()
								threshold := ctrlCCIntervalMs.Load()
								if lastCtrlCMs > 0 && (now-lastCtrlCMs) >= 25 && (now-lastCtrlCMs) <= threshold {
									lastCtrlCMs = 0
									seqSnap := seqAtFirst
									go func() {
										time.Sleep(70 * time.Millisecond)
										for i := 0; i < 5; i++ {
											curSeq, _, _ := procGetClipSeq.Call()
											if curSeq != seqSnap {
												break
											}
											time.Sleep(20 * time.Millisecond)
										}
										clip := readWindowsClipboardText()
										onTranslate(clip)
									}()
								} else {
									lastCtrlCMs = now
									seqAtFirst, _, _ = procGetClipSeq.Call()
								}
							} else {
								lastCtrlCMs = 0
							}
						}
					} else if vk != vkControl && vk != vkLControl && vk != vkRControl {
						lastCtrlCMs = 0
					}
				case wmKeyUp, wmSysKeyUp:
					if vk == vkC {
						cIsDown = false
					}
				}
			}
			r, _, _ := procCallNextHookEx.Call(hookHandle, uintptr(nCode), wParam, lParam)
			return r
		})

		hMod, _, _ := procGetModuleHandle.Call(0)
		hookHandle, _, _ = procSetWindowsHookEx.Call(whKeyboardLL, hookProc, hMod, 0)
		if hookHandle != 0 {
			defer procUnhookWindowsEx.Call(hookHandle)
		}

		var m winMsg
		for {
			ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
			if int32(ret) <= 0 {
				break
			}
			if m.Message == wmHotkey {
				switch m.WParam {
				case hotkeyIDTranslate:
					clip := readWindowsClipboardText()
					onTranslate(clip)
				case hotkeyIDToggle:
					onOpenWindow()
				}
			} else {
				procTranslateMsg.Call(uintptr(unsafe.Pointer(&m)))
				procDispatchMsg.Call(uintptr(unsafe.Pointer(&m)))
			}
		}
	}()
}
