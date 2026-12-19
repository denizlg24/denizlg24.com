package tests

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
	"github.com/hashicorp/terraform-plugin-testing/terraform"
)

func TestResourceGroupCreatesWithIfNoneMatchAndTags(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_resource_group" "g" {
  name = "stream"
  tags = { product = "stream" }
}
`),
			Check: resource.ComposeAggregateTestCheckFunc(
				resource.TestCheckResourceAttr("deniz_resource_group.g", "id", "/resourceGroups/stream"),
				resource.TestCheckResourceAttr("deniz_resource_group.g", "name", "stream"),
				resource.TestCheckResourceAttr("deniz_resource_group.g", "location", "forge"),
				resource.TestCheckResourceAttr("deniz_resource_group.g", "tags.product", "stream"),
				resource.TestCheckResourceAttr("deniz_resource_group.g", "etag", `W/"1"`),
				resource.TestCheckResourceAttr("deniz_resource_group.g", "provisioning_state", "Succeeded"),
				func(*terraform.State) error {
					puts := f.Matching(http.MethodPut, "/resourceGroups/stream")
					if len(puts) != 1 {
						return fmt.Errorf("want one PUT of the group, got:\n%s", describe(f.Requests()))
					}
					if got := puts[0].Header.Get("If-None-Match"); got != "*" {
						return fmt.Errorf("create If-None-Match = %q, want *", got)
					}
					body := puts[0].json(t)
					if !jsonEqual(body["tags"], map[string]string{"product": "stream"}) {
						return fmt.Errorf("create tags = %v", body["tags"])
					}
					return nil
				},
			),
		}},
	})
}

func TestResourceGroupTagsDefaultToEmptyMap(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{
			Config: cfg(f, `
resource "deniz_resource_group" "g" {
  name = "plain"
}
`),
			Check: resource.TestCheckResourceAttr("deniz_resource_group.g", "tags.%", "0"),
		}},
	})
}

func TestResourceGroupTagChangeIsPatchWithIfMatch(t *testing.T) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{
			{Config: cfg(f, `
resource "deniz_resource_group" "g" {
  name = "stream"
  tags = { a = "1" }
}
`)},
			{
				Config: cfg(f, `
resource "deniz_resource_group" "g" {
  name = "stream"
  tags = { a = "2" }
}
`),
				Check: func(*terraform.State) error {
					patches := f.Matching(http.MethodPatch, "/resourceGroups/stream")
					if len(patches) != 1 {
						return fmt.Errorf("want one PATCH, got:\n%s", describe(f.Writes()))
					}
					if got := patches[0].Header.Get("If-Match"); got != `W/"1"` {
						return fmt.Errorf("If-Match = %q, want W/\"1\"", got)
					}
					if !jsonEqual(patches[0].json(t)["tags"], map[string]string{"a": "2"}) {
						return fmt.Errorf("PATCH body = %s", patches[0].Body)
					}
					if n := len(f.Matching(http.MethodPut, "/resourceGroups/stream")); n != 1 {
						return fmt.Errorf("the update also sent a PUT (%d PUTs total)", n)
					}
					return nil
				},
			},
		},
	})
}

func groupDeleteCase(t *testing.T, check func(r recorded) error) {
	f := newFake(t)
	run(t, resource.TestCase{
		Steps: []resource.TestStep{{Config: cfg(f, `
resource "deniz_resource_group" "g" {
  name = "doomed"
}
`)}},
		CheckDestroy: func(*terraform.State) error {
			dels := f.Matching(http.MethodDelete, "/resourceGroups/doomed")
			if len(dels) != 1 {
				return fmt.Errorf("want one DELETE, got:\n%s", describe(f.Writes()))
			}
			return check(dels[0])
		},
	})
}

func TestResourceGroupDeleteSendsIfMatch(t *testing.T) {
	groupDeleteCase(t, func(r recorded) error {
		if got := r.Header.Get("If-Match"); got != `W/"1"` {
			return fmt.Errorf("If-Match = %q, want W/\"1\"", got)
		}
		return nil
	})
}

func TestResourceGroupDeleteSendsConfirmName(t *testing.T) {
	groupDeleteCase(t, func(r recorded) error {
		if got := r.Query.Get("confirm"); got != "doomed" {
			return fmt.Errorf("confirm = %q, want doomed", got)
		}
		return nil
	})
}
