package hook

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newRepo(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, ".git", "hooks")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestInstallWritesExecutableHook(t *testing.T) {
	root := newRepo(t)
	res, err := Install(root, "/usr/local/bin/jaga", "critical", false)
	if err != nil {
		t.Fatal(err)
	}
	if res.Backup != "" {
		t.Fatalf("unexpected backup: %s", res.Backup)
	}

	data, err := os.ReadFile(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	body := string(data)
	for _, want := range []string{marker, "/usr/local/bin/jaga", "--fail-on critical", "jaga hook uninstall"} {
		if !strings.Contains(body, want) {
			t.Errorf("hook missing %q:\n%s", want, body)
		}
	}

	info, err := os.Stat(res.Path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm()&0o111 == 0 {
		t.Errorf("hook is not executable: %v", info.Mode())
	}
}

func TestInstallReplacesManagedHook(t *testing.T) {
	root := newRepo(t)
	if _, err := Install(root, "/old/jaga", "high", false); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(root, "/new/jaga", "low", false); err != nil {
		t.Fatalf("managed hook should be replaced without --force: %v", err)
	}
	dir, _ := HooksDir(root)
	data, _ := os.ReadFile(filepath.Join(dir, hookFileName))
	if !strings.Contains(string(data), "/new/jaga") {
		t.Errorf("hook was not replaced:\n%s", data)
	}
}

func TestInstallRefusesForeignHookWithoutForce(t *testing.T) {
	root := newRepo(t)
	dir, _ := HooksDir(root)
	path := filepath.Join(dir, hookFileName)
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho custom\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(root, "/bin/jaga", "high", false); err == nil {
		t.Fatal("expected an error for a foreign hook without --force")
	}
}

func TestInstallBacksUpForeignHookWithForce(t *testing.T) {
	root := newRepo(t)
	dir, _ := HooksDir(root)
	path := filepath.Join(dir, hookFileName)
	original := "#!/bin/sh\necho custom\n"
	if err := os.WriteFile(path, []byte(original), 0o755); err != nil {
		t.Fatal(err)
	}

	res, err := Install(root, "/bin/jaga", "high", true)
	if err != nil {
		t.Fatal(err)
	}
	backup := path + backupSuffix
	if res.Backup != backup {
		t.Fatalf("backup = %q, want %q", res.Backup, backup)
	}
	data, err := os.ReadFile(backup)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != original {
		t.Errorf("backup content = %q, want %q", data, original)
	}
}

func TestUninstallRemovesManagedHook(t *testing.T) {
	root := newRepo(t)
	res, err := Install(root, "/bin/jaga", "high", false)
	if err != nil {
		t.Fatal(err)
	}
	removed, err := Uninstall(root)
	if err != nil {
		t.Fatal(err)
	}
	if !removed {
		t.Fatal("expected hook to be removed")
	}
	if _, err := os.Stat(res.Path); !os.IsNotExist(err) {
		t.Fatalf("hook still exists: %v", err)
	}
}

func TestUninstallRestoresBackup(t *testing.T) {
	root := newRepo(t)
	dir, _ := HooksDir(root)
	path := filepath.Join(dir, hookFileName)
	original := "#!/bin/sh\necho custom\n"
	if err := os.WriteFile(path, []byte(original), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := Install(root, "/bin/jaga", "high", true); err != nil {
		t.Fatal(err)
	}
	if _, err := Uninstall(root); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if string(data) != original {
		t.Errorf("restored hook = %q, want %q", data, original)
	}
}

func TestUninstallRefusesForeignHook(t *testing.T) {
	root := newRepo(t)
	dir, _ := HooksDir(root)
	path := filepath.Join(dir, hookFileName)
	if err := os.WriteFile(path, []byte("#!/bin/sh\necho custom\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := Uninstall(root); err == nil {
		t.Fatal("expected refusal to remove a foreign hook")
	}
}

func TestHooksDirWithoutGit(t *testing.T) {
	if _, err := HooksDir(t.TempDir()); err == nil {
		t.Fatal("expected error for a directory without .git")
	}
}
