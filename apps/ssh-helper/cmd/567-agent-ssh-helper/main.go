// Command 567-agent-ssh-helper runs on a remote project host and answers requests
// from the 567 Agent desktop app over the SSH channel's stdio.
//
// It runs as the login user, listens on no socket, and needs nothing installed
// on the host: a single static binary uploaded by the desktop app.
package main

import (
	"fmt"
	"os"
	"path/filepath"

	"567-agent-ssh-helper/internal/protocol"
	"567-agent-ssh-helper/internal/server"
)

func main() {
	if len(os.Args) > 1 {
		switch os.Args[1] {
		case "--version", "version":
			fmt.Println(protocol.Version)
			return
		case "serve":
		default:
			fmt.Fprintf(os.Stderr, "usage: %s [serve|version]\n", filepath.Base(os.Args[0]))
			os.Exit(2)
		}
	}
	options, err := resolveStateDirs()
	if err != nil {
		fmt.Fprintln(os.Stderr, "567-agent-ssh-helper:", err)
		os.Exit(1)
	}
	if err := server.New(options).Serve(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "567-agent-ssh-helper:", err)
		os.Exit(1)
	}
}

// An explicit state root must never expose tasks from another profile.
func resolveStateDirs() (server.Options, error) {
	for _, key := range []string{"AGENT567_HELPER_STATE_DIR", "VETTA_HELPER_STATE_DIR"} {
		if override := os.Getenv(key); override != "" {
			return server.Options{StateDir: override}, nil
		}
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return server.Options{}, err
	}
	return server.Options{
		StateDir:       filepath.Join(home, ".567agent", "ssh", "helper", "state"),
		LegacyStateDir: filepath.Join(home, ".cache", "vetta", "helper", "state"),
	}, nil
}
