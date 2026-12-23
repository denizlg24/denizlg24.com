package config_test

import (
	"os"
	"testing"

	"picron/internal/config"
)

// unsetenv removes key for the test; Setenv first so its value is restored.
func unsetenv(t *testing.T, key string) {
	t.Helper()
	t.Setenv(key, "")
	if err := os.Unsetenv(key); err != nil {
		t.Fatalf("unset %s: %v", key, err)
	}
}

func TestHostDefaultsToEmpty(t *testing.T) {
	unsetenv(t, "HOST")

	if got := config.Load().Host; got != "" {
		t.Errorf("Host = %q, want empty", got)
	}
}

func TestHostIsEmptyWhenSetToEmpty(t *testing.T) {
	t.Setenv("HOST", "")

	if got := config.Load().Host; got != "" {
		t.Errorf("Host = %q, want empty", got)
	}
}

func TestHostComesFromEnv(t *testing.T) {
	for _, host := range []string{"127.0.0.1", "0.0.0.0", "::1"} {
		t.Run(host, func(t *testing.T) {
			t.Setenv("HOST", host)

			if got := config.Load().Host; got != host {
				t.Errorf("Host = %q, want %q", got, host)
			}
		})
	}
}

func TestHostLeavesPortAlone(t *testing.T) {
	t.Run("port from env", func(t *testing.T) {
		t.Setenv("HOST", "127.0.0.1")
		t.Setenv("PORT", "3012")

		if got := config.Load().Port; got != "3012" {
			t.Errorf("Port = %q, want 3012", got)
		}
	})

	t.Run("default port", func(t *testing.T) {
		t.Setenv("HOST", "127.0.0.1")
		unsetenv(t, "PORT")

		if got := config.Load().Port; got != "8080" {
			t.Errorf("Port = %q, want 8080", got)
		}
	})
}

func TestPortLeavesHostEmpty(t *testing.T) {
	unsetenv(t, "HOST")
	t.Setenv("PORT", "3012")

	if got := config.Load().Host; got != "" {
		t.Errorf("Host = %q, want empty", got)
	}
}
