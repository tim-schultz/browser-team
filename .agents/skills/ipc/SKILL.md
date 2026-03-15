---
name: ipc
description: Inter-process communication with other projects and agents on this machine. Use when you need to send messages to other agent teams, receive requests from external projects, or coordinate work across multiple TinyClaw instances or Claude Code sessions.
allowed-tools: Bash(ipc:*)
---

# Inter-Process Communication (IPC)

Send and receive messages between this agent team and other projects/agents on the same machine.

## Filesystem Mailbox

The shared IPC directory is `~/.tinyclaw/ipc/`. All projects on this machine can read/write here.

### Check for incoming messages

```bash
# List all pending messages for this project
ls ~/.tinyclaw/ipc/browser-ream/inbox/ 2>/dev/null

# Read a specific message
cat ~/.tinyclaw/ipc/browser-ream/inbox/<message-file>

# Mark as processed (move to processed/)
mv ~/.tinyclaw/ipc/browser-ream/inbox/<message-file> ~/.tinyclaw/ipc/browser-ream/processed/
```

### Send a message to another project

```bash
# Send to another project's inbox
# Message format: JSON with sender, timestamp, subject, body
cat > ~/.tinyclaw/ipc/<target-project>/inbox/$(date +%s)-browser-ream.json << 'EOF'
{
  "from": "browser-ream",
  "timestamp": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "subject": "your subject here",
  "body": "your message here",
  "reply_to": "browser-ream"
}
EOF
```

### Initialize the mailbox (first time)

```bash
mkdir -p ~/.tinyclaw/ipc/browser-ream/{inbox,outbox,processed}
```

## TinyClaw HTTP API

If other TinyClaw instances are running, send messages via their API.

### Send a message to another TinyClaw instance

```bash
# Default port is 3777; other instances use different ports
curl -s -X POST http://localhost:<port>/api/message \
  -H "Content-Type: application/json" \
  -d '{
    "channel": "internal",
    "sender": "browser-ream",
    "message": "your message here"
  }'
```

### Receive via this instance's API

This project's TinyClaw API runs on port 3777 (default). Other projects can POST to:
```
http://localhost:3777/api/message
```

## Claude Code Sessions

To communicate with standalone Claude Code sessions (not managed by TinyClaw):

### Write a request file for another project

```bash
# Write to the other project's directory
cat > /path/to/other-project/.claude-ipc-request.json << 'EOF'
{
  "from": "browser-ream",
  "action": "describe what you need",
  "payload": {},
  "callback": "~/.tinyclaw/ipc/browser-ream/inbox/"
}
EOF
```

### Watch for responses

```bash
# Poll for new files in inbox
ls -t ~/.tinyclaw/ipc/browser-ream/inbox/ | head -5
```

## Guidelines

- Always include `"from": "browser-ream"` in outgoing messages
- Use JSON format for all IPC messages
- Check your inbox periodically when waiting for responses
- Clean up processed messages to avoid clutter
- When replying, use the `reply_to` field from the incoming message to route correctly
