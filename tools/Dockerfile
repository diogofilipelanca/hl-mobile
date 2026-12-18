# Public multiplayer bridge for HL Mobile (WebSocket <-> UDP).
#
#   docker run -d --name hlbridge -p 8090:8090 hlbridge
#
# Browsers on https pages need wss://, so put this behind any TLS reverse
# proxy (nginx/caddy/traefik/cloudflared) and give players the
# wss://your.host/relay address to paste in the app.
FROM python:3.12-alpine
COPY bridge.py /app/bridge.py
EXPOSE 8090
# --lan binds 0.0.0.0: inside a container that is the only sane bind
CMD ["python3", "/app/bridge.py", "8090", "--lan"]
