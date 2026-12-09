FROM node:22-slim

COPY server/ /opt/conduit/
COPY episode-server.ts /opt/conduit/episode-server.ts

RUN mkdir -p /episode/workspace /workspace

WORKDIR /episode
