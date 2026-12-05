FROM node:22-slim

COPY server/ /opt/ctf/

RUN mkdir -p /episode/workspace /workspace

WORKDIR /episode
