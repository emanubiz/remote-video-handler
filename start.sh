#!/bin/sh
# Container entry point: runs the HTTPS/Socket.IO server and the OSC bridge
# side by side. Frontends are already built into the image, so this does NOT
# run `npm start` (which would rebuild them).
#
# Known limit (see docs/BACKLOG.md): if one process dies the container keeps
# running with the other one.

echo "[start.sh] Starting server..."
npm run server &
SERVER_PID=$!

echo "[start.sh] Starting OSC bridge..."
npm run start:bridge &
BRIDGE_PID=$!

# Forward termination signals (docker stop) to both processes.
trap 'kill $SERVER_PID $BRIDGE_PID 2>/dev/null' INT TERM

# Keep the container alive while the processes run.
wait
