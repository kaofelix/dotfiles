#!/usr/bin/env bash
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

render() {
    platform=$1
    destination=$tmp/$platform-home
    mkdir -p \
        "$destination/.local/lib/pifind/node_modules/example" \
        "$destination/.pi/agent/extensions/footer/node_modules/example" \
        "$destination/.pi/agent/extensions/tavily/node_modules/example" \
        "$tmp/$platform-cache"
    for agent in claude codex pi; do
        mkdir -p "$destination/.agents/skills/$agent-sessions-duckdb"
        printf 'retired skill\n' > "$destination/.agents/skills/$agent-sessions-duckdb/SKILL.md"
    done
    mkdir -p "$destination/.agents/skills/gob" "$destination/.claude/skills"
    printf 'retired skill\n' > "$destination/.agents/skills/gob/SKILL.md"
    ln -s "$destination/.agents/skills/gob" "$destination/.claude/skills/gob"
    mkdir -p "$destination/.agents/skills/local-unmanaged"
    touch "$destination/.agents/skills/local-unmanaged/keep"
    touch \
        "$destination/.local/lib/pifind/node_modules/example/file" \
        "$destination/.pi/agent/extensions/footer/node_modules/example/file" \
        "$destination/.pi/agent/extensions/tavily/node_modules/example/file"
    : > "$tmp/$platform-config.toml"
    chezmoi_args=(
        --source "$repo_root"
        --destination "$destination"
        --config "$tmp/$platform-config.toml"
        --cache "$tmp/$platform-cache"
        --persistent-state "$tmp/$platform-state.boltdb"
        --override-data "{\"chezmoi\":{\"os\":\"$platform\"}}"
        --exclude=externals
    )
    "$repo_root/scripts/run-with-homebrew" chezmoi "${chezmoi_args[@]}" apply
    "$repo_root/scripts/run-with-homebrew" chezmoi "${chezmoi_args[@]}" verify
}

render darwin
render linux

mac=$tmp/darwin-home
linux=$tmp/linux-home

assert_not_contains() {
    needle=$1
    file=$2
    if grep -Fq "$needle" "$file"; then
        printf 'Unexpected text in %s: %s\n' "$file" "$needle" >&2
        exit 1
    fi
}

[[ -f "$mac/Library/KeyBindings/DefaultKeyBinding.dict" ]]
[[ ! -e "$linux/Library/KeyBindings/DefaultKeyBinding.dict" ]]
[[ -f "$mac/Library/Application Support/hex/settings.json" ]]
[[ ! -e "$linux/Library/Application Support/hex/settings.json" ]]
python3 -m json.tool "$mac/Library/Application Support/hex/settings.json" >/dev/null
grep -Fq '/Applications/1Password.app/Contents/MacOS/op-ssh-sign' "$mac/.gitconfig"
assert_not_contains '/Applications/1Password.app/Contents/MacOS/op-ssh-sign' "$linux/.gitconfig"
grep -Fq 'gpgsign = true' "$mac/.gitconfig"
assert_not_contains 'gpgsign = true' "$linux/.gitconfig"
grep -Fq 'Library/Group Containers/2BUA8C4S2C.com.1password' "$mac/.zshrc"
assert_not_contains 'Library/Group Containers/2BUA8C4S2C.com.1password' "$linux/.zshrc"
grep -Fq 'alias tailscale="/Applications/Tailscale.app/Contents/MacOS/Tailscale"' "$mac/.zshrc"
assert_not_contains 'alias tailscale=' "$linux/.zshrc"
grep -Fq "copy-command 'pbcopy'" "$mac/.tmux.conf"
assert_not_contains 'pbcopy' "$linux/.tmux.conf"
grep -Fq '/home/linuxbrew/.linuxbrew/bin/brew shellenv' "$linux/.zshrc"
assert_not_contains '/home/linuxbrew/.linuxbrew/bin/brew shellenv' "$mac/.zshrc"
# Match the literal zsh expression, not this test process's environment.
# shellcheck disable=SC2016
grep -Fq 'path=("$HOME/.local/bin" $path)' "$mac/.zshrc"
# shellcheck disable=SC2016
grep -Fq 'path=("$HOME/.local/bin" $path)' "$linux/.zshrc"
grep -Fq '/opt/homebrew/bin/brew shellenv zsh' "$mac/.zprofile"
assert_not_contains '/opt/homebrew/bin/brew shellenv zsh' "$linux/.zprofile"
grep -Fq '/home/linuxbrew/.linuxbrew/bin/brew shellenv zsh' "$linux/.zprofile"
assert_not_contains '/home/linuxbrew/.linuxbrew/bin/brew shellenv zsh' "$mac/.zprofile"
# shellcheck disable=SC2016
grep -Fq 'path=("$HOME/.local/share/mise/shims" "$HOME/.local/bin" $path)' "$mac/.zprofile"
# shellcheck disable=SC2016
grep -Fq 'path=("$HOME/.local/share/mise/shims" "$HOME/.local/bin" $path)' "$linux/.zprofile"
grep -Fq '"dash"' "$mac/.pi/agent/mcp.json"
assert_not_contains '"dash"' "$linux/.pi/agent/mcp.json"
python3 -m json.tool "$mac/.pi/agent/mcp.json" >/dev/null
python3 -m json.tool "$linux/.pi/agent/mcp.json" >/dev/null

# Local software is loaded from the checkout rather than copied into HOME.
for target_home in "$mac" "$linux"; do
    python3 -m json.tool "$target_home/.pi/agent/settings.json" >/dev/null
    grep -Fq "$repo_root/packages/pi-footer" "$target_home/.pi/agent/settings.json"
    grep -Fq "$repo_root/packages/pi-tavily" "$target_home/.pi/agent/settings.json"
    grep -Fq "$repo_root/packages/pifind/cli.js" "$target_home/.local/bin/pifind"
    [[ ! -e "$target_home/.pi/agent/extensions/footer" ]]
    [[ ! -e "$target_home/.pi/agent/extensions/tavily" ]]
    [[ ! -e "$target_home/.local/lib/pifind" ]]
    for agent in claude codex pi; do
        [[ ! -e "$target_home/.agents/skills/$agent-sessions-duckdb" ]]
        [[ -x "$target_home/.agents/skills/session-history-duckdb/adapters/$agent/scripts/query.sh" ]]
    done
    [[ -f "$target_home/.agents/skills/local-unmanaged/keep" ]]
    [[ -f "$target_home/.agents/skills/session-history-duckdb/SKILL.md" ]]
    [[ ! -e "$target_home/.agents/skills/gob" ]]
    [[ ! -e "$target_home/.claude/skills/gob" ]]
    [[ ! -L "$target_home/.claude/skills/gob" ]]
    [[ -f "$target_home/.agents/skills/hc-jobs/SKILL.md" ]]
    [[ -L "$target_home/.claude/skills/hc-jobs" ]]
    [[ -x "$target_home/.local/bin/refresh_dotfiles" ]]
    "$target_home/.local/bin/refresh_dotfiles" --help | grep -Fq -- '--sync'
    [[ -x "$target_home/.local/bin/pr-watch" ]]
    "$target_home/.local/bin/pr-watch" --help | grep -Fq -- '--stall-timeout'
done

# The wrapper must adopt Homebrew's shell environment before running a command.
mkdir -p "$tmp/fake-bin"
cat > "$tmp/fake-bin/brew" <<'EOF'
#!/bin/sh
if [ "${1:-}" = shellenv ]; then
    printf '%s\n' 'export DOTFILES_HOMEBREW_WRAPPER_TEST=ready'
    exit 0
fi
exit 0
EOF
chmod +x "$tmp/fake-bin/brew"
PATH="$tmp/fake-bin:/usr/bin:/bin" "$repo_root/scripts/install-homebrew"
result=$(PATH="$tmp/fake-bin:/usr/bin:/bin" \
    "$repo_root/scripts/run-with-homebrew" printenv DOTFILES_HOMEBREW_WRAPPER_TEST)
[[ $result == ready ]]

printf 'macOS and Linux target rendering passed.\n'
