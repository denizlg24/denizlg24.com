//go:build windows

package platform

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"unicode/utf16"

	"golang.org/x/sys/windows"
)

func CandidateRoots() []string {
	mask, err := windows.GetLogicalDrives()
	if err != nil {
		return nil
	}
	var roots []string
	for i := 0; i < 26; i++ {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		if windows.GetDriveType(windows.StringToUTF16Ptr(root)) == windows.DRIVE_REMOVABLE ||
			windows.GetDriveType(windows.StringToUTF16Ptr(root)) == windows.DRIVE_FIXED {
			roots = append(roots, root)
		}
	}
	return roots
}

func FreeBytes(path string) (free uint64, total uint64, err error) {
	var avail, tot, totalFree uint64
	err = windows.GetDiskFreeSpaceEx(windows.StringToUTF16Ptr(path), &avail, &tot, &totalFree)
	return avail, tot, err
}

// DiskHealth asks Storage Spaces for the physical disk behind root's drive
// letter: "Healthy", "Warning", "Unhealthy", or "" when unknown.
func DiskHealth(root string) string {
	letter := strings.TrimSuffix(strings.TrimSuffix(root, `\`), ":")
	if len(letter) != 1 {
		return ""
	}
	out, err := output("powershell", "-NoProfile", "-NonInteractive", "-Command",
		"(Get-Partition -DriveLetter "+letter+" | Get-Disk | Get-PhysicalDisk).HealthStatus")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

func Eject(root string) error {
	letter := strings.TrimSuffix(root, `\`)
	_, err := output("powershell", "-NoProfile", "-NonInteractive", "-Command",
		"(New-Object -ComObject Shell.Application).Namespace(17).ParseName('"+letter+"').InvokeVerb('Eject')")
	return err
}

// CopyToClipboard feeds clip.exe UTF-16LE with a BOM, which it reads as
// Unicode regardless of the console code page.
func CopyToClipboard(text string) error {
	units := utf16.Encode([]rune(text))
	buf := make([]byte, 2, 2+2*len(units))
	buf[0], buf[1] = 0xFF, 0xFE
	for _, u := range units {
		buf = append(buf, byte(u), byte(u>>8))
	}
	return pipe(string(buf), "clip")
}

func LogDir() string {
	dir, _ := os.UserCacheDir()
	return filepath.Join(dir, "Recovery Drive", "Logs")
}

const (
	esContinuous     = 0x80000000
	esSystemRequired = 0x00000001
)

var setThreadExecutionState = windows.NewLazySystemDLL("kernel32.dll").NewProc("SetThreadExecutionState")

// SleepInhibitor sets the execution state from one locked OS thread: the flag
// belongs to the thread that set it, so a goroutine hopping threads would
// leave it set somewhere else.
type SleepInhibitor struct {
	once sync.Once
	ch   chan bool
}

func (s *SleepInhibitor) start() {
	s.ch = make(chan bool, 8)
	go func() {
		runtime.LockOSThread()
		for hold := range s.ch {
			if hold {
				setThreadExecutionState.Call(esContinuous | esSystemRequired)
			} else {
				setThreadExecutionState.Call(esContinuous)
			}
		}
	}()
}

func (s *SleepInhibitor) Hold() {
	s.once.Do(s.start)
	s.ch <- true
}

func (s *SleepInhibitor) Release() {
	s.once.Do(s.start)
	s.ch <- false
}
