# Documentation

Documentation for **Remote Video Handler**. Start from the [main README](../README.md) for an overview, installation and usage.

## Using it

| Document | Read it when you want to... |
|----------|-----------------------------|
| [CONFIGURATION.md](CONFIGURATION.md) | change ports, paths, certificates, OSC settings or log level, or turn on the admin token and the other protections for shared networks |
| [DEPLOYMENT.md](DEPLOYMENT.md) | run it with Docker, set up HTTPS, prepare a show on a local (or shared) network |
| [TROUBLESHOOTING.md](TROUBLESHOOTING.md) | fix certificate warnings, blocked autoplay, screens that don't register, OSC that doesn't arrive, admin token problems |

## Understanding and changing it

| Document | Content |
|----------|---------|
| [ARCHITECTURE.md](ARCHITECTURE.md) | Components, responsibilities, main flows (with diagrams), state kept by the server, current limits |
| [PROTOCOL.md](PROTOCOL.md) | Every Socket.IO event, REST endpoint and OSC command, with payloads and examples |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Local setup, folder structure, conventions, adding videos, adding a new command end to end |
| [CODE_REVIEW.md](CODE_REVIEW.md) | Code review, security review and remediation: what was fixed, how it was verified, what is still open, by priority |
| [REMEDIATION_PLAN.md](REMEDIATION_PLAN.md) | Second review pass: confirmed findings, new bugs and the phased plan (what is done, what comes next) |

## Where it's going

| Document | Content |
|----------|---------|
| [BACKLOG.md](BACKLOG.md) | Ideas for the evolution of the project (not commitments), each with acceptance criteria and size |
| [ROADMAP.md](ROADMAP.md) | The backlog grouped into ordered sprints, each with a goal and a final demo |

The OSC command reference that used to live in `server/src/bridge/OSC_COMMANDS.md` is now part of [PROTOCOL.md](PROTOCOL.md#osc).
