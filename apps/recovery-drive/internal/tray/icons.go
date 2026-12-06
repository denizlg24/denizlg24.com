package tray

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/color"
	"image/png"
	"runtime"

	"fyne.io/systray"
)

type iconSet struct{ idle, ok, problem []byte }

type mark int

const (
	markNone mark = iota
	markDot
	markAlert
)

const size = 36

// buildIcons draws a drive glyph so the binary ships no image assets. On
// macOS they are template images, which the menu bar tints for light and
// dark mode; elsewhere they are coloured.
func buildIcons() iconSet {
	template := runtime.GOOS == "darwin"
	ink := color.NRGBA{0, 0, 0, 255}
	if !template {
		ink = color.NRGBA{40, 40, 40, 255}
	}
	green := color.NRGBA{22, 163, 74, 255}
	red := color.NRGBA{220, 38, 38, 255}
	if template {
		green, red = ink, ink
	}
	faded := ink
	faded.A = 110
	return iconSet{
		idle:    encode(draw(faded, markNone, faded), template),
		ok:      encode(draw(ink, markDot, green), template),
		problem: encode(draw(ink, markAlert, red), template),
	}
}

func draw(body color.NRGBA, m mark, accent color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, size, size))
	x0, y0, x1, y1 := 4, 10, size-4, size-10
	stroke := 3
	for x := x0; x < x1; x++ {
		for y := y0; y < y1; y++ {
			edge := x < x0+stroke || x >= x1-stroke || y < y0+stroke || y >= y1-stroke
			corner := (x-x0 < 2 || x1-1-x < 2) && (y-y0 < 2 || y1-1-y < 2)
			if edge && !corner {
				img.SetNRGBA(x, y, body)
			}
		}
	}
	switch m {
	case markDot:
		cx, cy, r := x1-9, (y0+y1)/2, 3
		for x := cx - r; x <= cx+r; x++ {
			for y := cy - r; y <= cy+r; y++ {
				if (x-cx)*(x-cx)+(y-cy)*(y-cy) <= r*r {
					img.SetNRGBA(x, y, accent)
				}
			}
		}
	case markAlert:
		cx := (x0 + x1) / 2
		for y := y0 + 4; y < y1-7; y++ {
			for x := cx - 1; x <= cx+1; x++ {
				img.SetNRGBA(x, y, accent)
			}
		}
		for y := y1 - 6; y < y1-3; y++ {
			for x := cx - 1; x <= cx+1; x++ {
				img.SetNRGBA(x, y, accent)
			}
		}
	}
	return img
}

func encode(img *image.NRGBA, template bool) []byte {
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	if template || runtime.GOOS != "windows" {
		return buf.Bytes()
	}
	return pngToICO(buf.Bytes())
}

// pngToICO wraps one PNG in an ICO container, which Windows has read since
// Vista and is what the tray API wants.
func pngToICO(p []byte) []byte {
	var out bytes.Buffer
	_ = binary.Write(&out, binary.LittleEndian, struct{ Reserved, Type, Count uint16 }{0, 1, 1})
	_ = binary.Write(&out, binary.LittleEndian, struct {
		W, H, Colors, Reserved uint8
		Planes, BPP            uint16
		Size, Offset           uint32
	}{size, size, 0, 0, 1, 32, uint32(len(p)), 6 + 16})
	out.Write(p)
	return out.Bytes()
}

func setIcon(icon []byte) {
	if runtime.GOOS == "darwin" {
		systray.SetTemplateIcon(icon, icon)
		return
	}
	systray.SetIcon(icon)
}
