#!/bin/sh
# Container entry point: runs the HTTPS/Socket.IO server and the OSC bridge
# directly (without npm wrappers so INT/TERM signals reach Node cleanly).
# Frontends are already built into the image, so this does NOT rebuild them.
# If either process exits, the other is terminated and the container exits so
# Docker/orchestrator can restart it cleanly.

echo "[start.sh] Starting server..."
node server/src/server.js &
SERVER_PID=$!

echo "[start.sh] Starting OSC bridge..."
node server/src/bridge/osc-bridge.js &
BRIDGE_PID=$!

STOPPING=0

shutdown() {
    if [ "$STOPPING" -eq 1 ]; then
        return
    fi
    STOPPING=1
    kill "$SERVER_PID" "$BRIDGE_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
    wait "$BRIDGE_PID" 2>/dev/null || true
}

trap 'shutdown; exit 0' INT TERM

# Supervise both processes: exit as soon as either stops.
while kill -0 "$SERVER_PID" 2>/dev/null && kill -0 "$BRIDGE_PID" 2>/dev/null; do
    sleep 1
done

EXIT_CODE=1
if [ "$STOPPING" -eq 0 ]; then
    echo "[start.sh] One process exited unexpectedly; shutting down the other." >&2
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        wait "$SERVER_PID"
        EXIT_CODE=$?
    elif ! kill -0 "$BRIDGE_PID" 2>/dev/null; then
        wait "$BRIDGE_PID"
        EXIT_CODE=$?
    fi
    if [ "$EXIT_CODE" -eq 0 ]; then
        EXIT_CODE=1
    fi
    shutdown
fi

exit "$EXIT_CODE"
