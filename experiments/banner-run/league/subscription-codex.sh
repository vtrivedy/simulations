#!/bin/sh
# The simulation uses the account selected by Codex login for these calls.
unset OPENAI_API_KEY CODEX_API_KEY
if [ "$1" = login ] && [ "$2" = status ]; then
  status=$(codex login status 2>&1) || exit 1
  case "$status" in *"Logged in using ChatGPT"*) exit 0 ;; *) exit 1 ;; esac
fi
exec codex "$@"
