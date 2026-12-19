//go:build !darwin

package platform

func DropAppleDouble(string) {}

func SweepAppleDouble(string) int { return 0 }
