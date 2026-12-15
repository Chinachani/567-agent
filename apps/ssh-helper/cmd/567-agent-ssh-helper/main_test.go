package main

import "testing"

func TestExplicitStateDirIsIsolated(t *testing.T) {
	legacy := t.TempDir()
	current := t.TempDir()
	t.Setenv("VETTA_HELPER_STATE_DIR", legacy)
	for _, override := range []string{"", current} {
		t.Setenv("AGENT567_HELPER_STATE_DIR", override)
		want := override
		if want == "" {
			want = legacy
		}
		options, err := resolveStateDirs()
		if err != nil || options.StateDir != want || options.LegacyStateDir != "" {
			t.Fatalf("want only %q, got %+v, %v", want, options, err)
		}
	}
}
