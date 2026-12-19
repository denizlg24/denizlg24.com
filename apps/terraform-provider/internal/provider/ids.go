package provider

import (
	"fmt"
	"regexp"
	"strings"
)

var (
	groupIDPattern    = regexp.MustCompile(`^/resourceGroups/([^/]+)$`)
	resourceIDPattern = regexp.MustCompile(`^/resourceGroups/([^/]+)/providers/(Deniz\.[A-Za-z]+)((?:/[^/]+/[^/]+)+)$`)
)

// parsedID is a resource id split into its group, type and per-level names.
type parsedID struct {
	group   string
	apiType string
	names   []string
}

func groupID(group string) string { return "/resourceGroups/" + group }

// buildID joins a type such as Deniz.Web/sites/domains with one name per type segment.
func buildID(group, apiType string, names ...string) string {
	provider, rest, _ := strings.Cut(apiType, "/")
	segments := strings.Split(rest, "/")
	var b strings.Builder
	b.WriteString("/resourceGroups/" + group + "/providers/" + provider)
	for i, segment := range segments {
		b.WriteString("/" + segment + "/" + names[i])
	}
	return b.String()
}

func parseID(id string) (parsedID, error) {
	match := resourceIDPattern.FindStringSubmatch(id)
	if match == nil {
		return parsedID{}, fmt.Errorf("%q is not a resource id", id)
	}
	parts := strings.Split(strings.TrimPrefix(match[3], "/"), "/")
	segments := make([]string, 0, len(parts)/2)
	names := make([]string, 0, len(parts)/2)
	for i := 0; i < len(parts); i += 2 {
		segments = append(segments, parts[i])
		names = append(names, parts[i+1])
	}
	return parsedID{
		group:   match[1],
		apiType: match[2] + "/" + strings.Join(segments, "/"),
		names:   names,
	}, nil
}

func parseGroupID(id string) (string, bool) {
	match := groupIDPattern.FindStringSubmatch(id)
	if match == nil {
		return "", false
	}
	return match[1], true
}
