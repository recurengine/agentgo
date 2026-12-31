#!/usr/bin/env bash
# Shared iOS provisioning-profile lookup for dev-ios.sh and build-release.sh.

find_ios_signing_profile() {
  local name="$1" dir file current_name
  for dir in "$HOME/Library/MobileDevice/Provisioning Profiles" "$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"; do
    [ -d "$dir" ] || continue
    for file in "$dir"/*.mobileprovision; do
      [ -f "$file" ] || continue
      current_name="$(security cms -D -i "$file" 2>/dev/null | plutil -extract Name raw - 2>/dev/null || true)"
      if [ "$current_name" = "$name" ]; then
        printf '%s\n' "$file"
        return 0
      fi
    done
  done
  return 1
}
