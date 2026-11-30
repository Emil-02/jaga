// Package hook installs and removes the jaga pre-commit git hook.
package hook

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	marker       = "# Managed by jaga"
	hookFileName = "pre-commit"
	backupSuffix = ".pre-jaga"
)

// Result describes what happened during installation.
type Result struct {
	// Path is the pre-commit hook that was written.
	Path string
	// Backup is the path of a pre-existing hook that was moved aside, if any.
	Backup string
}

// HooksDir resolves the git hooks directory for the repository at root.
// It supports both a normal ".git" directory and a ".git" file (worktrees).
func HooksDir(root string) (string, error) {
	gitPath := filepath.Join(root, ".git")
	info, err := os.Stat(gitPath)
	if err != nil {
		return "", fmt.Errorf("bukan repositori git: %w", err)
	}
	if info.IsDir() {
		return filepath.Join(gitPath, "hooks"), nil
	}

	data, err := os.ReadFile(gitPath)
	if err != nil {
		return "", fmt.Errorf("baca .git: %w", err)
	}
	line := strings.TrimSpace(string(data))
	const prefix = "gitdir:"
	if !strings.HasPrefix(line, prefix) {
		return "", fmt.Errorf("format .git tidak dikenal")
	}
	dir := strings.TrimSpace(strings.TrimPrefix(line, prefix))
	if !filepath.IsAbs(dir) {
		dir = filepath.Join(root, dir)
	}
	return filepath.Join(dir, "hooks"), nil
}

func script(exe, failOn string) string {
	return fmt.Sprintf(`#!/bin/sh
%s — remove with: jaga hook uninstall
# Runs the jaga gate before every commit.
JAGA_BIN="${JAGA_BIN:-%s}"
exec "$JAGA_BIN" check . --ci --fail-on %s
`, marker, exe, failOn)
}

func managed(data []byte) bool {
	return strings.Contains(string(data), marker)
}

// Install writes the pre-commit hook. An existing hook is only overwritten
// when it was created by jaga, or when force is set (the old hook is then
// moved aside to "pre-commit.pre-jaga").
func Install(root, exe, failOn string, force bool) (Result, error) {
	if failOn == "" {
		failOn = "high"
	}
	dir, err := HooksDir(root)
	if err != nil {
		return Result{}, err
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Result{}, fmt.Errorf("buat folder hooks: %w", err)
	}

	path := filepath.Join(dir, hookFileName)
	result := Result{Path: path}

	if data, err := os.ReadFile(path); err == nil {
		if !managed(data) {
			if !force {
				return Result{}, fmt.Errorf("hook %s sudah ada; jalankan dengan --force untuk mencadangkannya", path)
			}
			backup := path + backupSuffix
			if err := os.Rename(path, backup); err != nil {
				return Result{}, fmt.Errorf("cadangkan hook lama: %w", err)
			}
			result.Backup = backup
		}
	} else if !os.IsNotExist(err) {
		return Result{}, fmt.Errorf("baca hook lama: %w", err)
	}

	if err := os.WriteFile(path, []byte(script(exe, failOn)), 0o755); err != nil {
		return Result{}, fmt.Errorf("tulis hook: %w", err)
	}
	return result, nil
}

// Uninstall removes a jaga-managed hook and restores a backup hook if one was
// moved aside during installation. It returns false when no managed hook
// exists.
func Uninstall(root string) (bool, error) {
	dir, err := HooksDir(root)
	if err != nil {
		return false, err
	}
	path := filepath.Join(dir, hookFileName)
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("baca hook: %w", err)
	}
	if !managed(data) {
		return false, fmt.Errorf("hook %s bukan dikelola jaga", path)
	}
	if err := os.Remove(path); err != nil {
		return false, fmt.Errorf("hapus hook: %w", err)
	}

	backup := path + backupSuffix
	if _, err := os.Stat(backup); err == nil {
		if err := os.Rename(backup, path); err != nil {
			return true, fmt.Errorf("pulihkan hook lama: %w", err)
		}
	}
	return true, nil
}
