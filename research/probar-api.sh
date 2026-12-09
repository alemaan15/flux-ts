# Runs in a subshell, so a failure exits the function, not your terminal.
bfl_generate() (
  set -euo pipefail

  if ! SUBMIT=$(curl -sS -X POST "https://api.bfl.ai/v1/flux-2-flex" \
    -H "accept: application/json" \
    -H "x-key: $BFL_API_KEY" \
    -H "Content-Type: application/json" \
    -d '{
      "prompt": "retro football match poster, blue and white team, sunday 17:00",
      "width": 1024,
      "height": 1024
    }'); then
    echo "Submit failed: could not reach https://api.bfl.ai/v1/flux-2-flex" >&2
    return 1
  fi

  echo "Respuesta del POST: $SUBMIT"

  POLLING_URL=$(echo "$SUBMIT" | jq -r '.polling_url // empty' 2>/dev/null || true)

  if [ -z "$POLLING_URL" ]; then
    echo "Submit failed: no polling_url in response: $SUBMIT" >&2
    return 1
  fi

  while true; do
    if ! RESULT=$(curl -sS -X GET "$POLLING_URL" \
      -H "accept: application/json" \
      -H "x-key: $BFL_API_KEY"); then
      echo "Poll failed: could not reach $POLLING_URL" >&2
      return 1
    fi

    STATUS=$(echo "$RESULT" | jq -r '.status // empty' 2>/dev/null || true)
    echo "Estado: $STATUS"

    if [ -z "$STATUS" ]; then
      echo "Stopped: unreadable response: $RESULT" >&2
      return 1
    fi

    if [ "$STATUS" != "Pending" ]; then
      if [ "$STATUS" = "Ready" ]; then
        echo "Respuesta final: $RESULT"
        echo "Image URL: $(echo "$RESULT" | jq -r '.result.sample')"
        return 0
      fi
      echo "Stopped: $STATUS" >&2
      return 1
    fi

    sleep 0.5
  done
)

bfl_generate