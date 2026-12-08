FROM node:22-slim

COPY server/ /opt/blackout/

RUN mkdir -p /episode/workspace /workspace

WORKDIR /episode
