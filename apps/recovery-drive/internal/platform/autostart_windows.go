//go:build windows

package platform

import (
	"errors"
	"fmt"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const runValue = "Recovery Drive"

// EnsureAutostart registers the running executable under the user's Run key,
// which starts it at every sign-in without admin rights.
func EnsureAutostart(exe string) (bool, error) {
	key, _, err := registry.CreateKey(registry.CURRENT_USER,
		`Software\Microsoft\Windows\CurrentVersion\Run`, registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return false, err
	}
	defer key.Close()
	want := `"` + exe + `"`
	if have, _, err := key.GetStringValue(runValue); err == nil && have == want {
		return false, nil
	}
	return true, key.SetStringValue(runValue, want)
}

func SingleInstance() (func(), error) {
	name, _ := windows.UTF16PtrFromString(`Local\DenizRecoveryDrive`)
	handle, err := windows.CreateMutex(nil, false, name)
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		windows.CloseHandle(handle)
		return nil, fmt.Errorf("another copy of Recovery Drive is already running")
	}
	if err != nil {
		return nil, err
	}
	return func() { windows.CloseHandle(handle) }, nil
}
